<script lang="ts">
  import TrackProfile from './TrackProfile.svelte';
  import { ARTICULATIONS, actionLabel } from '../core/articulation';
  import { applyAutoPerformance, type AutoDecision, type AutoPerformance } from '../core/auto-performance';
  import type { Note, Track } from '../core/project';
  import { noteName } from '../core/instruments';
  import { modelTuning } from '../core/modelling';

  let { track, decisions, selection, disabled, ready, onInitialize, onChange, onHear }:{
    track:Track;
    decisions?:Map<string,AutoDecision>;
    selection:readonly string[];
    disabled:boolean;
    onChange:(track:Track)=>void;
    onHear:(note:Note)=>void;
    ready:boolean;
    onInitialize:()=>Promise<void>;
  }=$props();
  let dialog:HTMLDialogElement;
  let visible=$state(false);
  let focused=$state('');
  const config=$derived<AutoPerformance>(track.autoPerformance ?? {enabled:false,style:'finger',variation:20,rhythm:true});
  const muted=$derived(track.articulation?.enabled===false || track.articulation?.blend===0);
  const ordered=$derived(visible ? track.notes.filter(n=>n.velocity>0).sort((a,b)=>a.start-b.start||a.key-b.key||a.id.localeCompare(b.id)) : []);
  const index=$derived(Math.max(0,ordered.findIndex(n=>n.id===focused)));
  const note=$derived(ordered[index]);
  const decision=$derived(note && decisions?.get(note.id));
  const lane=$derived(decision?.fingering?.string ?? note?.fingering?.string);
  const open=$derived(lane===undefined?undefined:modelTuning(track)[lane]);
  const offset=$derived(Math.max(0,Math.min(index-4,ordered.length-10)));
  const nearby=$derived(ordered.slice(offset,offset+10));
  const amount=$derived(decisions?.size ?? 0);
  const variable=$derived(visible && decisions ? Array.from(decisions.values()).filter(d=>{
    const touch=d.actions?.expression;
    return touch && (touch.pressure!==undefined || touch.release==='gradual');
  }).length : 0);
  const title=(n:Note,d?:AutoDecision)=>{
    const a=d??n;
    return a.actions ? actionLabel(a.actions) : ARTICULATIONS.find(t=>t.id===a.articulation)?.label??'Normal';
  };
  function show(){
    focused=selection[0]??'';
    visible=true;
    dialog.showModal();
  }
  function update(patch:Partial<AutoPerformance>){
    if (!disabled) onChange({...track,autoPerformance:{...config,...patch}});
  }
  async function hear(){
    const id=note?.id;
    if(!id || disabled) return;
    if(!ready) await onInitialize();
    if(dialog?.open && note?.id===id && ready) onHear(note);
  }
  function keep(all:boolean){
    if(disabled || !decisions || !amount || (!all && !decision)) return;
    const edited=applyAutoPerformance(track,decisions,all?undefined:new Set([note.id]));
    if(all) onChange({...edited,autoPerformance:{...config,enabled:false}});
    else onChange(edited);
  }
</script>

<button class="auto-trigger" class:engaged={config.enabled} {disabled} onclick={show}
  aria-label="Auto Performance" aria-haspopup="dialog" title="Interpret bass gestures from the surrounding notes">
  <svg width="16" height="14" viewBox="0 0 16 14" fill="none" stroke="currentColor" stroke-linecap="round" aria-hidden="true">
    <path d="M1 3h14M1 7h14M1 11h14" opacity=".65"/>
    <path d="M2 11h3M7 3h2M11 7h3" stroke-width="2.7"/>
  </svg>
  Auto bass{config.enabled?' · On':''}
</button>
<dialog bind:this={dialog} class="bass-auto" aria-labelledby="auto-bass-title" onclose={()=>visible=false}
  onkeydowncapture={e=>{if(e.key==='Escape')e.stopPropagation();}}>
  {#if visible}
  <header>
    <div><small>Bass guitar · {track.name}</small><h2 id="auto-bass-title">Auto Performance</h2></div>
    <button class="dismiss" aria-label="Close Auto Performance" onclick={()=>dialog.close()}>×</button>
  </header>
  <div class="body">
    <label class="enable"><span>Interpret bass notes</span>
      <input type="checkbox" checked={config.enabled} {disabled} onchange={e=>update({enabled:e.currentTarget.checked})}/>
    </label>
    <p>Schreger reads accents, gaps and neighboring pitches. Your notes, timing and manual gestures stay in place.</p>
    {#if muted}
      <p class="hint">To hear automatic gestures, enable String simulation with a positive blend in Soundboard.</p>
    {/if}
    <div class="styles" role="group" aria-label="Playing style">
      {#each ['finger','funk'] as style}
        <button aria-pressed={config.style===style} {disabled}
          onclick={()=>update({style:style==='funk'?'funk':'finger'})}>
          <strong>{style==='funk'?'Funk':'Fingerstyle'}</strong>
          <span>{style==='funk'?'Accents, slaps and pops':'Plucks and connected runs'}</span>
        </button>
      {/each}
    </div>
    {#if config.style==='funk'}
      <label class="enable"><span>Infer accents from rhythm</span>
        <input type="checkbox" checked={!!config.rhythm} {disabled} onchange={e=>update({rhythm:e.currentTarget.checked})}/>
      </label>
      <small>Use short pickups and longer replies to suggest gestures for notes entered at velocity 100. A note with an edited velocity can still guide its neighbors. Its own dynamics stay as written.</small>
    {/if}
    <label class="range">Variation
      <input type="range" min="0" max="100" step="1" value={config.variation}
        {disabled} onchange={e=>update({variation:e.currentTarget.valueAsNumber})}/>
      <output>{config.variation}%</output>
    </label>
    <TrackProfile {track} {config} {disabled} onUse={onChange}/>
    {#if config.enabled && !muted}
      <small>Variation affects repeated finger contact and gradual releases. {variable ? variable+' eligible '+(variable===1?'note.':'notes.') : 'None in this part.'}</small>
      <section aria-label="Phrase suggestions">
        {#if note}
          <div class="row"><small>{amount} automatic · {ordered.length-amount} written or held</small>
            <small>{index+1} / {ordered.length}</small></div>
          <div class="notes">
            {#each nearby as n (n.id)}
              <button class="note" title={noteName(n.key)+' · '+title(n,decisions?.get(n.id))}
                aria-label={'Inspect '+noteName(n.key)+' at tick '+n.start} aria-pressed={n.id===note.id}
                onclick={()=>focused=n.id}>
                <span class="meter" style:height={(15+.85*n.velocity/127*100)+'%'}></span>
                <span>{noteName(n.key)}</span>
              </button>
            {/each}
          </div>
          <div class="row">
            <div class="identity"><strong>{noteName(note.key)} · {title(note,decision)}</strong>
              <small>Velocity {note.velocity}{lane!==undefined && open!==undefined?' · String '+(lane+1)+' · Fret '+(note.key-open):''}</small>
            </div>
            <button {disabled} onclick={hear}>{ready?'Hear note':'Enable audio and hear note'}</button>
          </div>
          {#if decision}
            <p class="why"><b>{decision.confidence>=.8?'High':decision.confidence>=.55?'Medium':'Low'} confidence</b> · {decision.reason}{decision.inferred?' Emphasis inferred from rhythm.':''}</p>
          {:else}
            <p class="why">{note.protected?'This note is protected.':note.autoKept && !note.autoHold?'Kept suggestion. The gesture stays fixed as you edit the phrase.':note.actions || note.articulation || note.autoHold?'The written gesture takes priority.':'No automatic gesture fits this note.'}</p>
          {/if}
          <div class="actions">
            <button disabled={disabled||!decision} onclick={()=>keep(false)}>Keep this gesture</button>
            <button disabled={disabled||!amount} onclick={()=>keep(true)}>Apply all and turn off</button>
          </div>
          <small>Keeping a gesture writes it to the score. Use Undo to restore it, or select Automatic in Articulation to interpret it again.</small>
        {:else}
          <p>Enter a bass note in the editor. Add a second note to hear how the pair changes the interpretation.</p>
        {/if}
      </section>
    {/if}
  </div>
  <footer><small>{config.enabled?'Replays use the same seed.':'Playing as written.'}</small><button class="primary" onclick={()=>dialog.close()}>Done</button></footer>
  {/if}
</dialog>

<style>
  .auto-trigger { display:inline-flex; align-items:center; gap:5px; }
  dialog.bass-auto { color:var(--text); background:var(--panel); width:min(445px,calc(100vw - 24px)); max-width:100%;
    max-height:calc(100dvh - 28px); padding:0; border:1px solid var(--control-line); border-radius:14px; box-shadow:0 20px 70px #0005;
    text-align:left; font-size:13px; white-space:normal; line-height:1.4; overflow:auto }
  dialog::backdrop { background:#09081099 }
  .bass-auto header,.bass-auto footer,.bass-auto .row,.bass-auto .enable {display:flex;align-items:center;justify-content:space-between;gap:8px}
  .bass-auto header,.bass-auto footer{padding:14px 18px}
  .bass-auto header { border-bottom:1px solid var(--line) }
  .bass-auto header>div,.identity {display:grid;min-width:0;gap:2px;overflow-wrap:anywhere}
  .bass-auto h2 { font-size:19px; font-weight:600 }
  .bass-auto small,.bass-auto p,.bass-auto button span {color:var(--muted);font-size:12px;line-height:1.45;font-weight:400}
  .bass-auto header small,.why b{color:var(--accent)}
  .bass-auto .dismiss {padding:2px 9px;font-size:20px;background:none;border-color:transparent}
  .body {padding:16px 18px 0;display:grid;gap:11px;grid-template-columns:minmax(0,1fr)}
  .bass-auto p{margin:0}
  .bass-auto .enable {font-size:14px;color:var(--text);font-weight:500;cursor:pointer}
  .bass-auto input[type=checkbox]{width:18px;height:18px;accent-color:var(--accent)}
  .styles{display:grid;grid-template-columns:1fr 1fr;gap:8px}
  .bass-auto .styles button {padding:10px;text-align:left;display:grid;gap:4px;white-space:normal;align-content:start;border-radius:8px}
  .bass-auto button[aria-pressed=true]{border-color:var(--accent);background:var(--active-bg);color:var(--text)}
  .bass-auto .range{display:grid;grid-template-columns:auto minmax(0,1fr) 42px;gap:10px;align-items:center;color:var(--text)}
  .bass-auto input[type=range]{width:100%;min-width:0;accent-color:var(--accent)}
  .bass-auto output{font-variant-numeric:tabular-nums;text-align:right}
  .bass-auto section{border-top:1px solid var(--line);padding:13px 0 5px;display:grid;gap:10px;grid-template-columns:minmax(0,1fr)}
  .notes{display:grid;grid-template-columns:repeat(10,1fr);gap:3px}
  .bass-auto .note{padding:0 0 3px;position:relative;min-width:0;height:52px;display:flex;justify-content:center;align-items:flex-end;overflow:hidden}
  .bass-auto .note span{font-size:11px;position:relative;color:var(--text);font-weight:500}
  .bass-auto .note .meter{position:absolute;inset:auto 0 0;background:var(--accent);opacity:.2}
  .bass-auto .note[aria-pressed=true] .meter{opacity:.55}
  .actions{display:flex;flex-wrap:wrap;gap:6px}
  .actions button {flex-grow:1}
  .bass-auto .hint{color:var(--marker-text)}
  .bass-auto footer{padding-top:12px}
  @media(max-width:390px){.bass-auto .body{padding:12px 12px 0}.notes{grid-template-columns:repeat(5,1fr)}.bass-auto .note{height:36px}.styles{grid-template-columns:1fr 1fr}.bass-auto .styles button{padding:7px}.bass-auto .row{flex-wrap:wrap}}
</style>
