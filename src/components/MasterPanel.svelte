<script lang="ts">
  import { cleanMix, MAX_VOLUME, feelLimits, straight, natural, profiles, type Feel, type MixEffects, type StudioControl } from '../core/mix';
  import SoundKnob from './SoundKnob.svelte';

  let { settings = cleanMix, volume, disabled, feel, onFeel, playing = false, onMaster, onPreview, onChange, onPreviewMaster }: {
    settings?: MixEffects;
    feel?: Feel;
    onFeel?: (value?: Feel) => void;
    playing?: boolean;
    volume?: number;
    disabled: boolean;
    onMaster?: (value: number) => void;
    onPreviewMaster?: (value: number) => void;
    onPreview: (settings: MixEffects) => void;
    onChange: (settings: MixEffects) => void;
  } = $props();

  let master = $derived(volume !== undefined);
  const models = ['clean', 'tape', 'amp'] as const;
  const controls = ['drive', 'blend', 'body'] as const;
  const ranges: [keyof Feel, string, string][] = [
    ['timing', 'Timing', ' ms'], ['velocity', 'Velocity spread', ''], ['pitch', 'Detune', ' ct'],
    ['attack', 'Attack spread', '%'], ['decay', 'Decay spread', '%'], ['release', 'Release spread', '%'],
    ['tone', 'Tone spread', '%'], ['start', 'Sample start', ' ms']
  ];
  const studio: [StudioControl, string][] = [['hiss', 'Tape hiss'], ['wow', 'Wow'], ['flutter', 'Flutter'],
    ['crosstalk', 'Crosstalk'], ['mic', 'Microphone'], ['room', 'Room']];
  const colour: [StudioControl, string][] = [['harmonics', 'Harmonics'], ['cabinet', 'Cabinet'], ['room', 'Room']];
  const noise: [StudioControl, string][] = [['noise', 'Noise level'], ['brightness', 'Brightness'], ['tail', 'Noise tail']];
  const names = { pick: 'Guitar · pick', hammer: 'Piano · hammer', breath: 'Flute · breath', bow: 'Strings · bow' };
  const initial = (key: StudioControl) => key === 'brightness' || key === 'tail' ? 50 : 0;
  function update(key: StudioControl, value: number) { return { ...settings, [key]: value }; }
</script>

{#snippet knobs(list: [StudioControl, string][])}
  <div class="controls instrument">
    {#each list as [key, label]}
      <SoundKnob {label} value={settings[key] ?? initial(key)} defaultValue={initial(key)} min={0} max={100} unit="%"
        {disabled} onPreview={value => onPreview(update(key, value))}
        onChange={value => onChange(update(key, value))} />
    {/each}
  </div>
{/snippet}

<section aria-label={master ? 'Master processing' : 'Instrument processing'}>
  <header>
    <h3>{master ? 'Whole composition · playback and WAV' : 'Instrument effects · all sections'}</h3>
    <button {disabled} onclick={() => onChange(cleanMix)}>Reset effects</button>
  </header>
  <div class="models" role="group" aria-label="Analogue colour">
    {#each models as model}
      <button {disabled} aria-pressed={settings.model === model}
        class={settings.model === model ? 'primary' : ''}
        onclick={() => { if (model !== settings.model) onChange({ ...settings, model }); }}>
        {model === 'clean' ? 'Clean' : model === 'tape' ? 'Tape' : 'Amp'}
      </button>
    {/each}
  </div>
  <div class={master ? 'controls' : 'controls instrument'}>
    {#if volume !== undefined && onMaster}
    <SoundKnob label="Master" value={volume} defaultValue={70} min={0} max={MAX_VOLUME} unit="%" decibels
      {disabled} onPreview={onPreviewMaster} onChange={onMaster} />
    {/if}
    {#each controls as key}
      <SoundKnob label={key === 'drive' ? 'Drive' : key === 'blend' ? 'Blend' : 'Body'}
        value={settings[key]} defaultValue={cleanMix[key]} min={0} max={100} unit="%"
        disabled={disabled || (key !== 'body' && settings.model === 'clean')}
        onPreview={value => onPreview({ ...settings, [key]: value })}
        onChange={value => onChange({ ...settings, [key]: value })} />
    {/each}
  </div>
  <p>{settings.model === 'clean' ? 'Clean bypasses saturation.' : settings.model === 'tape'
    ? 'Tape softens peaks and gently rolls off the highs.' : 'Amp adds asymmetric saturation and a darker top end.'}
    Drive sets the saturation strength. Blend mixes it with the original signal.</p>
  <p>Body adds a hollow wooden resonance in parallel. Set it to 0% to bypass resonance. {master ? 'Master gain is relative to 100% before processing.' : 'The processed instrument feeds the master. Shared reverb, chorus and delay returns stay separate.'}</p>
  {#if master}
    <header class="sub"><h3>Recording</h3></header>
    {@render knobs(studio)}
    <p>Wow and Flutter vary tape speed. Crosstalk blends the stereo channels. Hiss follows the master level during playback and WAV recording.</p>
  {:else}
    {@render knobs(colour)}
    <p>Harmonics responds to louder passages. Cabinet rolls off the frequency extremes. Room adds short stereo reflections.</p>
    <header class="sub">
      <h3>Mechanical noise</h3>
      <select aria-label="Noise source" value={settings.profile ?? 'pick'} {disabled}
        onchange={event => onChange({ ...settings, profile: profiles[event.currentTarget.selectedIndex] })}>
        {#each profiles as profile}<option value={profile}>{names[profile]}</option>{/each}
      </select>
    </header>
    {@render knobs(noise)}
    <p>Raise Noise level to hear contact and friction. Brightness shifts the noise band. Noise tail sets how long each contact lasts.</p>
    <header class="sub">
      <h3>Performance variation</h3>
      <div class="choices">
        <button disabled={disabled || playing} aria-pressed={!feel} onclick={() => onFeel?.()}>Off</button>
        <button disabled={disabled || playing} onclick={() => onFeel?.({ ...natural })}>Natural</button>
      </div>
    </header>
    <p>{playing ? 'Pause playback to adjust note variation.' : 'Try Natural or turn any knob to set the range above and below each written value. Each performance repeats on export.'}</p>
    <div class="controls">
      {#each ranges as [key, label, unit]}
        <SoundKnob {label} {unit} min={0} max={feelLimits[key]} value={feel?.[key] ?? 0}
          step={key === 'start' ? .1 : 1} defaultValue={0} disabled={disabled || playing}
          onChange={value => onFeel?.({ ...(feel ?? straight), [key]: value })} />
      {/each}
    </div>
    <p>Sample start trims up to the selected amount of quiet lead-in only. Timing applies to sequenced notes. Use Off to clear all eight ranges.</p>
  {/if}
</section>
<style>
  section { background: #222; border: 1px solid #333; padding: 14px; min-width: 0; }
  header, .models { display: flex; align-items: center; gap: 6px; justify-content: space-between; flex-wrap: wrap; }
  h3 { font-weight: 500; font-size: 13px; margin: 0; }
  .sub { margin: 15px 0 12px; border-top: 1px solid #444; padding-top: 14px; }
  .choices { display: flex; gap: 5px; }
  .choices [aria-pressed=true] { border-color: var(--note-selected); }
  select { min-width: 0; max-width: 100%; }
  .models { margin: 14px 0; }
  .models button { flex: 1; }
  .controls { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; }
  .controls.instrument { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  p { color: #c6c6c6; font-size: 12px; line-height: 1.5; margin: 8px 0 0; }
  @media (max-width: 480px) { .controls, .controls.instrument { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
</style>
