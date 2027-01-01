<script lang="ts">
  import type { Project, Track, Note } from '../core/project';
  import { noteName } from '../core/instruments';
  import { activeInterpretation, automaticVoice, interpretation, withInterpretation, type Interpretation } from '../core/intelligence';
  import { interpretPhrase, phraseAvailable, setDecisions } from '../core/phrase-performance';
  import { profileFor } from '../core/instrument-profile';
  let { track,project,selection,digest,rate,disabled,status,onChange,onAll,onRetry,onHear,ready,onInitialize }:{
    track:Track;project:Project;selection:readonly string[];digest?:string;rate?:number;
    disabled:boolean;status:string;onChange:(t:Track)=>void;onAll:(m:Interpretation)=>void;
    onRetry:()=>void;onHear:(n:Note)=>void;ready:boolean;onInitialize:()=>Promise<void>;
  }=$props();
  const options = [['original','Original','Keep your written part and existing sound settings.'],
    ['natural','Natural','Shape individual notes around the pulse, direction and spacing of your phrase.'],
    ['expressive','Expressive','Bring out contrasts, accents and connected gestures where the part allows.']] as const;
  let dialog:HTMLDialogElement;
  let visible=$state(false), focus=$state('');
  const mode=$derived(interpretation(track));
  const choice=$derived(options.find(o=>o[0]===mode)!);
  const enabled=$derived(activeInterpretation(track));
  const profile=$derived(profileFor(track,digest,rate));
  const notes=$derived(visible?track.notes.filter(n=>n.velocity>0).sort((a,b)=>a.start-b.start||a.key-b.key):[]);
  const at=$derived(Math.max(0,notes.findIndex(n=>n.id===focus)));
  const note=$derived(notes[at]);
  const offset=$derived(Math.max(0,Math.min(at-4,notes.length-9)));
  const suggestions=$derived(visible && enabled ? interpretPhrase(project,track,digest,rate):[]);
  const decision=$derived(note && suggestions.find(d=>d.id===note.id));
  const saved=$derived(note && track.intelligence?.decisions?.find(d=>d.id===note.id));
  const group=$derived(note && selection.length>1 && selection.includes(note.id)?selection:note?[note.id]:[]);
  function show(){
    focus=selection[0]??'';
    visible=true;
    dialog.showModal();
  }
  function toggle(key:'enhancement'|'performance'|'autoStrings') {
    const i=track.intelligence;
    if(i)onChange({...track,intelligence:{...i,[key]:key==='autoStrings'?!i[key]:i[key]===false}});
  }
  function decide(which:'written'|'keep'|'auto'){
    onChange(setDecisions(project,track,new Set(group),which,digest,rate));
  }
  async function hear(){
    if(!ready)await onInitialize();
    if(visible && note)onHear(note);
  }
</script>

<button type="button" class="interpretation" disabled={disabled} aria-label={'Interpretation · '+choice[1]}
  aria-haspopup="dialog" title="Choose how Schreger performs this part" onclick={show}>
  <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.5">
    <path d="M2 7v2m3-5v8M8 2v12m3-9v6m3-4v2"/>
  </svg>{choice[1]}
</button>
<dialog class="interpret" bind:this={dialog} aria-labelledby="interpret-title" onclose={()=>visible=false}>
  <header><h2 id="interpret-title">Interpretation</h2><button aria-label="Close interpretation" onclick={()=>dialog.close()}>×</button></header>
  {#if visible}
  <section>
    <strong>{track.name}</strong>
    <div class="modes" role="group" aria-label="Playing style">
      {#each options as o}
        <button aria-pressed={mode===o[0]} {disabled} onclick={()=>onChange(withInterpretation(track,o[0]))}>{o[1]}</button>
      {/each}
    </div>
    {#if track.autoPerformance?.enabled || track.stringTiming}
      <p>{track.stringTiming?'Saved string timing':'Bass Auto Performance'} takes priority on this track. Your interpretation is paused.</p>
    {:else if enabled && !phraseAvailable(project,track)}
      <p>Your current sound or performance settings take priority. Phrase shaping is paused for this part.</p>
    {:else}
      <p>{choice[2]}</p>
    {/if}
    {#if enabled}
      <div class="switches">
        <label><input type="checkbox" {disabled} checked={track.intelligence?.performance!==false} onchange={()=>toggle('performance')}/> Follow the phrase</label>
        <label><input type="checkbox" {disabled} checked={track.intelligence?.enhancement!==false} onchange={()=>toggle('enhancement')}/> Adapt to the preset</label>
      </div>
      {#if track.intelligence?.enhancement!==false}
        <p role="status">{profile?.summary || status || (ready?'Waiting for a quiet moment to check the preset.':'Checking the preset locally. You can play right away.')}</p>
        {#if !ready && !profile}<button onclick={onInitialize} {disabled}>Enable audio</button>
        {:else if !profile && status.startsWith('Unavailable')}<button onclick={onRetry} {disabled}>Try again</button>{/if}
        {#if profile && !track.articulation && (profile.family==='electric'||profile.family==='bass')}
          <label><input type="checkbox" {disabled} checked={!!track.intelligence?.autoStrings} onchange={()=>toggle('autoStrings')}/> Subtle string support</label>
          <small>{!phraseAvailable(project,track)||automaticVoice(track,digest,rate)===track?'Inactive for this part.':'The preset leads each plain attack.'}</small>
        {/if}
      {/if}
      {#if track.intelligence?.reference}
        <div class="row"><small>Recording guidance · {track.intelligence.reference.examples} examples</small>
          <button {disabled} onclick={()=>onChange({...track,intelligence:{...track.intelligence!,reference:undefined}})}>Remove guidance</button></div>
      {/if}
      {#if note}
        <hr/>
        <div class="row"><strong>Note {at+1} of {notes.length}</strong><button {disabled} onclick={hear}>Hear note</button></div>
        <div class="pitches" role="group" aria-label="Review notes">
          <button disabled={!at} aria-label="Previous note" onclick={()=>focus=notes[at-1].id}>‹</button>
          {#each notes.slice(offset,offset+9) as n,i}
            <button aria-label={noteName(n.key)+' · '+(offset+i+1)} aria-pressed={n===note} onclick={()=>focus=n.id}>{noteName(n.key)}</button>
          {/each}
          <button disabled={at===notes.length-1} aria-label="Next note" onclick={()=>focus=notes[at+1].id}>›</button>
        </div>
        <p>{saved?.choice==='written'?'As written.':decision?(saved?.choice==='keep'?'Kept · ':'')+decision.reason:'No change suggested for this note.'}</p>
        <small>{group.length>1?'Applies to '+group.length+' selected notes.':'Applies to this note.'} Keep locks the suggestion. Follow phrase lets it adapt again.</small>
        <div class="modes">
          <button disabled={disabled||(!decision&&group.length===1)} onclick={()=>decide('keep')}>Keep</button>
          <button {disabled} onclick={()=>decide('written')}>As written</button>
          <button {disabled} onclick={()=>decide('auto')}>Follow phrase</button>
        </div>
      {:else}
        <small>Add a note to review its performance here.</small>
      {/if}
    {/if}
    <hr/>
    <small>Your written notes stay intact. Use Toned in playback to hear these changes, or Bare to hear the written notes on the main preset.</small>
  </section>
  <footer>
    {#if project.tracks.length>1}<button {disabled} onclick={()=>onAll(mode)}>Use {choice[1]} on all tracks</button>{/if}
    <button class="primary" onclick={()=>dialog.close()}>Done</button>
  </footer>
  {/if}
</dialog>
<style>
  .interpretation,.row,header,footer,.modes,.pitches,.switches,label{display:flex;align-items:center;gap:7px}
  .interpretation{display:inline-flex;justify-content:center}
  dialog.interpret{width:min(480px,calc(100vw - 22px));max-width:100%;max-height:min(90dvh,740px);padding:0;
    border:1px solid var(--line);border-radius:12px;background:var(--panel);color:var(--text);font:inherit;overflow:hidden}
  dialog[open]{display:flex;flex-direction:column}
  dialog::backdrop{background:#09081099}
  header,footer{padding:10px 16px;justify-content:space-between;flex-shrink:0}
  header{border-bottom:1px solid var(--line)} header button{font-size:20px;min-width:32px}
  footer{border-top:1px solid var(--line)}footer .primary{margin-left:auto}
  section{padding:16px;overflow:auto;min-height:0}.row{justify-content:space-between}
  p,small{display:block;color:var(--muted);line-height:1.45;margin:8px 0;font-size:13px}
  .modes,.pitches,.switches{margin:12px 0;flex-wrap:wrap}
  .modes button{flex:1}.pitches{gap:4px}.pitches button{padding:0 6px;min-width:25px;flex:1}
  label{font-size:13px;width:auto;justify-content:flex-start}label input[type="checkbox"]{width:15px;height:15px;flex:none;margin:0}.switches{column-gap:18px}button[aria-pressed=true]{color:var(--text);border-color:var(--accent);box-shadow:inset 0 -2px var(--accent)}
  strong{font-weight:500;overflow-wrap:anywhere}
</style>
