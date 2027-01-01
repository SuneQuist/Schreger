<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { type Project, type Track } from '../core/project';
  import type { Scope } from '../core/reconstruction';
  import type { CatalogBank } from '../core/catalog';
  import type { HumanOptions, HumanPart, HumanStyle } from '../core/humanize-performance';
  import { applyHumanize, canReviewTrack, measuredScore, restoreHumanize, reviewScope } from '../core/humanize-review';
  import { actionLabel } from '../core/articulation';
  import { noteName } from '../core/instruments';
  import type { BalanceRow } from '../core/balance-mix';
  import type { AudioEngine } from '../audio/engine';
  import { balanceLevel, compareLevels, levelTake, mixWindow } from '../audio/balance-analysis';
  import { startComparison, type Comparison } from '../audio/phrase-comparison';
  import { reviewBalance, reviewSound, type SoundReview } from '../audio/humanize-analysis';
  import { analyzeBank } from '../audio/preset-search';
  import preset from '../audio/preset-worker.ts?worker&url';
  import instrument from '../audio/instrument-worker.ts?worker&url';
  import zones from '../audio/string-zone-worker.ts?worker&url';
  import check from '../audio/string-check-worker.ts?worker&url';
  import workerUrl from '../core/humanize-worker.ts?worker&url';
  import CompositionPanel from './CompositionPanel.svelte';

  let {project,track,initial,selection,banks,device,position,locked,onApply,onClose,enhancement,
    onReview,onCompare,onBalance,onInterpret,onEnhance}:{
    project:Project;track:Track;initial:{label:string;ids?:Scope};selection:readonly string[];
    banks:readonly CatalogBank[];device:()=>Promise<AudioEngine>;position:number;locked:(t:Track)=>boolean;
    onApply:(v:Project)=>boolean;onClose:()=>void;enhancement?:{disabled:boolean;status:string};
    onReview:(label:string,ids?:Scope)=>void;onCompare:()=>void;onBalance:()=>void;
    onInterpret:()=>void;onEnhance:()=>void;
  }=$props();
  const base=untrack(()=>project);
  const byId=new Map(base.tracks.map(t=>[t.id,t]));
  const styles:HumanStyle[]=['automatic','natural','expressive'];
  const categories=[['velocity','Velocity'],['articulation','Articulations'],['expression','Sustained expression'],
    ['timing','Timing'],['length','Note length']] as const;
  const cache=new Map<string,SoundReview>();
  let dialog:HTMLDialogElement;
  let mode=$state(untrack(()=>initial.label));
  let options=$state<HumanOptions>({style:'automatic',strength:85,velocity:true,articulation:true,expression:true,timing:false,length:false});
  let mask=$derived(reviewScope(base,track,mode,initial.ids,selection,position,locked));
  let original=$derived(restoreHumanize(base,mask.ids,mask.whole));
  let parts=$state.raw<HumanPart[]>([]), sounds=$state.raw<SoundReview[]>([]), balance=$state.raw<BalanceRow[]>([]);
  let presets=$state.raw(new Set<string>()),noTone=$state.raw(new Set<string>()),trims=$state.raw(new Set<string>());
  let scoreOnly=$state(false),page=$state(0),partId=$state('');
  let proposed=$state.raw(base),job=$state.raw<AbortController>(),rendering=$state(false);
  let progress=$state(''),error=$state(''),notice=$state(''),showNew=$state(true);
  let player=$state.raw<ReturnType<typeof startComparison>>(),audio=$state.raw<Comparison>();
  let stale=$derived(project!==base);
  let ready=$derived(!job&&!stale&&proposed!==base);
  let active=$derived(parts.find(x=>x.id===partId)??parts.find(x=>x.notes.length)??parts[0]);
  let inspected=$derived.by(()=>{
    if(!active)return [];
    const notes=new Map(byId.get(active.id)!.notes.map(n=>[n.id,n]));
    return active.notes.slice(page*24,page*24+24).map(d=>({d,n:notes.get(d.id)!}));
  });
  let totals=$derived.by(()=>{
    const notes=parts.flatMap(x=>x.notes);
    return {notes:notes.length,velocity:notes.filter(n=>n.velocity!==undefined).length,
      articulation:notes.filter(n=>n.actions||n.articulation).length,expression:notes.filter(n=>n.swell||n.contour).length,
      timing:parts.reduce((n,x)=>n+x.timingCount,0),length:parts.reduce((n,x)=>n+x.lengthCount,0)};
  });
  function toneFor(s:SoundReview){return presets.has(s.id)?s.alternative?.enhancement:s.enhancement;}
  const choices=$derived(sounds.map(s=>({s,alt:s.alternative,tone:toneFor(s)})));
  const conservative=$derived(parts.length>0&&parts.every(x=>x.preserved));
  const switched=$derived(choices.some(({alt,s})=>alt&&presets.has(s.id)));
  const enhanced=$derived(choices.some(({tone,s})=>tone&&!noTone.has(s.id)));
  const mixSelected=$derived(balance.filter(r=>trims.has(r.id)));
  function stop(){player?.close();player=undefined;}
  function cancel(){
    job?.abort();job=undefined;stop();audio=undefined;rendering=false;
  }
  function close(){cancel();dialog.close();onClose();}
  async function advanced(open:()=>void){
    const pending=opening;
    cancel();
    if(pending){
      const task=job=new AbortController();
      progress='Opening the advanced tool…';
      await pending.catch(()=>{});
      if(task.signal.aborted)return;
    }
    close();open();
  }
  function reviewAdvanced(){
    const review=onReview,label=mode,ids=mode==='Instrument'||mode==='Arrangement'?undefined:mask.ids;
    advanced(()=>review(label,ids));
  }
  function approve(next:Project){
    if(job||stale||next===base)return;
    cancel();
    if(onApply(next))close();
    else error='Could not save this review. Your score is unchanged.';
  }
  function plan(score:Project,signal:AbortSignal){
    return new Promise<HumanPart[]>((resolve,reject)=>{
      signal.throwIfAborted();
      const worker=new Worker(workerUrl,{type:'module'});
      const end=()=>{worker.terminate();signal.removeEventListener('abort',abort);};
      const abort=()=>{end();reject(signal.reason);};
      signal.addEventListener('abort',abort,{once:true});
      worker.onmessage=({data})=>{end();data.error?reject(Error(data.error)):resolve(data.parts);};
      worker.onerror=()=>{end();reject(Error('Could not start the performance analysis.'));};
      try{worker.postMessage({score:{...score,patterns:undefined,audioTracks:undefined},options:$state.snapshot(options),scope:mask.ids});}
      catch(e){end();reject(e);}
    });
  }
  function updateMix(){
    stop();audio=undefined;
    const tones=new Set(sounds.filter(s=>toneFor(s)&&!noTone.has(s.id)).map(s=>s.id));
    proposed=applyHumanize(base,parts,mask.ids,mask.whole,sounds,presets,tones,balance.filter(r=>trims.has(r.id)));
  }
  const toggle=(s:Set<string>,id:string)=>{const copy=new Set(s);if(!copy.delete(id))copy.add(id);return copy;};
  let opening:Promise<AudioEngine>|undefined;
  function getDevice(){return opening??=device().finally(()=>opening=undefined);}
  async function evaluate(delay=0){
    cancel();trims=new Set();
    const task=job=new AbortController(),signal=task.signal;
    const report=(msg:string)=>{if(!signal.aborted)progress=msg;};
    error='';notice='';progress='Reading the phrase…';page=0;proposed=base;balance=[];
    try{
      if(delay)await new Promise(r=>setTimeout(r,delay));
      signal.throwIfAborted();
      const {ids,whole}=mask;
      let rows=ids.size?await plan(base,signal):[];
      signal.throwIfAborted();
      const reviews:SoundReview[]=[];
      const eligible=rows.filter(x=>!x.preserved&&ids.has(x.id)&&options.strength>0);
      let engine:AudioEngine|undefined;
      if(eligible.length&&!scoreOnly){
        report('Preparing the installed instruments…');
        try{engine=await getDevice();}
        catch{notice='Audio analysis unavailable. The score review is still available.';}
        signal.throwIfAborted();
        if(engine)for(const [i,row] of eligible.entries()){
          const t=byId.get(row.id)!,key=mode+'|'+t.id;
          try{
            const sound=cache.get(key)??await reviewSound(base,t,ids.get(t.id)!,canReviewTrack(base,t,whole),banks,engine,
              {instrument,zones,check,preset,analyze:analyzeBank},signal,msg=>report((i+1)+' of '+eligible.length+' · '+t.name+' · '+msg));
            signal.throwIfAborted();cache.set(key,sound);reviews.push(sound);
          }catch{signal.throwIfAborted();notice='Some presets could not be measured. Their notes use score evidence.';}
        }
        if(reviews.length){
          report('Shaping dynamics and gestures…');
          rows=await plan(measuredScore(base,reviews,presets,whole),signal);
          signal.throwIfAborted();
        }
      }
      parts=rows;sounds=reviews;
      if(!options.strength){parts=[];sounds=[];return;}
      updateMix();
      if(engine&&mode==='Arrangement'&&eligible.length){
        const eligibleIds=new Set(eligible.map(x=>x.id));
        const hold=new Set(base.tracks.filter(t=>!eligibleIds.has(t.id)||!canReviewTrack(base,t,whole)||
          t.automation?.length||t.sections?.some(s=>s.automation?.length)).map(t=>t.id));
        try{
          const mix=await reviewBalance(proposed,engine,hold,signal,report);
          signal.throwIfAborted();
          balance=mix.filter(r=>!hold.has(r.id));updateMix();
        }catch{signal.throwIfAborted();notice='Could not verify arrangement levels. All faders stay unchanged.';}
      }
    }catch(e){if(!signal.aborted){proposed=base;parts=[];sounds=[];error=e instanceof Error?e.message:'Could not prepare this interpretation.';}}
    finally{if(job===task){job=undefined;progress='';}}
  }
  // A subset of suggested fader changes can produce a hotter mix than
  // the complete measured set. Re-render that exact subset before approval.
  async function selectTrim(id:string){
    const previous=trims;
    trims=toggle(trims,id);updateMix();error='';
    if(!trims.size||trims.size===balance.length)return;
    const task=job=new AbortController(),signal=task.signal;
    progress='Checking the selected faders…';
    try{
      const engine=await getDevice();signal.throwIfAborted();
      const session=applyHumanize(base,parts,mask.ids,mask.whole,sounds,presets,
        new Set(sounds.filter(s=>toneFor(s)&&!noTone.has(s.id)).map(s=>s.id)),[]);
      const {seconds,seek}=mixWindow(session,4);
      const before=balanceLevel(await levelTake(engine,session,signal,seconds,seek));
      const after=balanceLevel(await levelTake(engine,proposed,signal,seconds,seek));
      signal.throwIfAborted();
      if(after.peak>Math.max(-1,before.peak+.05)||after.lufs<=-70)throw Error();
    }catch{
      if(!signal.aborted){
        trims=previous;updateMix();error='Could not verify headroom for those faders. The previous mix is retained.';
      }
    }finally{if(task===job){job=undefined;progress='';}}
  }
  function changeScope(v:string){
    mode=v;partId='';presets=new Set();noTone=new Set();trims=new Set();parts=[];sounds=[];evaluate();
  }
  function side(v:boolean){showNew=v;player?.select(v);}
  async function hear(){
    if(player){stop();return;}
    if(!ready)return;
    const task=job=new AbortController(),signal=task.signal;
    rendering=true;error='';progress='Preparing audio…';
    try{
      const engine=await getDevice();signal.throwIfAborted();
      await engine.activate();signal.throwIfAborted();engine.stopPreview();
      if(!audio){
        const focus=mode!=='Arrangement'&&mask.ids.size===1?byId.get([...mask.ids.keys()][0]):undefined;
        const excerpt=(p:Project)=>focus?{...p,audioTracks:undefined,tracks:p.tracks.map(t=>({...t,muted:t.id!==focus.id,solo:false}))}:p;
        const hits=new Set(parts.flatMap(x=>x.notes.map(n=>n.id)));
        const {seconds,seek}=mixWindow(base,7,focus,hits.size?hits:focus?mask.ids.get(focus.id):undefined);
        progress='Rendering original · 1 of 2';
        const first=await levelTake(engine,excerpt(base),signal,seconds,seek);
        signal.throwIfAborted();progress='Rendering recommendation · 2 of 2';
        const last=await levelTake(engine,excerpt(proposed),signal,seconds,seek);
        signal.throwIfAborted();
        const length=Math.min(first.left.length,last.left.length);
        const takes=[first,last].map(t=>({...t,left:t.left.subarray(0,length),right:t.right.subarray(0,length)}));
        audio=compareLevels(takes,takes.map(t=>balanceLevel(t,false)));
      }
      if(project!==base)throw Error('The score changed. Open Humanize again.');
      player=startComparison(engine.voiceContext,audio,showNew,()=>player=undefined);
    }catch(e){if(!signal.aborted)error=e instanceof Error?e.message:'Could not preview.';}
    finally{if(job===task){job=undefined;progress='';rendering=false;}}
  }
  onMount(()=>{dialog.showModal();evaluate();return cancel;});
</script>

<dialog bind:this={dialog} aria-label="Humanize" aria-busy={!!job} oncancel={e=>{e.preventDefault();close();}}>
  <header><h2>Humanize</h2><button onclick={close}>Close</button></header>
  <div class="scroll">
    <div class="line controls">
      <label>Scope
        <select aria-label="Scope" value={mode} onchange={e=>changeScope(e.currentTarget.value)}>
          {#if initial.label==='Selected sections'||initial.label==='Imported notes'}<option>{initial.label}</option>{/if}
          <option disabled={!selection.length&&initial.label!=='Selected notes'}>Selected notes</option>
          <option>Phrase</option><option>Instrument</option><option>Arrangement</option>
        </select>
      </label>
      <div class="line styles">
        {#each styles as style}
          <button aria-pressed={options.style===style} onclick={()=>{options.style=style;evaluate();}}>{style[0].toUpperCase()+style.slice(1)}</button>
        {/each}
      </div>
    </div>
    <label class="strength">Strength <input type="range" min="0" max="100" aria-label="Strength" value={options.strength}
      oninput={e=>{options.strength=e.currentTarget.valueAsNumber;evaluate(180);}}/><span>{options.strength}%</span></label>
    {#if mask.held.length}<p>Parameter locks kept on {mask.held.join(', ')}.</p>{/if}
    {#if stale}<p role="alert">The score changed. Reopen Humanize to review the current version.</p>{/if}
    {#if error}<p role="alert">{error}</p>{/if}
    <section>
      {#if mode==='Phrase'}<small>Phrase around the first selected note or playhead · {mask.ids.get(track.id)?.size??0} notes</small>{/if}
      {#if job&&!rendering}
        <div class="line" role="status"><strong>{progress}</strong>
          {#if !scoreOnly}<button onclick={()=>{scoreOnly=true;evaluate();}}>Use score only</button>{/if}
        </div>
      {:else}
        <div class="line">
          <strong>{totals.notes?totals.notes+(totals.notes===1?' note would change':' notes would change'):proposed!==base?'Sound adjustments only':!mask.ids.size?'No available notes in this scope':!options.strength?'Strength is zero':sounds.some(s=>s.alternative)||balance.length?'Optional changes available':conservative?'Keep the original performance':'No changes selected'}</strong>
          {#if proposed!==base}<small>Preview only · Apply to edit the score</small>{/if}
        </div>
        {#if active}
          <div class="line">
            {#if parts.length>1}
              <select aria-label="Inspect instrument" value={active.id} onchange={e=>{partId=e.currentTarget.value;page=0;}}>
                {#each parts as x}<option value={x.id}>{byId.get(x.id)?.name} · {x.notes.length}</option>{/each}
              </select>
            {:else}<b>{byId.get(active.id)?.name}</b>{/if}
            <small>{active.role} · {active.preserved?'original':active.style}</small>
          </div>
          <p>{active.rationale}</p>
          {#if active.notes.length&&active.diagnosis}
            <small>{active.diagnosis} · {active.notes.filter(n=>n.velocity!==undefined).length} velocity changes · {active.notes.filter(n=>n.actions).length} gestures · {active.notes.filter(n=>n.swell).length} swells</small>
          {/if}
          {#if active.notes.length}
            <details>
              <summary>Note changes · {active.notes.length}</summary>

              {#each active.reasons as reason}{#if reason!==active.rationale}<p>{reason}</p>{/if}{/each}
              {#each inspected as {d,n}}
                <div class="note"><b>{noteName(n.key)}</b><span>{n.velocity} → {d.velocity??n.velocity}</span>
                  <span>{#if d.actions}<b>{actionLabel(d.actions)}</b> · {/if}{d.reason}{d.delay?' · '+d.delay+' ticks':''}{d.length?' · length '+d.length:''}{d.swell?' · '+d.swell+' dB swell':''}</span></div>
              {/each}
              {#if active.notes.length>24}<div class="line"><button disabled={!page} onclick={()=>page--}>Previous</button>
                <small>{page*24+1}–{page*24+inspected.length} of {active.notes.length}</small>
                <button disabled={(page+1)*24>=active.notes.length} onclick={()=>page++}>Next</button></div>{/if}
            </details>
          {/if}
        {/if}
      {/if}
    </section>
    <div class="categories">
      {#each categories as [key,title]}
        <label><input type="checkbox" aria-label={title} checked={options[key]} onchange={e=>{options[key]=e.currentTarget.checked;evaluate();}}/>
          {title}{#if !job||rendering}<small>{totals[key]||'–'}</small>{/if}</label>
      {/each}
    </div>
    <small>Timing and note length are optional score edits. Protected and approved notes stay in place.</small>
    {#if notice}<p>{notice}</p>{/if}
    {#if scoreOnly}<div class="line"><small>Using the score only</small><button onclick={()=>{scoreOnly=false;evaluate();}}>Check sound</button></div>{/if}
    {#if !job||rendering}
      {#each choices as {s,alt,tone}}
        {#if alt||tone}
          <section>
            <b>{byId.get(s.id)?.name} · Sound</b>
            {#if alt}<label><input type="checkbox" checked={presets.has(s.id)} onchange={()=>{presets=toggle(presets,s.id);evaluate();}}/>
              Switch to {alt.option.bankName} · {alt.option.instrument.name}</label>
              <small>{alt.reason}</small>{/if}
            {#if tone}<label><input type="checkbox" checked={!noTone.has(s.id)} onchange={()=>{noTone=toggle(noTone,s.id);evaluate();}}/>
              Enhance · {tone.summary}</label>{/if}
          </section>
        {/if}
      {/each}
      {#if balance.length}
        <section><strong>Arrangement balance</strong>
          {#each balance as r}
            <label><input type="checkbox" checked={trims.has(r.id)} onchange={()=>selectTrim(r.id)}/>
              {r.name} · {r.from} → {r.to} ({(20*Math.log10(r.to/r.from)).toFixed(1)} dB)</label>
            <small>{r.reason}</small>
          {/each}
        </section>
      {/if}
      {#if sounds.length}
        <details><summary>SoundFont checks</summary>
          {#each sounds as s}<p><b>{byId.get(s.id)?.name}</b> · {s.reasons.join(' ')||'Keep the current preset.'}</p>{/each}
          {#if !mask.whole.size}<small>Preset, tone and mix changes require a whole instrument or arrangement.</small>{/if}
        </details>
      {/if}
    {/if}
    <div class="compare">
      <div class="line">
        <button disabled={!ready} onclick={hear}>{player?'Stop preview':audio?'Replay':'Preview'}</button>
        <div class="line">
          <button aria-pressed={!showNew} onclick={()=>side(false)}>Original</button>
          <button aria-pressed={showNew} onclick={()=>side(true)}>Recommended</button>
        </div>
      </div>
      <small role="status">{rendering?progress:'Level-matched excerpt · Switch while listening'}</small>
    </div>
    <CompositionPanel {track} {enhancement} disabled={stale}
      onReview={reviewAdvanced}
      onCompare={()=>advanced(onCompare)} onBalance={()=>advanced(onBalance)}
      onInterpret={()=>advanced(onInterpret)} onEnhance={()=>advanced(onEnhance)} />
    {#if original!==base}
      <div class="line"><button disabled={!!job||stale} onclick={()=>approve(original)}>Restore original</button>
        <small>Reverts unedited Humanize changes in this scope.</small></div>
    {/if}
  </div>
  <footer><button onclick={close}>Discard</button>
    {#if ready&&(switched||mixSelected.length||enhanced||options.timing&&totals.timing||options.length&&totals.length)}
      <small>{[switched&&'Preset',enhanced&&'Tone',mixSelected.length>0&&'Mix',options.timing&&totals.timing>0&&'Timing',options.length&&totals.length>0&&'Length'].filter(Boolean).join(' · ')}</small>
    {/if}
    <button class="primary" disabled={!ready} onclick={()=>approve(proposed)}>Apply recommendation</button>
  </footer>
</dialog>

<style>
  dialog{width:min(610px,96vw);max-width:96vw;max-height:94dvh;padding:0;border:1px solid var(--control-line);background:var(--panel);color:var(--text);border-radius:10px;font-size:13px;overflow:hidden}
  dialog[open]{display:flex;flex-direction:column}
  dialog::backdrop{background:#0008}
  header,footer,.line,label{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
  header,footer,.line{justify-content:space-between}
  header,footer{padding:10px 15px;flex:none}
  header{border-bottom:1px solid var(--line)}
  footer{border-top:1px solid var(--line)}
  .scroll{overflow:auto;overscroll-behavior:contain;padding:14px 15px;display:grid;grid-template-columns:minmax(0,1fr);gap:12px;min-height:0;overflow-wrap:anywhere;line-height:1.45;touch-action:pan-y}
  h2{margin:0;font-size:17px}
  p{margin:0}
  small{color:var(--secondary-text);font-size:12px}
  section,.compare,details[open]{display:grid;gap:7px;min-width:0}
  section,.compare{border-block:1px solid var(--line);padding-block:12px}
  button,select{min-height:34px;max-width:100%}
  button[aria-pressed=true],.primary{background:var(--active-bg);border-color:var(--active-line)}
  .styles{gap:4px}
  label{font-weight:500;flex-wrap:nowrap;min-width:0}
  .strength input{min-width:0;flex:1}
  .strength span{width:3.2em;text-align:right}
  .categories{display:grid;grid-template-columns:repeat(auto-fit,minmax(158px,1fr));gap:7px 12px}
  .categories label{min-height:26px}
  .categories small{margin-left:auto;font-variant-numeric:tabular-nums}
  input[type=checkbox]{flex-shrink:0;margin:0}
  summary{cursor:pointer;padding:5px 8px;font-weight:600}
  footer small{font-size:11px}
  @media(max-width:550px){footer small{display:none}}
  .note{display:grid;grid-template-columns:34px 70px 1fr;gap:5px;border-top:1px solid var(--line);padding-top:6px;font-size:12px}
  .note span:last-child{color:var(--secondary-text)}
  [role=alert]{color:var(--error)}
  @media(max-width:480px){.styles{width:100%}.styles button{flex:1;padding-inline:5px}.scroll{padding:10px}.note{grid-template-columns:35px 1fr}.note span:last-child{grid-column:span 2}.compare>.line{justify-content:center}.categories{gap:3px}}
  @media(max-height:460px),(max-width:360px){header,footer{padding:5px 8px}button{min-height:32px;padding-inline:6px}}
</style>
