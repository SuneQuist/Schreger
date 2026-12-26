<script lang="ts">
  import type { Track } from '../core/project';
  import { activePreset, presetIds, realismPresets, suggestedPreset, unsetRealism, type PresetId } from '../core/realism-presets';

  let { track, tracks, disabled, playing, onApply }: {
    track: Track;
    tracks: Track[];
    disabled: boolean;
    playing: boolean;
    onApply: (choice: PresetId | 'off' | 'batch') => void;
  } = $props();

  let suggestion = $derived(suggestedPreset(track.instrument));
  let chosen = $state<PresetId>();
  let choice = $derived(chosen ?? suggestion);
  let current = $derived(activePreset(track));
  let count = $derived(tracks.filter(unsetRealism).length);
</script>

<section aria-label="Instrument realism">
  <header><h3>Realism preset</h3><span aria-live="polite">Active · {current}</span></header>
  <div class="picker">
    <select aria-label="Realism preset" value={choice} disabled={disabled || playing}
      onchange={e => chosen = e.currentTarget.value as PresetId}>
      {#each presetIds as id}
        <option value={id}>{realismPresets[id].name}{id === suggestion ? ' · Suggested' : ''}</option>
      {/each}
    </select>
    <button class="primary" disabled={disabled || playing || current === realismPresets[choice].name}
      onclick={() => onApply(choice)}>Apply</button>
    <button disabled={disabled || playing || unsetRealism(track)} onclick={() => onApply('off')}>Clear</button>
  </div>
  <p>{realismPresets[choice].description}</p>
  <small>{playing ? 'Pause playback to change presets.' : 'Apply and Clear affect this instrument’s effects and performance variation. Undo restores both.'}</small>
  {#if tracks.length > 1}
    <button class="batch" disabled={disabled || playing || !count} onclick={() => onApply('batch')}
      title="Each track without effects or performance settings gets its own suggested preset.">
      Apply suggestions to unset tracks ({count})
    </button>
  {/if}
</section>
<style>
  section { background: #222; border: 1px solid #444; padding: 14px; margin-bottom: 10px; min-width: 0; }
  header, .picker { display: flex; gap: 7px; align-items: center; flex-wrap: wrap; }
  header { justify-content: space-between; margin-bottom: 10px; }
  h3, p, span { margin: 0; font-size: 13px; font-weight: 500; }
  select { min-width: 0; max-width: 100%; flex: 1 1 185px; }
  p { margin: 10px 0 4px; }
  span { color: #d3c5fc; }
  small { display: block; color: #c6c6c6; line-height: 1.4; }
  .batch { margin-top: 10px; white-space: normal; max-width: 100%; }
</style>
