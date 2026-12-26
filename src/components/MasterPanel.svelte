<script lang="ts">
  import { cleanMix, MAX_VOLUME, type MixEffects } from '../core/mix';
  import SoundKnob from './SoundKnob.svelte';

  let { settings = cleanMix, volume, disabled, onMaster, onPreview, onChange, onPreviewMaster }: {
    settings?: MixEffects;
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
</script>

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
</section>
<style>
  section { background: #222; border: 1px solid #333; padding: 14px; min-width: 0; }
  header, .models { display: flex; align-items: center; gap: 6px; justify-content: space-between; flex-wrap: wrap; }
  h3 { font-weight: 500; font-size: 13px; margin: 0; }
  .models { margin: 14px 0; }
  .models button { flex: 1; }
  .controls { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; }
  .controls.instrument { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  p { color: #c6c6c6; font-size: 12px; line-height: 1.5; margin: 8px 0 0; }
  @media (max-width: 480px) { .controls { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
</style>
