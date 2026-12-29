<script lang="ts">
  import type { Project, Track } from '../core/project';
  import { excitationControls, excitationValue, neutralExcitation, readExcitation,
    type Excitation, type ExcitationKey } from '../core/fingerprint';
  import { familyOf, activeImpact, activeSustained } from '../core/modelling';
  import { isFretted, type Family } from '../core/families';
  import { formatNumber } from '../ui/numbers';
  import SoundKnob from './SoundKnob.svelte';

  let { project, track, selection, disabled, onChange }: {
    project:Project; track:Track; selection:readonly string[]; disabled:boolean; onChange:(next:Project)=>void;
  } = $props();

  let notesOnly=$state(false);
  let source=$derived(project.tracks.find(t=>t.id===track.id) ?? track);
  let ids=$derived(new Set(selection));
  let notes=$derived(source.notes.filter(n=>!n.protected && ids.has(n.id)));
  let adjusted=$derived(notes.filter(n=>n.excitation).length);
  let locked=$derived(disabled || (notesOnly && !notes.length));
  let family=$derived(familyOf(source));
  let model=$derived(isFretted(family) ? source.articulation : activeImpact(source) ?? activeSustained(source));
  let sampled=$derived(!model?.enabled || !model.blend);

  const presets:Excitation[]=[
    {blend:68,stiffness:23,grip:58,pull:36,speed:32,width:80,angle:43,friction:26,residual:64},
    {blend:72,stiffness:60,grip:66,pull:66,speed:65,width:47,angle:56,friction:49,residual:41},
    {blend:84,stiffness:85,grip:78,pull:82,speed:91,width:19,angle:68,friction:57,residual:17}
  ];
  function guidance(f:Family) {
    if (isFretted(f)) return 'Pull sets how far the string moves. Try a tight grip and a fast release for a bright Pop, or a wider contact for a softer finger attack.';
    if (f==='bowed') return 'Grip and pressure help the bow catch. Raise surface friction for a grainier start, or use a wider contact to soften the upper harmonics.';
    if (f==='drums' || f==='metal') return 'A stiff, narrow tip gives the strike a clear edge. Reduce release speed to spread the impulse over a longer contact.';
    if (f==='piano' || f==='keys') return 'Lower stiffness for a softer hammer. Increase pressure for a firmer strike, then adjust contact width to control the upper harmonics.';
    if (f==='synth') return 'Release speed controls the onset. Pressure and residual contact shape the brightness as the oscillator settles.';
    if (f==='voice') return 'Pressure shapes the start of the vowel. Raise surface friction for a breathier entrance.';
    return 'Pressure and release speed shape how the air starts to flow. Residual contact extends the breath texture into the note.';
  }

  function displayed(key:ExcitationKey) {
    return excitationValue(key,source.excitation,notesOnly ? notes[0]?.excitation : undefined);
  }
  function mixed(key:ExcitationKey) {
    if (!notesOnly) return false;
    const value=displayed(key);
    return notes.some(n=>excitationValue(key,source.excitation,n.excitation)!==value);
  }
  let blend=$derived(displayed('blend'));
  let different=$derived(mixed('blend'));

  function apply(values?:Partial<Excitation>) {
    if (locked) return;
    const next={...source};
    if (notesOnly) {
      // Only replace the keys the user turned. A preset deliberately
      // supplies all nine keys and a reset clears this note's offsets.
      const offsets:Partial<Excitation>={};
      if (values) for (const [key] of excitationControls) {
        const value=values[key];
        if (value!==undefined) offsets[key]=Number((value-excitationValue(key,source.excitation)).toFixed(6));
      }
      next.notes=source.notes.map(n=>{
        if (n.protected || !ids.has(n.id)) return n;
        const excitation=values ? readExcitation({...n.excitation,...offsets},true) : undefined;
        const note={...n};
        if (excitation) note.excitation=excitation;
        else delete note.excitation;
        return note;
      });
    } else {
      const excitation=values ? readExcitation({...source.excitation,...values}) : undefined;
      if (excitation) next.excitation=excitation;
      else delete next.excitation;
    }
    onChange({...project,tracks:project.tracks.map(t=>t.id===source.id ? next : t)});
  }
</script>

{#snippet dial([key,label,help]:typeof excitationControls[number])}
  <div class="dial">
    <SoundKnob {label} {help} value={displayed(key)} min={0} max={100} unit="%" disabled={locked}
      defaultValue={notesOnly ? excitationValue(key,source.excitation) : neutralExcitation[key]}
      onChange={value=>apply({[key]:value})}/>
    {#if mixed(key)}<small>Mixed</small>
    {:else if notesOnly && notes[0]?.excitation?.[key]!==undefined}<small>Adjusted</small>{/if}
  </div>
{/snippet}

<details data-excitation>
  <summary>Advanced excitation
    <span>{notesOnly ? 'Selection' : 'Instrument'} · {different ? 'Mixed' : blend ? formatNumber(blend)+'%' : 'Off'}</span>
    {#if adjusted}<span>{adjusted} selected with edits</span>{/if}
  </summary>
  <div class="scope" role="group" aria-label="Excitation scope">
    <button aria-pressed={!notesOnly} onclick={()=>notesOnly=false}>Whole instrument</button>
    <button aria-pressed={notesOnly} disabled={!notes.length} onclick={()=>notesOnly=true}>Selected notes</button>
    <button disabled={locked || !(notesOnly ? adjusted : source.excitation)} onclick={()=>apply()}>Reset excitation</button>
  </div>
  <p>
    {#if notesOnly}
      {#if notes.length}
        Editing {notes.length} unprotected {notes.length===1?'note':'notes'}. Values follow the instrument as offsets.
        {#if notes.length>1}Mixed controls show the first note. Turning one sets it for the selection.{/if}
      {:else}Select an unprotected note or switch to Whole instrument.{/if}
    {:else}
      Applies across all sections. Notes keep their individual offsets.
      {#if !notes.length}Select an unprotected note to edit it separately.{/if}
    {/if}
    {#if disabled}Pause to edit.{/if}
  </p>
  <div class="intro">
    {@render dial(excitationControls[0])}
    <div class="guide">
      <strong>{different ? 'Mixed excitation' : !blend ? 'Raise the blend or choose a preset to hear the change.' : 'Shape the start of each note'}</strong>
      <p>{guidance(family)}
        {#if sampled}With the SoundFont alone, these controls shape the sampled attack before its envelope.{/if}
      </p>
      <div role="group" aria-label="Excitation presets" class="presets">
        {#each ['Soft touch','Firm attack','Bright snap'] as name,i}
          <button disabled={locked} title="Set all nine excitation controls in this scope" onclick={()=>apply(presets[i])}>{name}</button>
        {/each}
      </div>
    </div>
  </div>
  <div class="dials">
    {#each excitationControls.slice(1) as control}
      {@render dial(control)}
    {/each}
  </div>
</details>

<style>
  details { container-type:inline-size; margin:10px 0 0; padding:0 12px; min-width:0; color:#e4e6e5; background:#222; border:1px solid #3c403f; }
  summary { cursor:pointer; padding:12px 0; font-size:14px; }
  summary span, small { color:#a6d9cd; font-size:12px; }
  summary span { display:inline-block; margin-left:6px; }
  .scope, .presets { display:flex; flex-wrap:wrap; gap:6px; align-items:center; }
  button { border-radius:4px; padding:6px 10px; font-size:12px; }
  .scope button[aria-pressed=true] { background:#295953; border-color:#84b8ac; color:#eafffa; }
  .scope button:last-child { margin-left:auto; }
  p { color:#c1cac7; font-size:12px; line-height:1.55; margin:6px 0 12px; }
  .intro { background:#1b2826; border:1px solid #40534e; padding:12px 10px; display:flex; flex-wrap:wrap; gap:12px; align-items:center; }
  .intro .dial { flex:1 1 124px; }
  .guide { flex:4 1 220px; min-width:0; font-size:13px; }
  .guide p { margin:4px 0 10px; }
  .dials { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:12px 4px; padding:14px 0; }
  .dial { min-width:0; display:grid; justify-items:center; align-content:start; }
  .dial small { font-size:11px; }
  @container (max-width:510px) { .dials { grid-template-columns:repeat(2,minmax(0,1fr)); } }
  @media(pointer:coarse) { button { min-height:40px; } }
</style>
