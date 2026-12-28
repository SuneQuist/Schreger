<script lang="ts">
  import { formatNumber } from '../ui/numbers';
  import { MAX_VOLUME } from '../core/mix';
  import { defaultSound, type SoundSettings } from '../core/project';
  import { AUTOMATION_PARAMETERS, baseValue, type AutomationParameter } from '../core/automation';
  import SoundKnob from './SoundKnob.svelte';

  let { settings, automated = [], disabled, repetitionDisabled = disabled, shaping = false, onChange, onPreview }: {
    settings: SoundSettings;
    automated?: readonly AutomationParameter[];
    disabled: boolean;
    repetitionDisabled?: boolean;
    shaping?: boolean;
    onPreview?: (settings: SoundSettings) => void;
    onChange: (settings: SoundSettings) => void;
  } = $props();

  type SoundKey = Exclude<keyof SoundSettings, 'repetition' | 'volumeControlBase'>;
  const defaults = defaultSound();

  const soundGroups: { name: string; controls: SoundKey[] }[] = [
    { name: 'Output', controls: ['volume', 'pan', 'pitch'] },
    { name: 'Space', controls: ['reverb', 'chorus', 'echo'] }
  ];
  const shapingGroups: { name: string; controls: SoundKey[] }[] = [
    { name: 'Envelope', controls: ['attack', 'decay', 'release'] },
    { name: 'Filter', controls: ['tone', 'resonance'] },
    { name: 'Portamento', controls: ['glide'] }
  ];
  let groups = $derived((shaping ? shapingGroups : soundGroups).map(group => ({
    name: group.name, controls: group.controls.map(key => ({ key, ...AUTOMATION_PARAMETERS[key] }))
  })));

  function reset() {
    const next = { ...settings };
    for (const key of soundGroups.flatMap(group => group.controls))
      next[key] = defaults[key];
    if (!repetitionDisabled) next.repetition = defaults.repetition;
    onChange(next);
  }

  function resetShaping() {
    const next = { ...settings };
    for (const key of shapingGroups.flatMap(group => group.controls))
      next[key] = defaults[key];
    next.portamento = defaults.portamento;
    next.softPedal = defaults.softPedal;
    onChange(next);
  }
</script>

<div class={["hardware-modules", {shaping}]}>
  {#each groups as group (group.name)}
    <section class="hardware-module" aria-label={group.name}>
      <h3>{group.name}</h3>
      <div class="module-knobs">
        {#each group.controls as {key, ...control} (key)}
          <SoundKnob label={control.label} value={key === 'volume' ? settings.volume : baseValue(settings, key)} min={key === 'pitch' ? -12 : control.min} max={key === 'pitch' ? 12 : key === 'volume' ? MAX_VOLUME : control.max} decibels={key === 'volume'}
            defaultValue={defaults[key]}
            automated={automated.includes(key)} relativeAutomation={key === 'volume'} step={key === 'pitch' ? .1 : control.step} unit={control.unit} bipolar={key === 'pan'} {disabled}
            onPreview={(value) => onPreview?.({ ...settings, [key]: value })}
            onChange={(value) => onChange({ ...settings, [key]: value })} />
        {/each}
      </div>
    </section>
  {/each}
</div>

{#if shaping}
<section class="hardware-module shaping-switches" aria-label="Performance settings">
  <div class="repetition-header">
    <h3>Performance</h3>
    <button onclick={resetShaping} {disabled}>Reset shaping</button>
  </div>
  <div class="shaping-toggles">
    <label><input type="checkbox" checked={baseValue(settings, 'portamento') > 0} {disabled}
      onchange={event => onChange({ ...settings, portamento: event.currentTarget.checked ? 100 : 0 })} /> Glide enabled</label>
    <label><input type="checkbox" checked={baseValue(settings, 'softPedal') > 0} {disabled}
      onchange={event => onChange({ ...settings, softPedal: event.currentTarget.checked ? 100 : 0 })} /> Soft pedal</label>
  </div>
  <small>Glide slides from the previous pitch. Soft pedal softens compatible presets. Envelope changes shape future notes.</small>
</section>
{:else}
<section class="hardware-module repetition-module" aria-label="Repetition">
  <div class="repetition-header">
    <h3>Repetition</h3>
    <button onclick={reset} {disabled}>Reset sound</button>
  </div>
  <div class="repetition-controls">
    <label>
      <span>Voices <output>{settings.repetition.voices}</output></span>
      <input aria-label="Voices" type="range" min="1" max="16" step="1" value={settings.repetition.voices}
        disabled={repetitionDisabled} title="Adjust while playback is paused"
        onchange={(event) => onChange({ ...settings, repetition: { ...settings.repetition, voices: Number(event.currentTarget.value) } })} />
      <small>Layers several voices on each note.</small>
    </label>
    <label>
      <span>Spread <output>{formatNumber(settings.repetition.offsetMs)} ms</output></span>
      <input aria-label="Spread" type="range" min="0" max="200" step="1" value={settings.repetition.offsetMs}
        disabled={repetitionDisabled} title="Adjust while playback is paused"
        onchange={(event) => onChange({ ...settings, repetition: { ...settings.repetition, offsetMs: Number(event.currentTarget.value) } })} />
      <small>Staggers the voices in time.</small>
    </label>
    <label class="random-toggle">
      <input aria-label="Random timing" type="checkbox" checked={settings.repetition.random} disabled={repetitionDisabled} title="Adjust while playback is paused"
        onchange={(event) => onChange({ ...settings, repetition: { ...settings.repetition, random: event.currentTarget.checked } })} />
      Random timing
      <small>Varies the gaps between voices.</small>
    </label>
  </div>
</section>
{/if}

<style>
  .hardware-modules { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; }
  .hardware-modules.shaping { grid-template-columns: 3fr 2fr 1.2fr; }
  .shaping-toggles { display: flex; flex-wrap: wrap; align-items: center; gap: 14px; }
  .shaping-toggles label { display: flex; align-items: center; gap: 6px; font-size: 13px; }
  .shaping-switches small { display: block; margin-top: 8px; line-height: 1.4; }
  .hardware-module { background: #222; border: 1px solid #333; box-shadow: inset 0 1px 0 #ffffff06; padding: 12px; min-width: 0; }
  h3 { font-weight: 500; font-size: 12px; color: #c6c6c6; margin: 0 0 12px; }
  .module-knobs { display: flex; gap: 10px; justify-content: space-evenly; }
  .repetition-header { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 8px; }
  .repetition-header h3 { margin: 0; }
  .repetition-controls { display: grid; grid-template-columns: 1fr 1fr auto; align-items: center; gap: 18px; }
  .repetition-controls label { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
  .repetition-controls label > span { display: flex; justify-content: space-between; gap: 8px; font-size: 12px; color: #d3d3d3; }
  .repetition-controls .random-toggle { display:grid; grid-template-columns:auto 1fr; align-items:center; font-size:13px; }
  .random-toggle small { grid-column:1/-1; }
  small { font-size:12px; line-height:1.45; color:#bdbdbd; }
  .repetition-controls input[type=range] { width: 100%; }
  output { color: #f9f9f9; font-variant-numeric: tabular-nums; }
  @media (max-width: 780px) {
    .hardware-modules, .hardware-modules.shaping { grid-template-columns: 1fr; }
    .hardware-module { padding: 9px; }
    .module-knobs { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
    .module-knobs > :global(.hardware-knob:last-child:nth-child(odd)) { grid-column: 1 / -1; width: min(100%, 140px); justify-self: center; }
    .repetition-controls { grid-template-columns: 1fr; gap: 8px; }
  }
</style>
