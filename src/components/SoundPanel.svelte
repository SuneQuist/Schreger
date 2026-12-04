<script lang="ts">
  import { clamp, defaultSound, type SoundSettings } from '../core/project';

  let { settings, disabled, repetitionDisabled = disabled, onChange, onPreview }: {
    settings: SoundSettings;
    disabled: boolean;
    repetitionDisabled?: boolean;
    onPreview?: (settings: SoundSettings) => void;
    onChange: (settings: SoundSettings) => void;
  } = $props();
  const controls = [
    {
      key: 'volume',
      name: 'Volume',
      min: 0,
      max: 100,
      step: 1,
      unit: '%'
    },
    {
      key: 'pan',
      name: 'Pan',
      min: -100,
      max: 100,
      step: 1,
      unit: ''
    },
    {
      key: 'reverb',
      name: 'Reverb',
      min: 0,
      max: 100,
      step: 1,
      unit: '%'
    },
    {
      key: 'echo',
      name: 'Echo',
      min: 0,
      max: 100,
      step: 1,
      unit: '%'
    },
    {
      key: 'pitch',
      name: 'Pitch',
      min: -12,
      max: 12,
      step: .1,
      unit: ' st'
    },
    {
      key: 'tone',
      name: 'Tone',
      min: 0,
      max: 100,
      step: 1,
      unit: '%'
    }
  ] as const;

  function formatValue(key: string, value: number, unit: string) {
    if (key !== 'pan')
      return `${value}${unit}`;

    if (value === 0)
      return 'Center';

    return `${Math.abs(value)}${value < 0 ? ' L' : ' R'}`;
  }
</script>

<div class="panel-heading">
  <h2>Sound</h2>
  <button
    class="quiet"
    onclick={() => {
      const defaults = defaultSound();

      onChange(repetitionDisabled ? { ...defaults, repetition: settings.repetition } : defaults);
    }}
    disabled={disabled}
  >
    Reset
  </button>
</div>

{#each controls as control}
  <label class="sound-control">
    <span>
      {control.name}<output>{formatValue(control.key, settings[control.key], control.unit)}</output>
    </span>
    <input
      type="range"
      min={control.min}
      max={control.max}
      step={control.step}
      value={settings[control.key]}
      disabled={disabled}
      oninput={(event) => onPreview?.({ ...settings, [control.key]: Number(event.currentTarget.value) })}
      onchange={(event) => onChange({ ...settings, [control.key]: Number(event.currentTarget.value) })}
    />
  </label>
{/each}

<hr />
<h2>Repetition</h2>

<label class="sound-control">
  <span>
    Voice count<output>{settings.repetition.voices}</output>
  </span>
  <input
    type="range"
    min="1"
    max="16"
    step="1"
    value={settings.repetition.voices}
    disabled={repetitionDisabled}
    onchange={(event) => onChange({
      ...settings,
      repetition: {
        ...settings.repetition,
        voices: clamp(Number(event.currentTarget.value), 1, 16)
      }
    })}
  />
</label>

<label class="sound-control">
  <span>
    Timing spread<output>{settings.repetition.offsetMs} ms</output>
  </span>
  <input
    type="range"
    min="0"
    max="200"
    step="1"
    value={settings.repetition.offsetMs}
    disabled={repetitionDisabled}
    onchange={(event) => onChange({
      ...settings,
      repetition: {
        ...settings.repetition,
        offsetMs: Number(event.currentTarget.value)
      }
    })}
  />
</label>

<label class="check">
  <input
    type="checkbox"
    checked={settings.repetition.random}
    disabled={repetitionDisabled}
    onchange={(event) => onChange({
      ...settings,
      repetition: { ...settings.repetition, random: event.currentTarget.checked }
    })}
  />

  Randomize within spread
</label>

<p class="muted hint">
  One written note, multiple playback voices. The original timing remains unchanged.
</p>
