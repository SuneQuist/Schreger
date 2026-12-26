<script lang="ts">
  import { patchId, type Patch, type Track, type Variation } from '../core/project';

  let { track, presets, disabled, onChange, auditionVelocity = $bindable() }: {
    track: Track;
    auditionVelocity: number;
    presets: Patch[];
    disabled: boolean;
    onChange: (variation?: Variation) => void;
  } = $props();

  let primary = $derived(track.instrument);
  let variation = $derived(track.variation);
  let choices = $derived(presets.filter(p => p.bankId === primary.bankId &&
    p.isDrum === primary.isDrum && patchId(p) !== patchId(primary)));
  let alternateId = $derived(variation ? patchId({ ...primary, ...variation.alternate }) : '');

  function update(partial: Partial<Variation>) {
    if (variation) onChange({ ...variation, ...partial });
  }

  function choose(id: string) {
    const patch = choices.find(p => patchId(p) === id);
    if (!patch) return onChange();
    const { name, bankMSB, bankLSB, program } = patch;
    onChange({ ...variation, mode: variation?.mode ?? 'roundRobin', threshold: variation?.threshold ?? 96,
      alternate: { name, bankMSB, bankLSB, program } });
  }
</script>

<section aria-label="Instrument variation">
  <h3>Sample variation · whole instrument</h3>
  <div>
    <label>Alternate preset
      <select value={alternateId} disabled={disabled || !choices.length && !variation}
        onchange={event => choose(event.currentTarget.value)}>
        <option value="">Off · {primary.name} only</option>
        {#each choices as patch}
          <option value={patchId(patch)}>{patch.name} · {patch.bankMSB}/{patch.bankLSB}/{patch.program}</option>
        {/each}
      </select>
    </label>
    {#if variation}
      <label>Switching
        <select value={variation.mode} {disabled} onchange={event => update({
          mode: event.currentTarget.value === 'velocity' ? 'velocity' : 'roundRobin' })}>
          <option value="roundRobin">Round robin</option>
          <option value="velocity">Velocity split</option>
        </select>
      </label>
      {#if variation.mode === 'velocity'}
        <label>Alternate from velocity {variation.threshold}
          <input type="range" min="2" max="127" value={variation.threshold} {disabled}
            onchange={event => update({ threshold: event.currentTarget.valueAsNumber })} />
        </label>
        <label>Crossfade · ±{variation.fade ?? 0}
          <input type="range" min="0" max="24" value={variation.fade ?? 0} {disabled}
            onchange={event => update({ fade: event.currentTarget.valueAsNumber })} />
        </label>
      {/if}
    {/if}
    <label>Audition velocity · {auditionVelocity}
      <input type="range" min="1" max="127" bind:value={auditionVelocity} {disabled} />
    </label>
  </div>
  <small>
    {#if !variation}
      Choose a second preset from the same SoundFont to alternate repeated notes or switch on harder attacks.
    {:else if variation.mode === 'roundRobin'}
      Each pitch alternates between {primary.name} and {variation.alternate.name}.
    {:else if variation.fade}
      The two presets blend around velocity {variation.threshold} during playback, live keyboard input and WAV export. The single-note preview uses the nearer preset.
    {:else}
      Velocities 1–{variation.threshold - 1} play {primary.name}. {variation.threshold} and up play {variation.alternate.name}.
    {/if}
    Each preset keeps its own velocity layers. Presets can share recordings.
    {disabled ? ' Pause to edit.' : ''}
  </small>
</section>

<style>
  section { background: #222; border: 1px solid #333; padding: 12px; min-width: 0; }
  h3 { font-weight: 500; font-size: 13px; margin: 0 0 10px; }
  div { display: flex; flex-wrap: wrap; gap: 12px; }
  label { display: flex; flex-direction: column; font-size: 12px; flex: 1 1 140px; min-width: 0; gap: 5px; }
  label:first-child { flex-grow: 2; }
  select, input { width: 100%; min-width: 0; }
  small { display: block; color: #c6c6c6; font-size: 12px; line-height: 1.5; margin-top: 8px; overflow-wrap: anywhere; }
</style>
