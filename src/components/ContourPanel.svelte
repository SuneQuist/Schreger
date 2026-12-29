<script lang="ts">
  import type { Project, Track } from '../core/project';
  import { contourKnobs, contourValue, setContour, type ContourKnob } from '../core/contour';
  import SoundKnob from './SoundKnob.svelte';

  let { project, track, selection, disabled, onChange }: {
    project:Project; track:Track; selection:readonly string[]; disabled:boolean; onChange:(next:Project)=>void;
  } = $props();

  let notesOnly = $state(false);
  let source = $derived(project.tracks.find(t=>t.id===track.id) ?? track);
  let ids = $derived(new Set(selection));
  let notes = $derived(source.notes.filter(n=>!n.protected && ids.has(n.id)));
  let adjusted = $derived(notes.filter(n=>n.contour).length);
  let edited = $derived(notesOnly ? !!adjusted : !!source.contour);
  let locked = $derived(disabled || (notesOnly && !notes.length));
  const brightness=contourKnobs.filter(k=>k.group==='Brightness');
  const details=[
    {group:'Contact',title:'First contact',hint:'0–36 ms',text:'Impact level and air fade out by 13 ms. Attack presence shapes the following 2–5 kHz sound and fades by 36 ms.'},
    {group:'Development',title:'Attack development',hint:'Mids and treble',text:'Move energy between the two halves of the first 40 ms. Positive settings emphasize the earlier half. Trim the overall level with Attack presence or Impact air.'},
    {group:'Phase timing',title:'Low-frequency phase',hint:'Attack and body',text:'Lead or lag the low vibration without moving the note. At zero Contact blend the time values describe phase at low pitches. Raise the blend to shape the attack with a short pulse. Articulation and pitch affect the result.'},
    {group:'String modes',title:'String modes',hint:'Main and companion',text:'Choose a mode relative to the played pitch. Tune, emphasize or damp each physical string separately. Only available modes on sounding strings contribute. Use Selected notes to keep the change local.'},
    {group:'Late modes',title:'Late resonance',hint:'Second mode group',text:'Tune a second group and set the late weight of each string. The level change fades in after the initial strike. Leave levels and tuning at zero to bypass.'},
    {group:'Ring texture',title:'Metallic ring',hint:'Spread and focus',text:'Spread adds movement between upper partials after the strike. Focus raises a pitch-relative resonance and softens its neighbours. Set both to zero to bypass.'},
    {group:'Body',title:'Second harmonic',hint:'Body and tail',text:'Adjust the octave above the played pitch. The body fades in after the attack. Handover sets when the late level takes over.'},
    {group:'Peaks',title:'Sustained peaks',hint:'Pitch ratios',text:'Use two narrow bands to shape nearby partials. Each ratio multiplies the note frequency. A ratio of 3 follows the third harmonic. A gain of zero bypasses that band.'}
  ].map(section=>({...section,knobs:contourKnobs.filter(k=>k.group===section.group)}));
  const layers=contourKnobs.filter(k=>k.group==='Layers');
  const harmonics=contourKnobs.filter(k=>k.group==='Partials' && k.key!=='transfer');
  const motion=contourKnobs.filter(k=>k.group==='Motion');
  const transfer=contourKnobs.find(k=>k.key==='transfer')!;

  function displayed(k:ContourKnob) {
    return contourValue(k,source.contour,notesOnly?notes[0]?.contour:undefined);
  }

  function mixed(k:ContourKnob) {
    if (!notesOnly) return false;
    const value=displayed(k);
    return notes.some(n=>contourValue(k,source.contour,n.contour)!==value);
  }

  function change(knob?:ContourKnob,value=0) {
    if (locked) return;
    const shared=source.contour;
    const next:Track=notesOnly ? {...source, notes:source.notes.map(n=>{
      if (n.protected || !ids.has(n.id)) return n;
      const contour=knob ? setContour(n.contour,knob,value,contourValue(knob,shared)) : undefined;
      const updated={...n};
      if(contour) updated.contour=contour;
      else delete updated.contour;
      return updated;
    })} : {...source,contour:knob ? setContour(shared,knob,value) : undefined};
    onChange({...project,tracks:project.tracks.map(t=>t.id===source.id?next:t)});
  }
</script>

{#snippet dial(k:ContourKnob)}
  <div class="dial">
    <SoundKnob label={k.label} help={k.help} value={displayed(k)} min={k.min} max={k.max} unit={' '+k.unit}
      step={k.step} defaultValue={notesOnly?contourValue(k,source.contour):k.initial} disabled={locked} onChange={v=>change(k,v)}/>
    {#if mixed(k)}<small>Mixed</small>{:else if notesOnly && contourValue(k,source.contour)!==displayed(k)}<small>Adjusted</small>{/if}
  </div>
{/snippet}

<details class="contours">
  <summary>Harmonic shaping <span>{source.contour ? 'Instrument adjusted' : 'Instrument neutral'}{adjusted ? ' · '+adjusted+' selected with edits' : ''}</span></summary>
  <div class="scope" role="group" aria-label="Harmonic shaping scope">
    <button aria-pressed={!notesOnly} onclick={()=>notesOnly=false}>Whole instrument</button>
    <button aria-pressed={notesOnly} disabled={!notes.length} onclick={()=>notesOnly=true}>Selected notes</button>
    <button disabled={locked || !edited} onclick={()=>change()}>Reset shaping</button>
  </div>
  <p>
    {#if notesOnly}
      Editing {notes.length} unprotected {notes.length===1?'note':'notes'}. Changes follow the instrument as offsets.
      {#if notes.length>1}Mixed knobs show the first note. Turning one sets that control for the selection.{/if}
    {:else}
      Applies to every section. Selected notes keep their offsets.
      {#if !notes.length}Select an unprotected note in the piano roll to shape it separately.{/if}
    {/if}
    {#if disabled}Pause to edit.{/if}
  </p>
  <h4>Attack and ring</h4>
  <p>Shape the initial treble, then the brightness and air that linger. Ring onset controls when the second stage fades in.</p>
  <div class="dials">
    {#each brightness as k}{@render dial(k)}{/each}
  </div>
  {#each details as section}
    <details>
      <summary>{section.title} <span>{section.hint}</span></summary>
      <p>{section.text}</p>
      <div class="dials">
        {#each section.knobs as k}{@render dial(k)}{/each}
      </div>
    </details>
  {/each}
  <details>
    <summary>Layer levels <span>SoundFont &amp; model</span></summary>
    <p>Attack covers the first 40 ms. Sustain takes over smoothly by 80 ms. Each trim affects only its own layer when that layer is audible.</p>
    <div class="dials">
      {#each layers as k}{@render dial(k)}{/each}
    </div>
  </details>
  <details>
    <summary>Individual harmonics <span>H1–H8</span></summary>
    <div class="energy">
      {@render dial(transfer)}
      <p>H1 is the fundamental. H2 is an octave higher. Gain sets each level, drift changes it as the note rings, and tuning shifts that partial in cents. Energy transfer feeds H2 from H1.</p>
    </div>
    <div class="partials">
      {#each harmonics as k}{@render dial(k)}{/each}
    </div>
  </details>
  <details>
    <summary>Harmonic motion <span>Phase and decay</span></summary>
    <p>Phase shifts each harmonic within its cycle. Phase drift changes that angle as the note rings. Tail raises or damps the sustained harmonic. Drift and tail reach half their setting at 70 ms. Start with H1 and H2.</p>
    <div class="partials">
      {#each motion as k}{@render dial(k)}{/each}
    </div>
  </details>
</details>

<style>
  .contours { margin: 10px 0; padding: 0 12px; background:#222; border: 1px solid #3c403f; min-width:0; color:#e4e6e5; }
  details details { border-top: 1px solid #414a48; }
  summary { cursor:pointer; padding:12px 0; font-size:14px; }
  summary span { font-size:12px; color:#a6d9cd; margin-left:6px; }
  .scope, .energy { display:flex; flex-wrap:wrap; gap:6px; align-items:center; }
  .scope button { border-radius:4px; padding:6px 10px; font-size:12px; }
  .scope button[aria-pressed=true] { background:#295953; border-color:#84b8ac; color:#eafffa; }
  .scope button:last-child { margin-left:auto; }
  h4 { font-size:13px; font-weight:500; margin:14px 0 0; }
  p { color:#c1cac7; font-size:12px; line-height:1.55; margin:6px 0 12px; }
  .energy p { flex:1 1 175px; }
  .dials,.partials { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(103px,100%),1fr)); gap:8px; padding-bottom:12px; }
  .partials { grid-template-columns:repeat(3,minmax(0,1fr)); }
  .dial { min-width:0; display:grid; justify-items:center; align-content:start; }
  .partials .dial { padding-top:6px; border-top:1px solid #383e3c; }
  .dial small { color:#a6d9cd; font-size:11px; }
  @media(pointer:coarse) { .scope button { min-height:40px; } }
  @media(max-width:440px) { .partials { gap:3px; } }
</style>
