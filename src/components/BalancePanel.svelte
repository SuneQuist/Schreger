<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { type Track, type Project, audibleTracks } from '../core/project';
  import type { CatalogBank } from '../core/catalog';
  import { inferRole, type PerformanceRole } from '../core/reconstruct-score';
  import { TempoMap } from '../core/tempo';
  import { balanceRoles, customFader, holdReason, managedFader, restoreBalance } from '../core/balance-mix';
  import { candidatePresets, chosenPreset, presetGuard } from '../core/recommend-presets';
  import { analyzeBalance } from '../audio/balance-analysis';
  import { recommendOptions } from '../audio/recommend-analysis';
  import { startComparison } from '../audio/phrase-comparison';
  import { colour } from '../audio/reference';
  import type { AudioEngine } from '../audio/engine';
  import instrument from '../audio/instrument-worker.ts?worker&url';
  import zones from '../audio/string-zone-worker.ts?worker&url';
  import check from '../audio/string-check-worker.ts?worker&url';

  type Mode='mix'|'presets';
  let {project,track,banks,selection=[],device,onApply,onClose,tab='mix',position=0,voiceActive=false}:{
    project:Project;track:Track;banks:readonly CatalogBank[];selection?:readonly string[];
    device:()=>Promise<AudioEngine>;onApply:(p:Project)=>void;onClose:()=>void;tab?:Mode;position?:number;voiceActive?:boolean;
  }=$props();
  let dialog:HTMLDialogElement;
  let mode=$state<Mode>(untrack(()=>tab));
  let job=$state.raw<AbortController>();
  let mix=$state.raw<Awaited<ReturnType<typeof analyzeBalance>>>();
  let choices=$state.raw<Awaited<ReturnType<typeof recommendOptions>>>();
  let player=$state.raw<ReturnType<typeof startComparison>>();
  let feedback=$state(''),error=$state(''),side=$state(0),fromMarker=$state(false);
  let hold=$state.raw(new Set<string>()),custom=$state.raw(new Set<string>());
  let roles=$state.raw(new Map<string,PerformanceRole>());
  let source=$state.raw<Project>();
  let listening=false;
  const pair=$derived(mix?.pair??choices?.pair);
  const title=$derived(mode==='mix'?'Balance arrangement':'Compare SoundFonts');
  const current=$derived(mode==='presets'?choices?.picks[side]:undefined);
  const stale=$derived(!!source&&source!==project);
  const seek=$derived(fromMarker?new TempoMap(project).secondsAt(position):undefined);
  function referenceLock(t:Track){
    try{
      const data=JSON.parse(sessionStorage.getItem('schreger.reference.locks.1.'+t.id+'.'+colour(t).id)??'[]');
      return !Array.isArray(data)||data.length>0;
    }catch{return true;}
  }
  const parts=$derived(audibleTracks(project).map(t=>({
    t,role:managedFader(t)?.role??inferRole(t),custom:customFader(t),locked:referenceLock(t),
    fixed:holdReason(t,{includeCustom:new Set([t.id])})
  })));
  const guard=$derived(referenceLock(track)?'Reference locks are active':presetGuard(track));
  const options=$derived(mode==='presets'?candidatePresets(track,banks):[]);
  const restorable=$derived(parts.some(({t,locked})=>!locked&&managedFader(t)));
  const amount=$derived(mix?.rows.filter(r=>r.to!==r.from).length??0);
  const ready=$derived(!job&&!stale&&(mode==='mix'?!!amount:!!current&&side>0&&current.complete&&!guard));
  function stop(){
    listening=false;
    player?.close();player=undefined;
  }
  function clear(){
    job?.abort();job=undefined;
    stop();
    mix=undefined;choices=undefined;side=0;feedback='';error='';source=undefined;
  }
  function close(){clear();onClose();}
  onMount(()=>{dialog.showModal();return clear;});
  function change(m:Mode){if(m!==mode){clear();mode=m;}}
  function select(index:number){side=index;player?.select(index);}
  function allow(t:Track,value:boolean){
    clear();
    const h=new Set(hold),c=new Set(custom);
    if(value){h.delete(t.id);c.add(t.id);}else{h.add(t.id);c.delete(t.id);}
    hold=h;custom=c;
  }
  async function measure(){
    clear();
    const task=job=new AbortController();
    const report=(s:string)=>{if(!task.signal.aborted)feedback=s;};
    try{
      report('Preparing audio…');
      const engine=await device();
      task.signal.throwIfAborted();
      engine.stopPreview();
      await engine.activate();
      task.signal.throwIfAborted();
      source=project;
      if(mode==='mix'){
        const locked=new Set(hold);
        for(const x of parts)if(referenceLock(x.t))locked.add(x.t.id);
        const result=await analyzeBalance(project,engine,task.signal,report,{roles,hold:locked,includeCustom:custom,seek});
        task.signal.throwIfAborted();
        mix=result;
      }else{
        const result=await recommendOptions(project,track,selection,banks,engine,{instrument,zones,check},task.signal,report);
        task.signal.throwIfAborted();
        choices=result;
      }
      feedback='';
    }catch(e){if(!task.signal.aborted){error=e instanceof Error?e.message:'Could not prepare audio.';feedback='';}}
    finally{if(job===task)job=undefined;}
  }
  async function listen(){
    if(player||listening){stop();return;}
    const clips=pair;
    if(!clips||stale)return;
    listening=true;error='';
    try{
      const engine=await device();
      await engine.activate();
      if(listening&&clips===pair&&!stale)
        player=startComparison(engine.voiceContext,clips,side,()=>{listening=false;player=undefined;});
    }catch(e){listening=false;error=e instanceof Error?e.message:'Audio unavailable.';}
  }
  function commit(value:Project){
    if(value===project||job||stale)return;
    clear();onApply(value);onClose();
  }
  function apply(){
    if(!ready)return;
    if(mix){
      if(mix.rows.some(r=>r.from!==r.to&&parts.some(x=>x.t.id===r.id&&referenceLock(x.t)))){
        clear();error='A reference lock changed. Measure again.';return;
      }
      commit(mix.project);
    }else if(current&&!referenceLock(track)){
      const next=chosenPreset(track,current.option,current.profile);
      commit({...project,tracks:project.tracks.map(t=>t.id===track.id?next:t)});
    }
  }
  function restore(){
    const ids=new Set(parts.filter(x=>!referenceLock(x.t)&&!hold.has(x.t.id)).map(x=>x.t.id));
    const reset=restoreBalance(project);
    commit({...project,tracks:reset.tracks.map((t,i)=>ids.has(t.id)?t:project.tracks[i])});
  }
</script>

<dialog bind:this={dialog} aria-labelledby="balance-title" oncancel={e=>{e.preventDefault();close();}}>
  <header>
    <h2 id="balance-title">{title}</h2>
    <button onclick={close}>Close</button>
  </header>
  <div class="scroll">
    <div class="bar tabs">
      <button aria-pressed={mode==='mix'} onclick={()=>change('mix')}>Mix</button>
      <button aria-pressed={mode==='presets'} onclick={()=>change('presets')}>SoundFonts</button>
    </div>
    {#if mode==='mix'}
      <p>Measure a six-second passage and compare gentle fader changes. Your notes, pan, space, effects and master settings stay intact.</p>
      <div class="bar">
        <label>Passage
          <select disabled={!!job} value={fromMarker?'marker':'auto'} onchange={e=>{clear();fromMarker=e.currentTarget.value==='marker';}}>
            <option value="auto">Most active</option><option value="marker">From playhead</option>
          </select>
        </label>
        {#if restorable}<button disabled={!!job||stale} onclick={restore}>Restore faders</button>{/if}
      </div>
      {#if voiceActive}<small>The temporary voice take is excluded. Saved audio clips remain in the full mix.</small>{/if}
      <details>
        <summary>Track roles and locks</summary>
        <small>Checked faders can move. Custom levels start locked. Adjusting these choices clears the previous preview.</small>
        {#each parts as x (x.t.id)}
          <div class="opt">
            <label>
              <input type="checkbox" checked={!x.locked&&!x.fixed&&!hold.has(x.t.id)&&(!x.custom||custom.has(x.t.id))}
                disabled={!!job||x.locked||!!x.fixed} onchange={e=>allow(x.t,e.currentTarget.checked)}/>
              <span>{x.t.name}</span>
            </label>
            {#if x.locked||x.fixed}
              <small>{x.locked?'Reference locks':x.fixed}</small>
            {:else}
              <select aria-label={'Role for '+x.t.name} value={roles.get(x.t.id)??x.role} disabled={!!job}
                onchange={e=>{clear();roles=new Map(roles).set(x.t.id,e.currentTarget.value as PerformanceRole);}}>
                {#each balanceRoles as role}<option value={role}>{role[0].toUpperCase()+role.slice(1)}</option>{/each}
              </select>
            {/if}
          </div>
        {/each}
      </details>
      {#if mix}
        <p><strong>{amount?amount+' fader changes':'Current levels retained'}</strong> · {mix.seek.toFixed(1)}–{(mix.seek+mix.seconds).toFixed(1)} s</p>
        <div class="meters">
          {#each [mix.before,mix.after] as level,i}
            <div><small>{i?'Proposed':'Current'} mix</small>
              <strong>{level.lufs.toFixed(1)} LUFS</strong>
              <span>{level.peak.toFixed(1)} dBTP</span>
            </div>
          {/each}
        </div>
        {#each mix.rows as row (row.id)}
          <div class="result">
            <div><strong>{row.name}</strong> · {row.role}
              <small>{row.level?row.level.lufs.toFixed(1)+' LUFS · ':''}{row.reason}</small>
            </div>
            <span>{row.from.toFixed(1)}{row.to!==row.from?' → '+row.to.toFixed(1):''}</span>
          </div>
        {/each}
        <small>Fader values are percentages. Peak estimates cover this passage only. Review the rest of the song before export.</small>
      {/if}
    {:else}
      <p>Compare <strong>{track.name}</strong> using {selection.length?'the selected notes and nearby playing':'a passage from the part'}. Measure up to four compatible presets from installed banks.</p>
      {#if guard}<p class="note">{guard}. The current preset is protected.</p>
      {:else if options.length<2}<p class="note">No suitable alternative found. Add another bank in SoundFont libraries.</p>
      {:else if !choices}
        {#each options as option,i}
          <div class="result"><span>{option.instrument.name}<small>{option.bankName}</small></span><span>{i===0?'Current':''}</span></div>
        {/each}
      {:else}
        <p>{choices.recommended===0?'Keep the current preset':'Suggested for '+choices.role} · <strong>{choices.picks[choices.recommended].option.instrument.name}</strong></p>
        <small>Higher fit reflects the part’s register, attack, dynamics, sustain and available sample layers. Every comparison uses the same passage at matched loudness.</small>
        {#each choices.picks as pick,i}
          <button class="pick" aria-pressed={side===i} onclick={()=>select(i)}>
            <span>{i===0?'Current · ':''}{pick.option.instrument.name} {choices.recommended===i?'✓':''}
              <small>{pick.option.bankName}</small>
              <small>{pick.zones}/{choices.zoneCount} tested zones · {pick.fit.attack.toFixed(0)} ms attack · {pick.fit.dynamics.toFixed(1)} dB velocity span</small>
            </span>
            <span>{pick.fit.score}<small>fit</small></span>
          </button>
        {/each}
        {#if current&&!current.complete}<small>Partial zone coverage. Audition only.</small>{/if}
        {#each choices.omitted as text}<small>{text}</small>{/each}
        <small>Fit is a guide. Listen before choosing. Use Undo to revert an approved preset change.</small>
      {/if}
    {/if}
    {#if feedback}<p role="status">{feedback}</p>{/if}
    {#if error}<p role="alert">{error}</p>{/if}
    {#if stale}<p role="alert">The project changed. Measure again before applying.</p>{/if}
  </div>
  <footer>
    {#if job}
      <button onclick={clear}>Cancel analysis</button>
    {:else if pair&&!stale}
      <div class="bar">
        {#if mix}
          <button aria-pressed={side===0} onclick={()=>select(0)}>Current</button>
          <button aria-pressed={side===1} onclick={()=>select(1)}>Balanced</button>
        {/if}
        <button onclick={listen}>{player?'Stop':'Listen'}</button>
        <small>Level matched</small>
      </div>
      <div class="bar">
        <button onclick={clear}>Discard</button>
        <button class="primary" disabled={!ready} onclick={apply}>{mix?'Apply balance':'Use this preset'}</button>
      </div>
    {:else}
      <button class="primary" onclick={measure} disabled={mode==='presets'&&(!!guard||options.length<2)}>
        {mode==='mix'?'Measure balance':'Measure presets'}
      </button>
    {/if}
  </footer>
</dialog>

<style>
  dialog{width:min(660px,96vw);max-height:92dvh;border:1px solid var(--control-line);background:var(--panel);color:var(--text);padding:0;border-radius:10px;font-size:13px;overflow:hidden}
  dialog[open]{display:flex;flex-direction:column}
  dialog::backdrop{background:#0007}
  header,footer,.bar,label,.result,.opt,.pick{display:flex;align-items:center;gap:8px}
  header,footer,.result,.opt,.pick{justify-content:space-between}
  header,footer{padding:10px 16px;flex-shrink:0}
  header{border-bottom:1px solid var(--line)}
  footer{border-top:1px solid var(--line);flex-wrap:wrap}
  .scroll{padding:14px 16px;overflow:auto;overscroll-behavior:contain}
  h2{margin:0;font-size:16px}
  p,summary,small{line-height:1.45}
  p{margin:10px 0}
  summary{cursor:pointer}
  details{margin:10px 0}
  .result,.opt{border-bottom:1px solid var(--line);padding:8px 0}
  .result>span{white-space:nowrap;font-variant-numeric:tabular-nums}
  .bar{flex-wrap:wrap}
  .tabs{gap:4px}
  span,label,strong,.result>div{min-width:0;overflow-wrap:anywhere}
  small{display:block;color:var(--secondary-text);font-size:12px}
  details>small,.scroll>small{margin:7px 0}
  select,button{font-size:13px;min-height:34px;font-weight:500;max-width:100%}
  button[aria-pressed=true]{background:var(--active-bg);border-color:var(--active-line)}
  .pick{width:100%;margin:7px 0;text-align:left;padding:9px;white-space:normal}
  .pick>span:last-child{flex-shrink:0;text-align:right;font-size:16px}
  .meters{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;font-variant-numeric:tabular-nums}
  .meters>div{border:1px solid var(--line);padding:10px;border-radius:6px;display:grid;gap:4px}
  .meters strong{font-size:16px}
  [role=alert]{color:var(--error)}
  .note{border-inline-start:2px solid var(--marker);padding-inline-start:9px}
  @media(max-width:520px),(max-height:430px){header,footer,.scroll{padding:8px 10px}.bar{gap:5px}button{padding-inline:7px}footer{gap:5px}}
</style>
