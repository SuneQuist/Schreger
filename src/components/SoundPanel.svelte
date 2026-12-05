<script lang="ts">
  import { defaultSound, type SoundSettings } from '../core/project';
  import SoundKnob from './SoundKnob.svelte';

  let { settings, disabled, repetitionDisabled = disabled, onChange, onPreview }: {
    settings: SoundSettings;
    disabled: boolean;
    repetitionDisabled?: boolean;
    onPreview?: (settings: SoundSettings) => void;
    onChange: (settings: SoundSettings) => void;
  } = $props();

  type SoundKey = Exclude<keyof SoundSettings, 'repetition'>;

  interface Control {
    key: SoundKey;
    label: string;
    min: number;
    max: number;
    step: number;
    unit: string;
    bipolar?: boolean;
  }

  const groups: { name: string; controls: Control[] }[] = [
    {
      name: 'Output',
      controls: [
        { key: 'volume', label: 'Volume', min: 0, max: 100, step: 1, unit: '%' },
        { key: 'pan', label: 'Pan', min: -100, max: 100, step: 1, unit: '', bipolar: true }
      ]
    },
    {
      name: 'Character',
      controls: [
        { key: 'pitch', label: 'Pitch', min: -12, max: 12, step: .1, unit: ' st' },
        { key: 'tone', label: 'Tone', min: 0, max: 100, step: 1, unit: '%' }
      ]
    },
    {
      name: 'Space',
      controls: [
        { key: 'reverb', label: 'Reverb', min: 0, max: 100, step: 1, unit: '%' },
        { key: 'echo', label: 'Echo', min: 0, max: 100, step: 1, unit: '%' }
      ]
    }
  ];

  function reset() {
    const defaults = defaultSound();
    onChange(repetitionDisabled ? { ...defaults, repetition: settings.repetition } : defaults);
  }
</script>

<div class="hardware-modules">
  {#each groups as group (group.name)}
    <section class="hardware-module" aria-label={group.name}>
      <h3>{group.name}</h3>
      <div class="module-knobs">
        {#each group.controls as control (control.key)}
          <SoundKnob label={control.label} value={settings[control.key]} min={control.min} max={control.max}
            step={control.step} unit={control.unit} bipolar={control.bipolar} {disabled}
            onPreview={(value) => onPreview?.({ ...settings, [control.key]: value })}
            onChange={(value) => onChange({ ...settings, [control.key]: value })} />
        {/each}
      </div>
    </section>
  {/each}
</div>

<section class="hardware-module repetition-module" aria-label="Repetition">
  <div class="repetition-header">
    <h3>Repetition</h3>
    <button onclick={reset} {disabled}>Reset sound</button>
  </div>
  <div class="repetition-controls">
    <label>
      <span>Voices <output>{settings.repetition.voices}</output></span>
      <input type="range" min="1" max="16" step="1" value={settings.repetition.voices}
        disabled={repetitionDisabled} title="Adjust while playback is paused"
        onchange={(event) => onChange({ ...settings, repetition: { ...settings.repetition, voices: Number(event.currentTarget.value) } })} />
    </label>
    <label>
      <span>Spread <output>{settings.repetition.offsetMs} ms</output></span>
      <input type="range" min="0" max="200" step="1" value={settings.repetition.offsetMs}
        disabled={repetitionDisabled} title="Adjust while playback is paused"
        onchange={(event) => onChange({ ...settings, repetition: { ...settings.repetition, offsetMs: Number(event.currentTarget.value) } })} />
    </label>
    <label class="random-toggle">
      <input type="checkbox" checked={settings.repetition.random} disabled={repetitionDisabled} title="Adjust while playback is paused"
        onchange={(event) => onChange({ ...settings, repetition: { ...settings.repetition, random: event.currentTarget.checked } })} />
      Random timing
    </label>
  </div>
</section>

<style>
  .hardware-modules { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; }
  .hardware-module { background: #222; border: 1px solid #333; box-shadow: inset 0 1px 0 #ffffff06; padding: 12px; min-width: 0; }
  h3 { font-weight: 500; font-size: 12px; color: #c6c6c6; margin: 0 0 12px; }
  .module-knobs { display: flex; gap: 10px; justify-content: space-evenly; }
  .repetition-header { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 8px; }
  .repetition-header h3 { margin: 0; }
  .repetition-controls { display: grid; grid-template-columns: 1fr 1fr auto; align-items: center; gap: 18px; }
  .repetition-controls label { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
  .repetition-controls label > span { display: flex; justify-content: space-between; gap: 8px; font-size: 12px; color: #d3d3d3; }
  .repetition-controls .random-toggle { flex-direction: row; align-items: center; font-size: 13px; }
  .repetition-controls input[type=range] { width: 100%; }
  output { color: #f9f9f9; font-variant-numeric: tabular-nums; }
  @media (max-width: 560px) {
    .hardware-modules { grid-template-columns: 1fr; }
    .hardware-module { padding: 9px; }
    .module-knobs { gap: 14px; }
    .repetition-controls { grid-template-columns: 1fr; gap: 8px; }
  }
</style>
