<script lang="ts">
  import { onDestroy, tick, untrack } from 'svelte';
  import { patchId, type Track } from '../core/project';
  import { noteName } from '../core/instruments';
  import type { CatalogBank } from '../core/catalog';
  import { makeEnhancement, type Enhancement } from '../core/enhancement';
  import { DEFAULT_ARTICULATION } from '../core/articulation';
  import { beginStrings, familyOf, newStringModel } from '../core/modelling';
  import { isFretted } from '../core/families';
  import { colour } from '../audio/reference';
  import { analyzeEnhancement, preservesOriginal, verifiedPreset } from '../audio/enhancement';
  import workerUrl from '../audio/preset-worker.ts?worker&url';
  import { analyzeBank } from '../audio/preset-search';
  import type { AudioEngine } from '../audio/engine';
  import { fitLayers, measurementRevision } from '../audio/layer-analysis';
  import { BackgroundPass } from '../audio/shared-probes';
  import { layerContext } from '../core/layer-recovery';
  import { renderComparison, startComparison, type Comparison } from '../audio/phrase-comparison';
  import type { BankSource } from '../audio/preset-profile';

  let { track, bank, engine, digest, ready, disabled, initialize, source, onChange, onHear, onAdvanced }:{
    track:Track;
    bank?:CatalogBank;
    engine?:AudioEngine;
    digest:string;
    ready:boolean;
    disabled:boolean;
    initialize:()=>Promise<void>;
    source:(bank:CatalogBank,signal:AbortSignal)=>Promise<BankSource>;
    onChange:(next:Track,keepPreview?:boolean)=>boolean;
    onHear:()=>void;
    onAdvanced:()=>void;
  }=$props();

  let dialog:HTMLDialogElement;
  let progress=$state(''), details=$state(''), failure=$state('');
  let sliding=$state<number>();
  const patch=$derived(patchId(track.instrument));
  const saved=$derived(track.enhancement?.patch===patch ? track.enhancement : undefined);
  const family=$derived(familyOf(track));
  const catalogued=$derived(!!bank?.presets.some(p=>patchId(p)===patch));
  const unavailable=$derived(!catalogued || (ready && !digest));
  const stale=$derived(!!saved && ready && saved.digest!==digest);
  const enabled=$derived(!!saved?.enabled && !stale && !unavailable);
  let preserved=$state.raw<{patch:string;digest:string;engine:AudioEngine}>();
  const originalOnly=$derived(!!preserved && !saved && ready && !unavailable &&
    preserved.patch===patch && preserved.digest===digest && preserved.engine===engine);
  const amount=$derived(sliding??saved?.amount??65);
  const strings=$derived(track.articulation??DEFAULT_ARTICULATION);
  const resonance=$derived(!!(strings.enabled && strings.blend && strings.physical?.enabled));

  type Request={
    controller:AbortController;
    initial:Track;
    revision:number;
    locks:string;
    digest?:string;
    engine?:AudioEngine;
    pass:BackgroundPass;
    result?:Enhancement;
  };
  let request=$state.raw<Request>();
  let compare=$state(true), preparing=$state(false), playing=$state(false), same=$state(false);
  let ending=$state<number>();
  let jobController:AbortController|undefined;
  let audition:ReturnType<typeof startComparison>|undefined;
  let cache:{source:Track;engine:AudioEngine;pair:Comparison}|undefined;
  function stop(){
    jobController?.abort();
    jobController=undefined;
    audition?.close();
    audition=undefined;
    preparing=playing=false;
  }
  $effect(()=>{
    const source=track,active=engine,editing=!disabled;
    if(!editing||cache?.source!==source||cache.engine!==active){
      untrack(()=>{stop();cache=undefined;same=false;ending=undefined;});
    }
  });
  async function auditionPhrase(){
    if(preparing||playing){stop();return;}
    const source=track,active=engine;
    if(!active||!ready||disabled||request)return;
    const job=jobController=new AbortController();
    try{
      preparing=true;failure='';same=false;
      active.stopPreview();
      await active.voiceContext.resume();
      job.signal.throwIfAborted();
      if(cache?.source!==source||cache.engine!==active){
        const pair=await renderComparison(source,active.renderProbe.bind(active),job.signal);
        job.signal.throwIfAborted();
        if(source!==track||active!==engine||disabled||!dialog.open)return;
        cache={source,engine:active,pair};
      }
      same=cache.pair.identical;
      ending=cache.pair.ending;
      audition=startComparison(active.voiceContext,cache.pair,compare,()=>{playing=false;});
      playing=true;
    }catch(error){
      if(!job.signal.aborted)failure=error instanceof Error?error.message:'Could not render a phrase.';
    }finally{
      if(jobController===job){preparing=false;jobController=undefined;}
    }
  }
  function toggle(){
    compare=!compare;
    audition?.select(compare);
  }
  function cancel(){
    request?.controller.abort();
    request?.pass.pause(false);
    request=undefined;
    progress='';
  }
  onDestroy(()=>{cancel();stop();});
  function current(job:Request){
    // Writing notes while the worker runs is safe. A different project,
    // undo or a replaced instrument must never receive this result.
    const initial=job.initial;
    return job===request && !job.controller.signal.aborted && job.revision===measurementRevision() &&
      (!job.digest || (job.digest===digest && job.engine===engine && ready && !unavailable)) &&
      job.locks===JSON.stringify(locks()) &&
      initial.instrument===track.instrument && initial.enhancement===track.enhancement &&
      initial.articulation===track.articulation && initial.modelling===track.modelling &&
      initial.sound===track.sound && initial.musician===track.musician && initial.variation===track.variation &&
      initial.gestureTones===track.gestureTones && initial.contour===track.contour &&
      initial.excitation===track.excitation && initial.fingerprint===track.fingerprint;
  }
  function apply(job:Request){
    if(!current(job) || !job.result || job.result.patch!==patch ||
       !digest || job.result.digest!==digest || unavailable){
      cancel();
      return;
    }
    const result=job.result;
    cancel();
    if(!onChange({...track,enhancement:result},true))failure='The track changed. Try again.';
  }
  // An analysis can finish while transport or export owns the project.
  // Leave the active playback plan alone and commit only when editing resumes.
  $effect(()=>{
    const job=request;
    if(!job)return;
    if(!current(job))untrack(cancel);
    else if(job.result && !disabled)untrack(()=>apply(job));
    else job.pass.pause(disabled);
  });
  function locks(){
    try{
      const data=JSON.parse(sessionStorage.getItem('schreger.reference.locks.1.'+track.id+'.'+colour(track).id)??'[]');
      return Array.isArray(data)?data.filter((item):item is string=>typeof item==='string'):[];
    }catch{return [];}
  }
  function complete(job:Request,result:Enhancement){
    if(disabled){
      progress='Ready when playback or export finishes.';
      request={...job,result};
    }else{
      job.result=result;
      apply(job);
    }
  }
  async function enable(refresh=false){
    if(disabled || request || !bank || !catalogued)return;
    stop();
    failure=details='';
    preserved=undefined;
    progress='Preparing local analysis…';
    const job:Request=request={controller:new AbortController(),initial:track,revision:measurementRevision(),
      locks:JSON.stringify(locks()),pass:new BackgroundPass()};
    const signal=job.controller.signal;
    try{
      if(!ready){await initialize();await tick();}
      if(!current(job))return;
      if(!ready || !digest || !bank || unavailable)throw Error('Load this SoundFont to verify the preset.');
      job.digest=digest;
      job.engine=engine;
      if(!refresh && saved && !stale){
        // Bypass is reversible, even for an older project's response.
        // Only an explicit reanalysis upgrades a verified fit.
        const held=locks();
        details=held.length?'Saved settings restored with current locks.':'Saved settings restored.';
        complete(job,held.length?makeEnhancement(saved,saved.amount,saved.character,held):{...saved,enabled:true});
        return;
      }
      const input=await source(bank,signal);
      if(!current(job))return;
      const loaded=engine?.profileBanks.find(b=>b.id===input.id);
      const live=loaded?{bank:loaded,digest:loaded.id==='generaluser'?engine!.generalDigest:loaded.id,workerUrl}:undefined;
      const verified=live?.digest===digest&&verifiedPreset(input,job.initial.instrument,live);
      const keep=!saved&&verified&&preservesOriginal(verified);
      if(keep&&!refresh&&engine){
        preserved={patch,digest,engine};
        details='No probes needed';
        cancel();
        return;
      }
      const profile=await analyzeEnhancement([input],job.initial.instrument,signal,msg=>{
        if(current(job))progress=msg;
      },analyzeBank,verified&&!refresh&&!stale?live:undefined);
      if(!current(job))return;
      if(profile.digest!==digest || profile.patch!==patch)throw Error('This preset has changed. Analyse it again.');
      const active=engine;
      let layerInfo='',recovery;
      if(active && !locks().length){
        progress='Comparing the SoundFont, model and blend…';
        try{
          const measured=await fitLayers(track,profile,(session,stop,seconds)=>
            job.pass.run(stop,pass=>active.renderProbe(session,pass,seconds)),signal,active.voiceContext.sampleRate);
          if(!current(job))return;
          if(measured){
            recovery=measured.recovery;
            layerInfo=measured.cached?' · blend reused':' · blend checked';
          }
        }catch{
          if(!current(job))return;
          layerInfo=' · blend comparison unavailable';
        }
      }
      const result=makeEnhancement({...profile,recovery},saved?.amount,saved?.character,locks());
      if(result.recovery){
        const detail='Restores detail as the '+(result.recovery.kind==='pop'?'popped':'picked')+' note rings.';
        result.summary=Object.keys(result.contour).length||result.variation ? result.summary+' '+detail : detail;
      }
      if(locks().length && !result.variation && !Object.keys(result.contour).length && !result.recovery)
        result.summary='Matching locks are active. Review them before analysing again.';
      details=profile.rendered+' new · '+profile.cached+' reused'+(profile.failed?' · '+profile.failed+' unavailable':'')+
        (profile.stored?'':' · cache unavailable')+layerInfo;
      // A diagnostic pass should not create a project edit when this
      // instrument is always left unchanged. Retain the audition controls.
      if(keep&&engine&&!result.recovery&&!result.variation&&!Object.keys(result.contour).length){
        preserved={patch,digest,engine};
        cancel();
        return;
      }
      complete(job,result);
    }catch(error){
      if(current(job)){
        failure=error instanceof Error?error.message:'Preset analysis failed. Try again.';
        cancel();
      }
    }finally{
      if(job===request && !current(job))cancel();
    }
  }
  function edit(changes:Partial<Enhancement>){
    if(!disabled && !request && saved && enabled)onChange({...track,enhancement:{...saved,...changes}});
  }
  function performance(enabled:boolean){
    if(disabled)return;
    const base=track.autoPerformance??{style:'finger' as const,variation:20,rhythm:true};
    onChange({...track,autoPerformance:{...base,enabled}});
  }
  function physical(enabled:boolean){
    if(disabled || !strings.enabled || !strings.blend)return;
    const physical={...(strings.physical??newStringModel(family)),enabled};
    onChange({...beginStrings(track),articulation:{...strings,physical}});
  }
  async function hear(){
    stop();
    const instrument=track.instrument;
    if(!ready){await initialize();await tick();}
    if(dialog?.open && instrument===track.instrument && ready && !disabled)onHear();
  }
</script>

<button class="enhance-trigger" disabled={disabled&&!request} class:engaged={enabled} aria-label="Automatic SoundFont Enhancement"
  aria-haspopup="dialog" title="Analyse and enhance the selected SoundFont preset"
  onclick={()=>dialog.showModal()}>Enhance{request?'…':enabled?' · '+amount+'%':''}</button>
<dialog class="enhance" bind:this={dialog} onclose={()=>{stop();if(!request)engine?.stopPreview();cache=undefined;same=false;ending=undefined;}} aria-labelledby="enhancement-title"
  onkeydowncapture={e=>{if(e.key==='Escape')e.stopPropagation();}}>
  <header>
    <div><small>{bank?.name??'Library unavailable'} · {track.instrument.name}</small>
      <h2 id="enhancement-title">Automatic SoundFont Enhancement</h2></div>
    <button aria-label="Close enhancement" onclick={()=>dialog.close()}>×</button>
  </header>
  <div class="content">
    <label class="switch">Enhance this preset
      <input type="checkbox" checked={enabled||!!request} disabled={!request&&(disabled||unavailable)}
        onchange={e=>{if(request)cancel();else if(e.currentTarget.checked)void enable();else edit({enabled:false});}}/>
    </label>
    <div class="status" role="status">
      {#if request}
        {disabled && ready && !request.result ? 'Analysis paused while the studio is busy.' : progress}
        <div>{enabled ? 'Your current sound stays active.' : 'The original sound stays active.'}
          You can keep editing during analysis.</div>
        <div class="line">
          <button onclick={()=>dialog.close()}>Continue in background</button>
          <button onclick={cancel}>Cancel analysis</button>
        </div>
      {:else if failure}<span class="warning">{failure}</span>
      {:else if unavailable}Load the original SoundFont to use this preset.
      {:else if originalOnly}
        Original sound retained for this preset. No project changes.
        <div class="line"><small>{details}</small>
          <button onclick={()=>enable(true)} {disabled}>Run full analysis</button>
        </div>
      {:else if stale}The SoundFont changed. Turn enhancement on to analyse this version.
      {:else if enabled && !amount}Bypassed at 0%. The instrument plays as written.
      {:else if enabled && saved}
        {saved.summary}
        {#if saved.recovery && layerContext(track)!==saved.recovery.context} Blend changed. Analyse again to restore detail.{/if}
        {#if !saved.recovery && !Object.keys(saved.contour).length}
          {#if saved.variation} Compare repeated notes to hear the variation.{:else} No changes applied.{/if}
        {/if}
      {:else}Analyse this preset locally across pitches and velocities. No reference recording needed.
      {/if}
    </div>
    <label class="amount">Enhancement amount <output>{amount}%</output>
      <input aria-label="Enhancement amount" type="range" min="0" max="100" step="1" value={amount}
        disabled={disabled||!enabled||!!request} oninput={e=>sliding=e.currentTarget.valueAsNumber}
        onpointercancel={()=>sliding=undefined} onblur={()=>sliding=undefined}
        onchange={e=>{edit({amount:e.currentTarget.valueAsNumber});sliding=undefined;}}/>
    </label>
    <label class="switch">Character
      <select aria-label="Character" value={saved?.character??'natural'} disabled={disabled||!enabled||!!request}
        onchange={e=>edit({character:e.currentTarget.value as Enhancement['character']})}>
        <option value="faithful">Faithful</option>
        <option value="natural">Natural</option>
        <option value="cinematic">Cinematic</option>
      </select>
    </label>
    {#if enabled}
      <div class="line"><small>{details||'Saved with this project'}</small>
        <button disabled={disabled||!!request} onclick={()=>enable(true)}>Analyse again</button></div>
    {/if}
    {#if isFretted(family)}
      <div class="separate">
        {#if family==='bass'}
          <label class="switch">Auto Performance
            <input type="checkbox" checked={!!track.autoPerformance?.enabled} {disabled} onchange={e=>performance(e.currentTarget.checked)}/>
          </label>
        {/if}
        <label class="switch">Physical resonance
          <input type="checkbox" checked={resonance} disabled={disabled||!strings.enabled||!strings.blend}
            onchange={e=>physical(e.currentTarget.checked)}/>
        </label>
        <small>{!strings.enabled || !strings.blend?'Enable string simulation with a positive blend in Soundboard.':
          'These controls remain independent of enhancement.'}</small>
      </div>
    {/if}
    {#if enabled || originalOnly}
      <div class="separate">
        <div class="line">
          <button onclick={auditionPhrase} disabled={disabled||!!request||!ready}>
            {preparing?'Cancel phrase':playing?'Stop phrase':'Audition phrase'}
          </button>
          {#if !originalOnly}
          <button class="compare" aria-label="Enhanced phrase" aria-pressed={compare} onclick={toggle}
            disabled={disabled||!!request}>{compare?'Enhanced':'Original'}</button>
          {/if}
        </div>
        <small aria-live="polite">
          {#if originalOnly}{preparing?'Preparing the original sound…':'Audition the original preset with your track settings.'}
          {:else if preparing}Rendering two level-matched takes…
          {:else if same}Both takes are identical. These settings leave this phrase unchanged.
          {:else if ending!==undefined}The first {noteName(ending)} plays without enhancement. Switch takes to compare the held {noteName(ending)} at the end.
          {:else if enabled && saved && (!amount||(!saved.recovery && !saved.variation && !Object.keys(saved.contour).length))}
            Both takes use the original sound with these settings.
          {:else}Switch between Original and Enhanced at matched levels. Timing and velocities stay the same.{/if}
        </small>
      </div>
    {/if}
    <footer>
      <button onclick={()=>{dialog.close();onAdvanced();}} disabled={disabled}>Advanced settings</button>
      <button class="primary" onclick={hear} disabled={disabled||!catalogued}>Audition note</button>
    </footer>
  </div>
</dialog>

<style>
  .enhance-trigger{white-space:nowrap}
  dialog.enhance{width:min(420px,calc(100vw - 20px));max-height:92dvh;background:#222727;color:#e5efec;
    border:1px solid #53605e;border-radius:10px;padding:0;box-shadow:0 12px 56px #0009;text-align:left}
  .enhance::backdrop{background:#0009}
  .enhance header,.enhance .switch,.enhance .line,.enhance footer{display:flex;align-items:center;justify-content:space-between;gap:12px}
  .enhance header{padding:16px;background:#1b201f;align-items:flex-start}
  .enhance h2{font-size:17px;font-weight:600;line-height:1.35;margin:5px 0 0}
  .enhance header button{font-size:19px;width:32px;flex-shrink:0}
  .content,.separate{display:grid;gap:12px}
  .content{padding:16px}
  .enhance small,.enhance .status{color:#b4c3bf;font-size:12px;line-height:1.45;overflow-wrap:anywhere;white-space:normal}
  .enhance .status{margin:0;padding:10px 12px;background:#192321;border-radius:6px;border-left:3px solid #629a8e}
  .enhance .status button{display:block;margin-top:8px}
  .enhance label{margin:0;color:#e5efec;font-size:13px;font-weight:500;flex-direction:row}
  .enhance label input[type=checkbox]{width:18px;height:18px;margin:0;accent-color:#83d2bc}
  .enhance label select{max-width:145px;width:auto;flex:none}
  .enhance .amount{display:grid;grid-template-columns:1fr auto;gap:8px}
  .enhance .amount input{grid-column:1/-1;width:100%;margin:0;accent-color:#83d2bc}
  output{color:#ace8cd;font-variant-numeric:tabular-nums}
  .separate,.enhance footer{border-top:1px solid #414a48;padding-top:12px}
  .compare{min-width:106px}
  .compare[aria-pressed=true]{color:#b6ffdf;border-color:#629a8e;background:#24453c}
  .warning{color:#ffc096}
  .enhance footer{flex-wrap:wrap}
  @media(pointer:coarse){.enhance button,.enhance select,.enhance .switch{min-height:38px}}
</style>
