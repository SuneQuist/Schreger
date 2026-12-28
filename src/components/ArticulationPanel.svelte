<script lang="ts">
  import { ARTICULATIONS, DEFAULT_ARTICULATION, type Articulation, type ArticulationSettings } from '../core/articulation';
  import AdvancedControls from './AdvancedControls.svelte';
  import SoundKnob from './SoundKnob.svelte';

  let { settings, audition = $bindable<Articulation>('slap'), velocity = $bindable(100), disabled, onPreview, onChange }: {
    settings?: ArticulationSettings;
    audition: Articulation;
    velocity: number;
    disabled: boolean;
    onPreview: (value: ArticulationSettings) => void;
    onChange: (value: ArticulationSettings) => void;
  } = $props();

  let current = $derived(settings ?? DEFAULT_ARTICULATION);
  const controls = [
    ['blend', 'Simulation blend', 'Turn up to hear more of the modelled string.'],
    ['strength', 'Strike strength', 'Harder strokes excite brighter harmonics.'],
    ['stiffness', 'String stiffness', 'Increase the metallic character of the string.'],
    ['damping', 'Damping', 'Increase to shorten the ring of the string.'],
    ['position', 'Playing position', 'Move from the bright bridge to the warmer neck.'],
    ['buzz', 'Fret buzz', 'Adjust how strongly the string hits the frets.'],
    ['contact', 'Contact noise', 'Set the sound of the initial impact.'],
    ['friction', 'Friction', 'Set movement noise during slides.'],
    ['legato', 'Legato strength', 'Preserve more energy between connected notes.'],
    ['variation', 'Articulation variation', 'Vary repeated strikes in a repeatable pattern.']
  ] as const;
  let changed = $derived(!current.enabled || controls.some(([key]) => current[key] !== DEFAULT_ARTICULATION[key]));
</script>

<section class="articulation-panel" aria-label="String articulation">
  <div class="articulation-toolbar">
    <label><input type="checkbox" checked={current.enabled} {disabled}
      onchange={event => onChange({ ...current, enabled: event.currentTarget.checked })} /> String simulation</label>
    <button disabled={disabled || !changed} onclick={() => onChange({ ...DEFAULT_ARTICULATION, physical:current.physical })}>Reset articulation</button>
  </div>
  <div class="technique-preview">
    <label>Audition
      <select aria-label="Audition articulation" bind:value={audition} {disabled}>
        {#each ARTICULATIONS as item}<option value={item.id}>{item.label}</option>{/each}
      </select>
    </label>
    <label>Velocity
      <input type="range" min="1" max="127" step="1" aria-label="Articulation audition velocity" {disabled} bind:value={velocity} />
      <output>{velocity}</output>
    </label>
  </div>
  <small>
    {#if !current.enabled}
      Simulation is off. Your assigned techniques are saved. Notes use the original SoundFont.
    {:else if current.blend === 0}
      Blend is at zero. Turn it up to hear the string simulation.
    {:else if audition === 'dead'}
      A dead note uses a short, damped string strike. Assign it beside Velocity in the note editor.
    {:else if audition === 'slide' || audition === 'hammer' || audition === 'pull'}
      Audition plays a connected pair. In the editor, connect two notes on one string and set the second to
      {audition === 'hammer' ? 'Hammer-on and move up' : audition === 'pull' ? 'Pull-off and move down' : 'Slide and change pitch'}.
    {:else}
      Choose a technique here to audition it. Assign techniques beside Velocity in the note editor. {current.physical?.enabled ? 'Normal uses a modelled finger stroke.' : 'Normal keeps the original SoundFont.'}
    {/if}
  </small>
  <small>Velocity sets the force of the preview. Changes affect the next strike on this instrument.</small>
  {#snippet row(list: readonly (typeof controls[number])[])}
    <div class="articulation-knobs">
      {#each list as [key, label, help]}
        <SoundKnob {label} {help} value={current[key]} min={0} max={100} unit="%" defaultValue={DEFAULT_ARTICULATION[key]}
          disabled={disabled || !current.enabled}
          onPreview={value => onPreview({ ...current, [key]: value })}
          onChange={value => onChange({ ...current, [key]: value })} />
      {/each}
    </div>
  {/snippet}
  {@render row(controls.slice(0,5))}
  <AdvancedControls label="Advanced attack and articulation">
    {@render row(controls.slice(5))}
  </AdvancedControls>
</section>

<style>
  .articulation-panel { background: #222; border: 1px solid #333; padding: 12px; min-width: 0; }
  .articulation-toolbar, .technique-preview, label { display: flex; align-items: center; gap: 8px; }
  .articulation-toolbar, .technique-preview { justify-content: space-between; flex-wrap: wrap; }
  .technique-preview { justify-content: flex-start; gap: 8px 18px; margin: 10px 0 6px; }
  label { font-size: 13px; min-width: 0; }
  select, input[type=range] { min-width: 0; }
  output { min-width: 3ch; font-variant-numeric: tabular-nums; }
  small { display: block; color: #bcbcbc; line-height: 1.5; }
  .articulation-knobs { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 20px 10px; padding: 16px 0; }
  .articulation-knobs :global(.knob-label) { display: flex; align-items: end; min-height: 2.4em; line-height: 1.2; }
  @media (max-width: 760px) {
    .articulation-knobs { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .articulation-toolbar button, .technique-preview select { min-height: 40px; }
  }
</style>
