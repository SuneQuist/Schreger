<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { naturalOptions, type PartProposal, type RebuildOptions } from '../core/reconstruct-score';
  import { approveReconstruction, bakeReconstruction, editableRebuilt, writtenForReview, withoutReconstruction, type Scope } from '../core/reconstruction';
  import { actionLabel } from '../core/articulation';
  import { profileFor } from '../core/instrument-profile';
  import { noteName } from '../core/instruments';
  import type { Project, Track } from '../core/project';
  import type { AudioEngine } from '../audio/engine';
  import { balanceLevel, compareLevels, levelTake, mixWindow } from '../audio/balance-analysis';
  import { startComparison, type Comparison } from '../audio/phrase-comparison';
  import { analyzeInstrument } from '../audio/instrument-analysis';
  import instrumentWorker from '../audio/instrument-worker.ts?worker&url';
  import { activeInterpretation } from '../core/intelligence';
  import workerUrl from '../core/reconstruction-worker.ts?worker&url';

  let {project,track,initial,device,digest,rate,locked,onApply,onClose}:{
    project:Project;track:Track;initial:{label:string;ids?:Scope};
    device:()=>Promise<AudioEngine>;digest:string;rate:number;locked:(t:Track)=>boolean;
    onApply:(p:Project)=>boolean;onClose:()=>void;
  }=$props();
  const base=untrack(()=>project);
  const local=untrack(()=>track);
  const allIds=new Map([[local.id,new Set(local.notes.map(n=>n.id))]]);
  const restricted=untrack(()=>new Set(base.tracks.filter(locked).map(t=>t.id)));
  let input=$state.raw<Project>(untrack(()=>({...base,patterns:undefined,audioTracks:undefined,tracks:base.tracks.map(t=>{
    const i=t.intelligence;
    return i?.profile&&!profileFor(t,digest,rate)?{...t,intelligence:{...i,profile:undefined}}:t;
  })})));
  const styles=['subtle','natural','expressive'] as const;
  const switches=[
    ['velocity','Velocity'],['articulation','Articulations'],['expression','Sustained expression'],
    ['timing','Timing'],['length','Note length'],['respect','Respect performance markings']
  ] as const;
  let mode=$state(untrack(()=>initial.label));
  const scope=$derived<Scope>(mode==='Arrangement'?undefined:mode==='Instrument'?allIds:initial.ids);
  const targets=$derived(input.tracks.filter(t=>(!scope||scope.has(t.id))&&!restricted.has(t.id)&&
    t.notes.length&&activeInterpretation(t)&&t.intelligence?.enhancement!==false));
  const measured=$derived(targets.filter(t=>profileFor(t)).length);
  // A/B uses the same bank measurement on both sides. Discard and Restore
  // never install a profile. Only apply the measurements for reviewed parts.
  const source=$derived.by(()=>{
    const fresh=new Map(targets.filter(t=>filtered.some(p=>p.id===t.id&&p.notes.length)&&t.intelligence?.profile)
      .map(t=>[t.id,t]));
    return {...base,tracks:base.tracks.map(t=>fresh.get(t.id)??t)};
  });
  const editable=$derived(restricted.size?new Map(base.tracks.filter(t=>!restricted.has(t.id)&&(!scope||scope.has(t.id)))
    .map(t=>[t.id,scope?.get(t.id)??new Set(t.notes.map(n=>n.id))])):scope);
  const written=$derived(writtenForReview(input,editable));
  let options=$state<RebuildOptions>({...naturalOptions});
  let dialog:HTMLDialogElement;
  let parts=$state.raw<PartProposal[]>();
  let error=$state(''),status=$state(''),focus=$state(local.id),page=$state(0);
  let audio=$state.raw<Comparison>(),showNew=$state(true);
  let player=$state.raw<ReturnType<typeof startComparison>>();
  let job=$state.raw<AbortController>();
  let worker:Worker|undefined;
  let generation=0, timer=0;
  const cache=new Map<string,PartProposal[]>();
  const stale=$derived(project!==base);
  const filtered=$derived.by(()=>{
    if(!parts)return [];
    return parts.flatMap(part=>{
      const ids=scope?.get(part.id);
      if(scope&&!ids)return [];
      if(restricted.has(part.id))return [{...part,notes:[],controllerVelocity:undefined,reasons:['Kept your reference locks']}];
      const notes=ids?part.notes.filter(row=>ids.has(row.id)):part.notes;
      return [{...part,notes}];
    });
  });
  const selected=$derived(filtered.find(a=>a.id===focus)??filtered.find(a=>a.notes.length)??filtered[0]);
  const view=$derived(written.tracks.find(t=>t.id===selected?.id));
  const visible=$derived.by(()=>{
    const ids=view&&scope?.get(view.id);
    const rows=new Map(selected?.notes.map(d=>[d.id,d]));
    return (view?.notes??[]).filter(n=>!ids||ids.has(n.id)).sort((a,b)=>a.start-b.start||a.key-b.key)
      .map(n=>({n,d:rows.get(n.id)}));
  });
  const chart=$derived(visible.slice(page*32,(page+1)*32));
  const changed=$derived(filtered.reduce((sum,p)=>sum+p.notes.length,0));
  const saved=$derived(base.tracks.some(t=>!restricted.has(t.id)&&(
    t.reconstruction?.notes.some(n=>!scope||scope.get(t.id)?.has(n.id))||
    t.notes.some(n=>editableRebuilt(n)&&(!scope||scope.get(t.id)?.has(n.id))))));
  const canApply=$derived(!stale&&!job&&!!parts&&changed>0);
  // Preview and commit use the same editable score. Rebuild from the
  // written values each time, never from the previous performance.
  const directIds=$derived(new Map(filtered.map(part=>[part.id,new Set(part.notes.map(d=>d.id))])));
  const staged=$derived(writtenForReview(source,directIds));
  const proposed=$derived(bakeReconstruction(approveReconstruction(staged,filtered,directIds),directIds,true));
  const before=$derived.by(()=>{
    const plain=withoutReconstruction(staged,directIds);
    return {...plain,tracks:plain.tracks.map(t=>{
      const ids=directIds.get(t.id);
      if(!ids?.size||!t.intelligence)return t;
      // Silence automatic decisions only on the proposed notes for A/B.
      return {...t,intelligence:{...t.intelligence,decisions:[...(t.intelligence.decisions??[]),
        ...Array.from(ids,id=>({id,choice:'written' as const}))]}};
    })};
  });
  const listening=$derived(!!player);
  const count=$derived(filtered.reduce((n,p)=>n+p.notes.filter(d=>d.velocity!==undefined).length,0));
  const gestures=$derived(filtered.reduce((n,p)=>n+p.notes.filter(d=>d.actions).length,0));
  const swells=$derived(filtered.reduce((n,p)=>n+p.notes.filter(d=>d.swell).length,0));
  const working=$derived(!parts&&!!status);
  function stop(){
    player?.close();player=undefined;
  }
  function cancel(){
    generation++;
    window.clearTimeout(timer);
    worker?.terminate();worker=undefined;
    job?.abort();job=undefined;
    stop();status='';
  }
  function discard(){cancel();onClose();}
  onMount(()=>{dialog.showModal();analyze();return cancel;});
  function analyze(wait=0){
    cancel();
    audio=undefined;error='';parts=undefined;page=0;showNew=true;
    const run=generation;
    status='Reading the score…';
    timer=window.setTimeout(()=>{
      if(run!==generation)return;
      const config=$state.snapshot(options), key=JSON.stringify([mode,config]);
      const done=(result:PartProposal[])=>{
        if(generation!==run)return;
        worker?.terminate();worker=undefined;
        if(!cache.has(key)&&cache.size>=3)cache.delete(cache.keys().next().value!);
        cache.set(key,result);
        parts=result;status='';
        const first=result.find(p=>p.notes.some(d=>!scope||scope.get(p.id)?.has(d.id)));
        if(first&&!result.some(p=>p.id===focus&&p.notes.some(d=>!scope||scope.get(p.id)?.has(d.id))))focus=first.id;
      };
      function fail(text:string){
        if(generation!==run)return;
        cancel();error=text;
      }
      const cached=cache.get(key);
      if(cached){done(cached);return;}
      try{
        status='Analyzing '+base.tracks.length+' parts and their phrases…';
        worker=new Worker(workerUrl,{type:'module'});
        worker.onmessage=({data})=>data.parts?done(data.parts):fail(data.error);
        worker.onerror=()=>fail('The analysis worker could not start. Reload the latest build and try again.');
        worker.postMessage({score:written,options:config,scope});
      }catch(e){fail(e instanceof Error?e.message:'Could not prepare this score.');}
    },wait);
  }
  function setScope(value:string){
    mode=value;page=0;focus=local.id;
    analyze();
  }
  function choose(side:boolean){showNew=side;player?.select(side);}
  async function measure(){
    if(job||!parts||stale)return;
    stop();audio=undefined;error='';
    const task=job=new AbortController(),signal=task.signal;
    status='Opening instruments…';
    try{
      const engine=await device();
      signal.throwIfAborted();
      const tracks=[...input.tracks],batch=targets;
      let unavailable=0;
      for(const [i,t] of batch.entries()){
        if(profileFor(t,engine.generalDigest,engine.voiceContext.sampleRate))continue;
        const profile=await analyzeInstrument(t,engine,instrumentWorker,signal,p=>{
          if(!signal.aborted)status='Preset '+(i+1)+' / '+batch.length+' · '+p.done+' / '+p.total;
        });
        signal.throwIfAborted();
        const next={...t,intelligence:{...t.intelligence!,profile}};
        if(profileFor(next,engine.generalDigest,engine.voiceContext.sampleRate))tracks[tracks.indexOf(t)]=next;
        else unavailable++;
      }
      input={...input,tracks};cache.clear();analyze();
      if(unavailable)error='Some presets could not be measured. Their proposals use score information only.';
    }catch(e){if(!signal.aborted)error=e instanceof Error?e.message:'Could not measure the presets.';}
    finally{if(task===job){job=undefined;status='';}}
  }
  async function hear(){
    if(player){stop();return;}
    if(!canApply)return;
    const task=job=new AbortController();
    const signal=task.signal;
    error='';status='Preparing audio…';
    try{
      const engine=await device();
      signal.throwIfAborted();
      await engine.activate();
      signal.throwIfAborted();
      engine.stopPreview();
      if(!audio){
        const focusPart=mode==='Arrangement'||filtered.length>1&&mode!=='Instrument'?undefined:view;
        const ids=focusPart&&scope?.get(focusPart.id);
        const {seconds,seek}=mixWindow(base,7,focusPart,ids);
        const excerpt=(p:Project)=>focusPart?{...p,audioTracks:undefined,tracks:p.tracks.map(t=>({...t,
          muted:t.id!==focusPart.id,solo:false}))}:p;
        status='Rendering original · 1 of 2';
        const first=await levelTake(engine,excerpt(before),signal,seconds,seek);
        status='Rendering proposal · 2 of 2';
        const last=await levelTake(engine,excerpt(proposed),signal,seconds,seek);
        signal.throwIfAborted();
        const length=Math.min(first.left.length,last.left.length);
        const takes=[first,last].map(t=>({...t,left:t.left.subarray(0,length),right:t.right.subarray(0,length)}));
        audio=compareLevels(takes,takes.map(t=>balanceLevel(t,false)));
      }
      if(project!==base)throw Error('The score changed. Open the review again.');
      player=startComparison(engine.voiceContext,audio,showNew,()=>player=undefined);
    }catch(e){if(!signal.aborted)error=e instanceof Error?e.message:String(e);}
    finally{if(task===job){job=undefined;status='';}}
  }
  function save(restore=false){
    if(stale||job||!restore&&!canApply)return;
    const result=restore?withoutReconstruction(writtenForReview(base,editable),editable):proposed;
    if(onApply(result))discard();
    else error='Could not apply the changes. Check the project and stop playback.';
  }
</script>

<dialog bind:this={dialog} aria-labelledby="review-title" oncancel={discard}>
  <header>
    <h2 id="review-title">Reevaluate performance</h2>
    <button aria-label="Close review" onclick={discard}>Close</button>
  </header>
  <div class="scroll">
    <div class="tools">
      <label>Scope
        <select value={mode} onchange={event=>setScope(event.currentTarget.value)}>
          {#if initial.ids}<option>{initial.label}</option>{/if}
          <option>Instrument</option><option>Arrangement</option>
        </select>
      </label>
      <div class="modes" role="group" aria-label="Performance style">
        {#each styles as style}
          <button aria-pressed={options.style===style} onclick={()=>{options.style=style;analyze();}}>{style[0].toUpperCase()+style.slice(1)}</button>
        {/each}
      </div>
    </div>
    <details>
      <summary>Performance settings</summary>
      <label class="strength">Strength <input type="range" min="0" max="100" step="1" bind:value={options.strength} oninput={()=>analyze(190)}/>{options.strength}%</label>
      <div class="switches">
        {#each switches as [key,label]}
          <label><input type="checkbox" bind:checked={options[key]} onchange={()=>analyze()}/> {label}</label>
        {/each}
      </div>
      <small>Protected notes, kept decisions, written articulations and active musician settings always take priority.</small>
      {#if !options.respect}<small>Written dynamics can now be reinterpreted. Existing controller data stays in place.</small>{/if}
      {#if targets.length}
        <div class="measurement">
          <button onclick={measure} disabled={!parts||!!job||stale||measured===targets.length}>Measure presets</button>
          <small>{measured} of {targets.length} measured. Use the installed instruments’ velocity response where reliable.</small>
        </div>
      {/if}
    </details>
    {#if parts}
      <small>Apply writes these changes directly to your notes. Use Adjust note to refine a gesture or Undo to reverse the edit.</small>
      {#if saved}<small>Review starts from the original notes. Restore original leaves protected and manually edited notes in place.</small>{/if}
      <div class="totals">
        <strong>{changed.toLocaleString()} {changed===1?'note':'notes'} would change</strong>
        <span>{count.toLocaleString()} velocity changes · {gestures.toLocaleString()} {gestures===1?'gesture':'gestures'} · {swells.toLocaleString()} swells</span>
      </div>
      {#if selected && view}
        <div class="part">
          {#if filtered.length>1}
            <select aria-label="Inspect instrument" value={view.id} onchange={event=>{focus=event.currentTarget.value;page=0;cancel();audio=undefined;}}>
              {#each filtered as part}
                <option value={part.id}>{base.tracks.find(t=>t.id===part.id)?.name} · {part.notes.length}</option>
              {/each}
            </select>
          {:else}<strong>{view.name}</strong>{/if}
          <span>{selected.role}</span>
        </div>
        <p>{selected.diagnosis}</p>
        {#if selected.controllerVelocity!==undefined}
          <div class="controlled">
            <label><input type="checkbox" checked={selected.controllerVelocity}
              onchange={event=>{
                options.controllerVelocity={...options.controllerVelocity,[view.id]:event.currentTarget.checked};
                analyze();
              }}/> Shape velocities under controllers</label>
            <small>Only note attacks are adjusted in controlled passages. Controller curves and written dynamics stay intact.</small>
          </div>
        {/if}
        {#if !selected.notes.length}
          <small role="status">{selected.reasons.join(' · ')||'No sounding notes in this scope.'}</small>
        {/if}
        {#if chart.length}
          <div class="legend"><span>Velocity</span><span class="original">Original</span><span class="new">Reevaluated</span></div>
          <div class="chart" role="img" aria-label="Before and after velocities in score order">
            {#each chart as {n,d}}
              <div class="pair" title={noteName(n.key)+' · '+n.velocity+' → '+(d?.velocity??n.velocity)+' · '+(d?.reason??'Unchanged')}>
                <i style:height={n.velocity/1.27+'%'}></i><i style:height={(d?.velocity??n.velocity)/1.27+'%'}></i>
              </div>
            {/each}
          </div>
          {#if visible.length>32}
            <div class="pages"><button disabled={!page} onclick={()=>page--}>Previous</button>
              <small>{page*32+1}–{page*32+chart.length} of {visible.length}</small>
              <button disabled={(page+1)*32>=visible.length} onclick={()=>page++}>Next</button></div>
          {/if}
          <details>
            <summary>Note changes</summary>
            <table><thead><tr><th>Note</th><th>Velocity</th><th>Performance</th></tr></thead>
              <tbody>{#each chart as {n,d}}
                <tr><td>{noteName(n.key)}</td><td>{n.velocity} → {d?.velocity??n.velocity}</td>
                  <td>{#if d?.actions}<strong>{actionLabel(d.actions)}</strong> · {/if}{d?.reason??'Unchanged'}{d?.delay?' · '+(d.delay>0?'+':'')+d.delay+' ticks':''}{d?.length?' · length '+d.length:''}{d?.swell?' · '+d.swell+' dB swell':''}</td></tr>
              {/each}</tbody>
            </table>
          </details>
        {/if}
        {#if selected.notes.length}
          <ul>{#each selected.reasons as reason}<li>{reason}</li>{/each}</ul>
        {/if}
        {#if visible.length!==view.notes.length}
          <small>{selected.notes.length} of {visible.length} notes in this selection would change. The analysis considers the surrounding part.</small>
        {/if}
        {#if mode==='Selected sections'}<small>Section copies share their source notes. Any linked placement will use the same performance.</small>{/if}
        {#if changed}
          <div class="listen">
            <button disabled={!!job||stale} onclick={hear}>{listening?'Stop preview':audio?'Replay':'Preview'}</button>
            <div class="modes" role="group" aria-label="Compare performance">
              <button aria-pressed={!showNew} onclick={()=>choose(false)}>Original</button>
              <button aria-pressed={showNew} onclick={()=>choose(true)}>Reevaluated</button>
            </div>
          </div>
          <small>{audio?.identical?'The two excerpts sound identical.':mode==='Arrangement'||filtered.length>1?'Level-matched mix excerpt.':'Level-matched excerpt of the displayed instrument.'} Switch sides while listening.</small>
        {/if}
      {/if}
    {/if}
    {#if !parts&&!working}<button onclick={()=>analyze()}>Analyze again</button>{/if}
    {#if error||stale}<p role="alert">{stale?'The project changed. Close this review and open it again.':error}</p>{/if}
  </div>
  <footer>
    {#if job||working}
      <span role="status">{status}</span><button onclick={cancel}>Cancel</button>
    {:else}
      {#if saved}<button disabled={stale} onclick={()=>save(true)}>Restore original</button>{/if}
      <button onclick={discard}>Discard</button>
      <button class="primary" disabled={!canApply} onclick={()=>save()}>Apply</button>
    {/if}
  </footer>
</dialog>
<style>
  dialog{width:min(640px,96vw);max-height:92dvh;background:var(--panel);color:var(--text);border:1px solid var(--control-line);padding:0;border-radius:10px;font-size:13px;overflow:hidden}
  dialog[open]{display:grid;grid-template-rows:auto minmax(0,1fr) auto}
  dialog::backdrop{background:#0007}
  header,footer,.tools,.part,.listen,.totals,.pages,.legend,.modes,label{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
  header,footer{padding:10px 14px}
  header,.tools,.part,.listen,.totals,.pages{justify-content:space-between}
  h2{font-size:16px;margin:0}
  header{border-bottom:1px solid var(--line)}
  footer{justify-content:flex-end;border-top:1px solid var(--line)}
  footer :first-child:not(:last-child){margin-right:auto}
  .scroll{padding:14px;overflow:auto;overscroll-behavior:contain;display:flex;flex-direction:column;gap:12px;min-height:0}
  .scroll>*{flex-shrink:0}
  .modes{gap:4px}
  button,select{min-height:36px;font-size:13px;white-space:normal;max-width:100%}
  button[aria-pressed=true]{background:var(--active-bg);border-color:var(--active-line)}
  .controlled label{font-weight:600}
  .strength input{flex:1}
  .measurement{display:flex;gap:8px;align-items:center;margin-block:8px}
  .measurement button{flex-shrink:0}
  .switches label{flex-wrap:nowrap}
  .switches{display:grid;grid-template-columns:repeat(auto-fit,minmax(186px,1fr))}
  label,summary{min-height:32px;cursor:pointer}
  summary{line-height:32px}
  details{border-block-start:1px solid var(--line);padding-top:4px}
  small,.totals span,.part span,.legend,li{font-size:12px;color:var(--secondary-text)}
  .totals{padding:8px 0}
  .part{font-size:14px}
  .part span{text-transform:capitalize}
  .part strong{overflow-wrap:anywhere}
  p,ul{margin:0}
  ul{padding-left:17px;line-height:1.55}
  [role=alert]{color:var(--error)}
  .legend span:first-child{margin-right:auto}
  .original::before,.new::before{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:5px;content:''}
  .original::before,i{background:#999b9b}
  .new::before,i+i{background:#41adcd}
  .chart{display:flex;gap:2px;justify-content:space-around;align-items:end;height:104px;border-bottom:1px solid var(--control-line);background:repeating-linear-gradient(0deg,transparent 0,transparent 25px,var(--line) 25px,var(--line) 26px)}
  .pair{display:flex;align-items:end;gap:1px;flex:1;max-width:36px;height:100%}
  i{flex:1;border-radius:2px 2px 0 0}
  table{width:100%;font-size:12px;text-align:left;border-spacing:0}
  th,td{padding:6px;border-bottom:1px solid var(--line)}
  td:nth-child(2){white-space:nowrap}
  @media(max-width:500px){.scroll{padding:10px;gap:9px}.modes{width:100%}.modes button{flex:1;padding-inline:5px}header,footer{padding:7px 10px}label,select,.listen>button{width:100%}footer button{padding-inline:6px}label.strength input{min-width:40px}}
  @media(max-height:430px){header,footer{padding-block:5px}.chart{height:74px}}
</style>
