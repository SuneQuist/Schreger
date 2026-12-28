<script lang="ts">
  import { FAMILIES, familyMix, isFretted, suggestedFamily, type Family } from '../core/families';
  import { familyOf, isStruck } from '../core/modelling';
  import { isSustained } from '../core/sustained';
  import { cleanMix, type MixEffects } from '../core/mix';
  import type { Track } from '../core/project';
  let {track, disabled, playing, onFamily, onEffects, open} : {
    track:Track;
    disabled:boolean;
    playing:boolean;
    onFamily:(family?:Family)=>void;
    onEffects:(settings:MixEffects)=>void;
    open:(target:'strings'|'impact'|'sustain'|'eq'|'compressor'|'test')=>void;
  }=$props();
  let family=$derived(familyOf(track));
  let auto=$derived(suggestedFamily(track.instrument));
  let legacy=$derived(!track.modelling && auto!==family);
  let mix=$derived(familyMix(family));
  const name=(key:Family)=>FAMILIES.find(f=>f.id===key)!.label;
</script>
<section aria-label="Instrument family">
  <div class="controls">
    <label>Instrument family
      <select aria-label="Instrument family" disabled={playing || disabled}
        value={legacy ? 'legacy' : track.modelling?.override ?? ''}
        onchange={e=>onFamily((e.currentTarget.value || undefined) as Family|undefined)}>
        {#if legacy}<option value="legacy" disabled>Bass guitar · existing gestures</option>{/if}
        <option value="">Auto · {name(auto)}</option>
        {#each FAMILIES as option}<option value={option.id}>{option.label}</option>{/each}
      </select>
    </label>
    {#if isFretted(family)}
      <button onclick={()=>open('strings')}>Open strings</button>
    {:else if isStruck(family)}
      <button onclick={()=>open('impact')}>Open impact model</button>
    {:else if isSustained(family)}
      <button onclick={()=>open('sustain')}>Open voice model</button>
    {/if}
    <button onclick={()=>open('test')}>Test velocity</button>
  </div>
  <small>Auto follows the selected SoundFont. Choose a family to use its controls and recall its saved sound on this track.</small>
  <p>{#if playing}Stop playback to change family.
    {:else if legacy}This track already uses string gestures. Choose Auto to follow the current patch.
    {:else if isFretted(family)}Enable the physical model in Strings. Use Articulation for playing techniques and Material for harmonic decay.
    {:else if isStruck(family)}Enable impact simulation for an adjustable blend of the sample and a synthesised voice.
    {:else if isSustained(family)}Use the voice model to blend a synthesised approximation of this instrument with the SoundFont.
    {:else}This family uses the SoundFont, performance controls and effects. You can try another physical model by changing the family.{/if}</p>
  <h3>{name(family)} · suggested processing</h3>
  <p>{mix.hint}</p>
  <div class="controls">
    <button {disabled} onclick={()=>onEffects({...cleanMix,...track.mixEffects,...mix.effects})}>Apply {name(family)} colour</button>
    <button onclick={()=>open('eq')}>Review EQ</button>
    <button onclick={()=>open('compressor')}>Review dynamics</button>
  </div>
  <small>Colour updates the suggested effect controls. EQ and compression have separate preset buttons. Switching family leaves the mix unchanged.</small>
</section>
<style>
  section { background:#222; padding:16px; border:1px solid #393939; min-width:0; }
  p,small { font-size:13px; max-width:72ch; line-height:1.55; color:#c8c8c8; }
  h3 { font-size:15px; border-top:1px solid #444; margin-top:16px; padding-top:16px; }
  .controls,label { display:flex; flex-wrap:wrap; align-items:center; gap:9px; min-width:0; }
  .controls { margin-bottom:12px; }
  button,select { min-height:34px; min-width:0; max-width:100%; }
</style>
