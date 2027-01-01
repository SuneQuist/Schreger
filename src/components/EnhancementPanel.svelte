<script lang="ts">
  import { onDestroy, tick, untrack } from 'svelte';
  import { patchId, type Project, type Track } from '../core/project';
  import { noteName } from '../core/instruments';
  import type { CatalogBank } from '../core/catalog';
  import { makeEnhancement, type Enhancement } from '../core/enhancement';
  import { DEFAULT_ARTICULATION } from '../core/articulation';
  import { familyOf } from '../core/modelling';
  import { isFretted } from '../core/families';
  import { colour } from '../audio/reference';
  import { analyzeEnhancement, preservesOriginal, verifiedPreset } from '../audio/enhancement';
  import workerUrl from '../audio/preset-worker.ts?worker&url';
  import { analyzeBank } from '../audio/preset-search';
  import type { AudioEngine } from '../audio/engine';
  import { fitLayers, measurementRevision } from '../audio/layer-analysis';
  import { BackgroundPass } from '../audio/shared-probes';
  import { layerContext } from '../core/layer-recovery';
  import { canCompareStrings, chooseStrings, stringChoice, stringNames, stringWindows, type StringChoice } from '../audio/string-choice';
  import { physicalTrack, comparisonPair, startComparison, type PhraseControl, type Comparison } from '../audio/phrase-comparison';
  import PhraseDifference from './PhraseDifference.svelte';
  import { phraseDifference } from '../audio/phrase-difference';
  import { checkStringTiming, zoneReader } from '../audio/check-string-timing';
  import { activeTimings, timingContext, withTimings } from '../core/string-timing';
  import zoneUrl from '../audio/string-zone-worker.ts?worker&url';
  import checkUrl from '../audio/string-check-worker.ts?worker&url';
  import { renderRemembered } from '../audio/phrase-reuse';
  import type { BankSource } from '../audio/preset-profile';

  let { project, track, bank, engine, digest, ready, disabled, initialize, source, onChange, onHear, onAdvanced, onActivity }:{
    project:Project;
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
    onActivity?:(active:boolean)=>void;
  }=$props();

  let dialog:HTMLDialogElement;
  let visible=$state(false);
  $effect(()=>{
    const active=visible||!!request;
    untrack(()=>onActivity?.(active));
  });
  onDestroy(()=>onActivity?.(false));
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
  const three=$derived(canCompareStrings(track));
  const savedChoice=$derived(stringChoice(track));
  let timing=$state.raw<Awaited<ReturnType<typeof checkStringTiming>>>();
  let timingMessage=$state('');
  const savedCount=$derived(track.stringTiming?1+(track.stringTimings?.length??0):0);
  const fitted=$derived(track.stringTiming && engine && track.stringTiming.rate===engine.voiceContext.sampleRate &&
    activeTimings(project,track,engine.generalDigest).size===savedCount);
  const recheck=$derived(!!savedCount&&!fitted&&savedChoice===2&&three);
  const names=$derived(timing?[timing.savedSide?'Saved':'Original','Preset first','Adjusted']:stringNames);
  const currentSide=$derived(timing?(timing.savedSide?0:fitted?2:1):savedChoice);
  let compare=$state(1), preparing=$state(false), playing=$state(false);
  let mode=$state<PhraseControl>('enhance');
  const repeat=$state({enhance:false,strings:false});
  const busy=$derived(preparing||playing);
  function locked(which:PhraseControl){
    return disabled||!!request||!!starting||unavailable||(mode!==which&&busy);
  }
  let chart=$state.raw<ReturnType<typeof phraseDifference>>();
  let ending=$state<number>();
  let clips=$state.raw<Comparison>();
  let visual=$state(1);
  let impact=$state('');
  function showTake(i:number){
    const set=clips;
    if(!set||i<1||i>=set.takes.length)return;
    visual=i;
    const pair=comparisonPair(set,i);
    chart=phraseDifference(pair);
    impact='';
    if(mode==='strings' && set.takes.length===3){
      // In the five-note example the last note begins at 1 s. Use the
      // scheduled 6 ms preroll and the same attack grid for every side.
      const [a,b]=pair.takes.map(t=>stringWindows(t,timing?.target.start??1.006));
      if(a.attack===undefined||b.attack===undefined||a.upper===undefined||b.upper===undefined)return;
      const change=b.attack-a.attack;
      impact='Held note before matching · Attack '+(change>=0?'+':'')+change.toFixed(1)+' dB · Above 1 kHz '+
        a.upper.toFixed(1)+'% → '+b.upper.toFixed(1)+'%.';
      if(change< -3 || b.upper<a.upper*.65)
        impact+=' The attack may sound softer or darker. Keep Original if you hear no benefit.';
    }
  }
  function keepStrings(){
    if(!three||locked('strings')||preparing||mode!=='strings'||clips?.takes.length!==3||compare===currentSide)return;
    if(timing && locks().length){forget();failure='String settings are locked.';return;}
    const choice=timing&&compare?2:compare as StringChoice;
    if(timing && (timing.timing.context!==timingContext(project,track)||
      timing.timing.digest!==(track.instrument.bankId??engine?.generalDigest)||
      timing.timing.rate!==engine?.voiceContext.sampleRate)){
      forget();failure='Playback changed. Check the phrase again.';return;
    }
    const next=withTimings(chooseStrings(track,choice),timing&&compare===2?timing.accepted.map(x=>x.timing):[]);
    forget();
    if(!onChange(next))failure='The track changed. Try again.';
  }
  let jobController:AbortController|undefined;
  let audition:ReturnType<typeof startComparison>|undefined;
  let starting=$state<PhraseControl>();
  function stop(){
    jobController?.abort();
    jobController=undefined;
    audition?.close();
    audition=undefined;
    preparing=playing=false;
  }
  function forget(){
    stop();
    if(timing)compare=0;
    timing=undefined;timingMessage='';
    chart=undefined; clips=undefined;impact='';
    ending=undefined;
  }
  $effect(()=>{
    // Cancel an obsolete audition whenever its owner changes.
    void project; void track; void engine; void disabled; void digest;
    untrack(forget);
  });
  async function auditionPhrase(which:PhraseControl){
    if(preparing||playing){stop();return;}
    if(disabled||request||starting)return;
    const source=track,scene=project;
    if(!ready){
      starting=which;
      await initialize();await tick();
      if(starting!==which)return;
      starting=undefined;
      if(!dialog.open||track!==source||disabled||request||unavailable||!ready||stale&&which==='enhance')return;
    }
    const active=engine;
    if(!active)return;
    if(mode!==which){mode=which;compare=which==='strings'&&three?0:1;}
    if(which==='strings'&&!three&&compare===2)compare=1;
    const job=jobController=new AbortController();
    try{
      preparing=true;failure='';chart=undefined;ending=undefined;clips=undefined;impact='';
      active.stopPreview();
      await active.activate();
      job.signal.throwIfAborted();
      const wasTiming=!!timing;
      timing=undefined;timingMessage='';
      if(which==='strings' && three && savedChoice===2){
        const fit=await checkStringTiming(scene,source,active,job.signal,zoneReader(zoneUrl,checkUrl),()=>!!locks().length,
          value=>{if(jobController===job)timingMessage=value;});
        job.signal.throwIfAborted();
        if(scene!==project||source!==track||active!==engine||disabled||!dialog.open)return;
        timing=fit;

        if(!!fit!==wasTiming)compare=0;
        if(!fit && timingMessage)timingMessage='No reliable improvement. Preparing the regular comparison…';
      }
      const pair=timing?.comparison??await renderRemembered(source,active,job.signal,which);
      job.signal.throwIfAborted();
      if(source!==track||active!==engine||disabled||!dialog.open)return;
      clips=pair;
      if(!timing&&timingMessage)timingMessage='No reliable timing improvement. These are the regular examples.';
      showTake(compare|| (pair.takes.length===3?2:1));
      ending=pair.ending;
      audition=startComparison(active.voiceContext,pair,compare,()=>{playing=false;audition=undefined;},
        repeat[which]?{from:0,to:pair.takes[0].left.length}:undefined);
      playing=true;
    }catch(error){
      if(!job.signal.aborted)failure=error instanceof Error?error.message:'Could not render a phrase.';
    }finally{
      if(jobController===job){preparing=false;jobController=undefined;}
    }
  }
  function listen(which:PhraseControl,second:number){
    if(preparing)return;
    if(mode!==which){forget();mode=which;}
    compare=second;
    if(second)showTake(second);
    audition?.select(second);
  }
  function cancel(){
    request?.controller.abort();
    request?.pass.pause(false);
    request=undefined;
    progress='';
  }
  onDestroy(()=>{starting=undefined;cancel();stop();});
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
    forget();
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
            job.pass.run(stop,pass=>active.renderProbe(session,pass,seconds,0,false,'matched')),signal,active.voiceContext.sampleRate);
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
    onChange(withTimings(physicalTrack(track,enabled),[]));
  }
  async function hear(){
    stop();
    const instrument=track.instrument;
    if(!ready){await initialize();await tick();}
    if(dialog?.open && instrument===track.instrument && ready && !disabled)onHear();
  }
</script>

<button class="enhance-trigger" disabled={disabled&&!request} aria-label="Automatic SoundFont Enhancement"
  aria-haspopup="dialog" title="Check how this instrument responds and compare small changes in tone"
  onclick={()=>{visible=true;dialog.showModal();}}>Enhance{request?'…':enabled?' · '+amount+'%':''}</button>
<dialog class="enhance" bind:this={dialog} onclose={()=>{visible=false;starting=undefined;forget();if(!request)engine?.stopPreview();}} aria-labelledby="enhancement-title"
  onkeydowncapture={e=>{if(e.key==='Escape')e.stopPropagation();}}>
  <header>
    <div><h2 id="enhancement-title">Enhance this instrument</h2>
      <small>{bank?.name??'Library unavailable'} · {track.instrument.name}</small></div>
    <button aria-label="Close enhancement" onclick={()=>dialog.close()}>×</button>
  </header>
  <div class="content">
    <p>Enhance checks how this preset responds to soft and loud notes. It can vary repeated notes or shape how a note starts and fades. Your notes and SoundFont file stay intact.</p>
    <label class="switch">Enhance this preset
      <input type="checkbox" checked={enabled||!!request} disabled={!request&&(disabled||unavailable||!!starting)}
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
        Original sound retained for this preset. No project changes. Enhance leaves some distinctive or processed sounds alone.
        <div class="line"><small>{details}</small>
          <button onclick={()=>enable(true)} {disabled}>Run full analysis</button>
        </div>
      {:else if stale}The SoundFont changed. Turn enhancement on to analyse this version.
      {:else if enabled && !amount}Bypassed at 0%. Raise the amount to hear any adjustments.
      {:else if enabled && saved}
        {saved.summary}
        {#if saved.recovery && layerContext(track)!==saved.recovery.context} Blend changed. Analyse again to restore detail.{/if}
        {#if !saved.recovery && !Object.keys(saved.contour).length}
          {#if saved.variation} Compare repeated notes to hear the variation.{:else} No changes applied.{/if}
        {/if}
      {:else if saved}Enhance is off. Turn it back on to restore your saved settings.
      {:else}Turn this on to check the preset locally and apply any adjustments to this track. No recording needed.
      {/if}
    </div>
    <div class="settings">
      <label class="amount">Amount <output>{amount}%</output>
        <input aria-label="Enhancement amount" type="range" min="0" max="100" step="1" value={amount}
          disabled={disabled||!enabled||!!request} oninput={e=>{sliding=e.currentTarget.valueAsNumber;forget();}}
          onpointercancel={()=>sliding=undefined} onblur={()=>sliding=undefined}
          onchange={e=>{edit({amount:e.currentTarget.valueAsNumber});sliding=undefined;}}/>
      </label>
      <label class="character">Character
        <select aria-label="Character" value={saved?.character??'natural'} disabled={disabled||!enabled||!!request}
          onchange={e=>edit({character:e.currentTarget.value as Enhancement['character']})}>
          <option value="faithful">Faithful</option>
          <option value="natural">Natural</option>
          <option value="cinematic">Cinematic</option>
        </select>
      </label>
    </div>
    {#if enabled}
      <small>{saved?.character==='faithful'?'Faithful keeps changes gentle.':saved?.character==='cinematic'?'Cinematic gives the changes more emphasis.':'Natural uses the measured balance.'}
        Amount controls how much of the adjustment you hear.</small>
      <div class="line"><small>{details||'Saved with this project'}</small>
        <button disabled={disabled||!!request} onclick={()=>enable(true)}>Analyse again</button></div>
    {/if}
    {#if enabled || originalOnly}
      <section>
        <h3>Hear what changed</h3>
        <small>{originalOnly?'Play a five-note example with your current sound.':
          'Play five example notes to see the waveforms. Switch between takes as they play at matched volume.'}</small>
        {@render comparison('enhance',['Original','Enhanced'])}
      </section>
    {/if}
    {#if isFretted(family)}
      <section>
        <h3>Separate playing controls</h3>
        {#if family==='bass'}
          <label class="switch">Auto Performance
            <input type="checkbox" checked={!!track.autoPerformance?.enabled} {disabled} onchange={e=>performance(e.currentTarget.checked)}/>
          </label>
          <small>Choose playing techniques from the notes in your bass line.</small>
        {/if}
        <label class="switch">Physical string model
          <input type="checkbox" checked={resonance} disabled={disabled||!strings.enabled||!strings.blend}
            onchange={e=>physical(e.currentTarget.checked)}/>
        </label>
        <small>Simulates how the string vibrates. This can soften the attack or reduce brightness.
          {#if !strings.enabled || !strings.blend}Enable string simulation with a positive blend in Soundboard.
          {:else if three}Preset first keeps the SoundFont attack and fades in the string on plain notes. Marked techniques keep their usual sound.
          {:else}Compare with Enhance off on both sides. The checkbox above controls your track.{/if}</small>
        {#if strings.enabled && strings.blend}
          {#if three}
            <small>On this track · {fitted?'Adjusted':stringNames[savedChoice]}. Original turns off the model.
              {#if savedChoice===2} Check isolated held notes in a phrase up to 12 seconds. If none qualify, you’ll hear five example notes.
              {:else} Compare five plain notes with Enhance off. Use Preset first to check timing on your own phrase.{/if}</small>
          {/if}
          {@render comparison('strings',three?names:['Model off','Model on'])}
          {#if three && mode==='strings' && clips?.takes.length===3}
            {#if timing}
              <small>Listen for the ring after the pluck. Adjusted changes only the simulated string and returns before release.
                Keep your current sound if you hear no benefit.</small>
              <details class="verified">
                <summary>Adjusted · {timing.accepted.length} of {timing.checked} held {timing.checked===1?'note':'notes'}</summary>
                {#each timing.accepted as fit}
                  <small>Note {fit.target.index+1} · {noteName(fit.target.n.key)} · {(fit.timing.frames48/48).toFixed(2)} ms
                    {fit.standard!==fit.timing.frames48?' · protects an overtone':''}</small>
                {/each}
              </details>
            {:else if timingMessage}<small>{timingMessage}</small>{/if}
            <div class="line"><small>Preview · {names[compare]}</small>
              {#if currentSide!==compare}
                <button disabled={disabled||!!request||preparing} onclick={keepStrings}>Use {names[compare]} on track</button>
              {:else}<small>Current track setting</small>{/if}
            </div>
          {/if}
        {/if}
        {#if track.stringTiming}
          <div class="line"><small>{#if fitted}Timing active on {savedCount} {savedCount===1?'note':'notes'}.
              {:else if !engine}Saved timing will be checked when audio starts.
              {:else}Saved timing is inactive. {recheck?'Recheck the edited phrase to hear a new suggestion.':'Check the preset and playback settings.'}{/if}</small>
            <button disabled={disabled||!!request||preparing} onclick={()=>{forget();onChange(withTimings(track,[]));}}>Clear timing</button></div>
        {/if}
      </section>
    {/if}
    <footer>
      <button onclick={()=>{dialog.close();onAdvanced();}} disabled={disabled}>Advanced settings</button>
      <button onclick={hear} disabled={disabled||!catalogued||!!starting}>Audition note</button>
    </footer>
  </div>
</dialog>

{#snippet comparison(which:PhraseControl, labels:readonly string[])}
  <div class="line">
    <button class="primary" onclick={()=>auditionPhrase(which)} disabled={locked(which)}>
      {starting===which?'Starting audio…':mode===which&&preparing?'Cancel phrase':mode===which&&playing?'Stop phrase':which==='strings'?(recheck?'Recheck phrase':'Compare strings'):'Audition phrase'}
    </button>
    {#if which==='strings'||!originalOnly}
      <div class="sides" role="group" aria-label={which==='strings'?'String model comparison':'Enhancement comparison'}>
        {#each labels as label,i}
          <button aria-pressed={(mode===which?compare:labels.length===3?0:1)===i} aria-label={which==='strings'?label:label+' phrase'} disabled={locked(which)||preparing}
            onclick={()=>listen(which,i)}>{label}</button>
        {/each}
      </div>
    {/if}
    <label class="loop"><input type="checkbox" aria-label={which==='strings'?'Loop string comparison':'Loop enhancement comparison'}
      disabled={busy||locked(which)} bind:checked={repeat[which]}/>Loop</label>
  </div>
  {#if mode===which}
    <div class="help" aria-live="polite">
      {#if preparing}<small>{which==='strings'&&timingMessage?timingMessage:which!=='strings'&&originalOnly?'Preparing the original sound…':labels.length===3?'Matching three string examples…':'Rendering two level-matched takes…'}</small>
      {:else if chart}
        {#if ending!==undefined && chart.change}
          <small>The first {noteName(ending)} plays without enhancement. Compare the held {noteName(ending)} at the end.</small>
        {/if}
        <PhraseDifference {chart} labels={[labels[0],labels[visual]]}/>
        {#if impact}<small class="attack">{impact}</small>{/if}
      {:else if which!=='strings' && enabled && saved && (!amount||(!saved.recovery && !saved.variation && !Object.keys(saved.contour).length))}
        <small>Both takes use the original sound with these settings.</small>
      {/if}
    </div>
  {/if}
{/snippet}

<style>
  .verified {font-size: .86rem; line-height: 1.55}
  .verified summary {cursor: pointer}
  .verified small {display: block; font-size: inherit; margin-left: 1rem}
  .enhance-trigger{white-space:nowrap}
  dialog.enhance{width:min(480px,calc(100vw - 20px));max-height:calc(100dvh - 24px);
    background:var(--panel);color:var(--text);border:1px solid var(--control-line);border-radius:8px;
    padding:0;box-shadow:0 12px 56px #0005;text-align:left;overflow:hidden;white-space:normal}
  dialog.enhance[open]{display:flex;flex-direction:column}
  .enhance::backdrop{background:#0008}
  .enhance header,.enhance .switch,.enhance .line{display:flex;align-items:center;justify-content:space-between;gap:8px}
  .enhance header{padding:14px 16px;flex:none;border-bottom:1px solid var(--line)}
  .enhance h2,.enhance h3{margin:0;font-size:14px;font-weight:600;line-height:1.35;color:var(--text)}
  .enhance h2{font-size:17px;margin-bottom:3px}
  .enhance header button{font-size:18px;width:32px;padding:4px;flex-shrink:0}
  .content,section{display:grid;grid-template-columns:minmax(0,1fr);gap:10px}
  .content{min-height:0;overflow:auto;overscroll-behavior:contain;padding:14px 16px}
  .enhance p,.enhance small,.enhance .status{color:var(--secondary-text);font-size:12px;line-height:1.45;overflow-wrap:anywhere;white-space:normal}
  .enhance p{font-size:13px;margin:0}
  .enhance .status{margin:0;padding:9px 10px;background:var(--control);border-radius:4px}
  .enhance .status .line{margin-top:8px}
  .enhance .line{flex-wrap:wrap}
  .enhance footer{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));padding:0;background:transparent}
  .enhance footer button{white-space:normal;overflow-wrap:anywhere}
  .enhance label{margin:0;color:var(--text);font-size:13px;font-weight:500;flex-direction:row}
  .enhance label input[type=checkbox]{width:17px;height:17px;margin:0}
  .enhance label select{width:100%;margin:0}
  .settings{display:grid;grid-template-columns:minmax(0,1fr) 120px;gap:18px}
  .enhance .amount,.enhance .character{display:grid;gap:4px;align-items:center}
  .enhance .amount{grid-template-columns:minmax(0,1fr) auto}
  .enhance .amount input{grid-column:1/-1;width:100%;margin:0}
  .enhance .loop{display:flex;align-items:center;gap:5px;font-size:12px}
  output{color:var(--accent);font-variant-numeric:tabular-nums}
  section,.enhance footer{border-top:1px solid var(--line);padding-top:12px}
  .sides{display:flex;min-width:0;max-width:100%}
  .sides button{min-width:0;white-space:normal;overflow-wrap:anywhere}
  .sides:has(> button:nth-child(3)){order:1;width:100%}
  .sides:has(> button:nth-child(3)) button{flex:1;padding-inline:5px}
  .sides button+button{margin-left:-1px;border-radius:0}
  .sides button:is(:focus-visible,[aria-pressed=true]){z-index:1}
  .attack{margin-top:5px}
  .sides button:first-child{border-radius:3px 0 0 3px}
  .sides button:last-child{border-radius:0 3px 3px 0}
  .sides button[aria-pressed=true]{color:var(--mode-text);border-color:var(--active-line);background:var(--active-bg)}
  .help:empty{display:none}
  .help small{display:block}
  .warning{color:var(--error)}
  @media(max-width:425px){
    .enhance header,.content{padding:12px}
    .settings{gap:10px;grid-template-columns:minmax(0,1fr) 107px}
    .sides{order:1;width:100%}.sides button{flex:1}
    .enhance button{white-space:normal}
  }
  @media(pointer:coarse){.enhance button,.enhance select,.enhance .switch{min-height:var(--button-height)}}
</style>
