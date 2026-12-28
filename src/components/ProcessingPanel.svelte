<script lang="ts">
  import type { OutputMonitor } from '../audio/monitor';
  import { FAMILIES, familyMix, type Family } from '../core/families';
  import { cleanMix, type MixEffects } from '../core/mix';
  import {
    FILTER_TYPES, defaultProcessing, eqCompensation, slapCompressor, slapEq,
    type EqBand, type EqSettings, type CompressorSettings, type FilterType,
    type LimiterSettings, type MeterReading, type ProcessingSettings
  } from '../core/processing';
  import { formatNumber, readDisplayedNumber } from '../ui/numbers';
  import { soundHelp } from '../ui/sound-help';
  import EqGraph from './EqGraph.svelte';
  import AdvancedControls from './AdvancedControls.svelte';
  import SoundKnob from './SoundKnob.svelte';

  let { settings = cleanMix, master = false, family, mode, disabled, monitor, reading, onPreview, onChange }: {
    settings?: MixEffects;
    master?: boolean;
    family?: Family;
    mode: 'eq' | 'compressor' | 'limiter';
    disabled: boolean;
    monitor?: OutputMonitor;
    reading?: MeterReading;
    onPreview: (value: MixEffects) => void;
    onChange: (value: MixEffects) => void;
  } = $props();

  const id = $props.id();
  type Knob<Key> = [key: Key, label: string, min: number, max: number, step: number, unit: string];
  const compressorControls: Knob<Exclude<keyof CompressorSettings, 'enabled' | 'autoMakeup'>>[] = [
    ['threshold', 'Threshold', -60, 0, .1, ' dBFS'], ['ratio', 'Ratio', 1, 30, .1, ':1'],
    ['attack', 'Attack', .1, 200, .1, ' ms'], ['release', 'Release', 5, 2000, 1, ' ms'],
    ['knee', 'Knee', 0, 30, .1, ' dB'], ['makeup', 'Makeup', -18, 24, .1, ' dB'],
    ['mix', 'Wet mix', 0, 100, 1, '%'], ['sidechain', 'Sidechain HP', 0, 1000, 1, ' Hz']
  ];
  const limiterControls: Knob<Exclude<keyof LimiterSettings, 'enabled' | 'truePeak'>>[] = [
    ['input', 'Input gain', -24, 24, .1, ' dB'], ['threshold', 'Threshold', -30, 0, .1, ' dB'],
    ['ceiling', 'Ceiling', -18, 0, .1, ' dB'], ['lookahead', 'Lookahead', 0, 20, .1, ' ms'],
    ['release', 'Release', 5, 2000, 1, ' ms']
  ];
  const bandControls: Knob<'frequency' | 'gain' | 'q'>[] = [
    ['frequency', 'Frequency', 20, 20000, 1, 'Hz'], ['gain', 'Gain', -18, 18, .1, 'dB'], ['q', 'Q', .1, 18, .01, '']
  ];
  const types: Record<FilterType, string> = {
    highpass: 'High-pass', lowshelf: 'Low shelf', bell: 'Bell', notch: 'Notch', highshelf: 'High shelf', lowpass: 'Low-pass'
  };
  const limiterDefaults = defaultProcessing(true).limiter!;
  let defaults = $derived(defaultProcessing(master));
  let current = $derived(settings.processing ?? defaults);
  let draft = $state.raw<EqSettings>();
  let selected = $state(0);
  let eq = $derived(draft ?? current.eq);
  let band = $derived(eq.bands[selected]);
  let compressor = $derived(current.compressor);
  let limiter = $derived(current.limiter ?? limiterDefaults);
  let enabled = $derived(mode === 'eq' ? eq.enabled : mode === 'compressor' ? compressor.enabled : limiter.enabled);
  let title = $derived(mode === 'eq' ? 'Parametric EQ' : mode === 'compressor' ? 'Compressor' : 'Limiter');
  let recommendation = $derived(!master && family && mode !== 'limiter' ? familyMix(family) : undefined);
  let familyLabel = $derived(FAMILIES.find(item => item.id === family)?.label);

  function update(partial: Partial<ProcessingSettings>, preview = false) {
    const next = { ...settings, processing: { ...current, ...partial } };
    if (preview) onPreview(next);
    else onChange(next);
  }

  function enable(value: boolean) {
    if (mode === 'eq') update({ eq: { ...eq, enabled: value } });
    else if (mode === 'compressor') update({ compressor: { ...compressor, enabled: value } });
    else update({ limiter: { ...limiter, enabled: value } });
  }

  function editBand(change: Partial<EqBand>) {
    update({ eq: { ...eq, bands: eq.bands.map((b, i) => i === selected ? { ...b, ...change } : b) } });
  }

  function applyRecommendation() {
    if (!recommendation || disabled) return;
    if (mode === 'eq') update({ eq: recommendation.eq });
    else if (mode === 'compressor') update({ compressor: recommendation.compressor });
  }

  function reset() {
    if (mode === 'eq') update({ eq: defaults.eq });
    else if (mode === 'compressor') update({ compressor: defaults.compressor });
    else update({ limiter: limiterDefaults });
  }

  // The graph and the audio follow the pointer together. One gesture produces
  // one history entry, even when the response crosses many frequency bins.
  function previewCurve(value: EqSettings) {
    draft = value === current.eq ? undefined : value;
    update({ eq: value }, true);
  }
  function commitCurve(value: EqSettings) {
    draft = undefined;
    update({ eq: value });
  }
</script>

{#snippet meter(label: string, db?: number, reduction = false)}
  <div class="level" data-reduction={reduction}>
    <span>{label}</span>
    <div class="meter-track" aria-hidden="true">
      <i style:width={Math.max(0, Math.min(100, reduction ? (db ?? 0) * 100 / 24 : (60 + (db ?? -60)) * 100 / 60)) + '%'}></i>
    </div>
    <span>{db === undefined ? '—' : (Number.isFinite(db) ? db.toFixed(1) : '−∞') + (reduction ? ' dB' : ' dBFS')}</span>
  </div>
{/snippet}

<section aria-label={(master ? 'Master ' : 'Instrument ') + title}>
  <header>
    <label class="power">
      <input type="checkbox" aria-label={'Enable ' + (mode === 'eq' ? 'EQ' : mode)} checked={enabled} {disabled}
        onchange={event => enable(event.currentTarget.checked)} />
      {title} <small>{enabled ? 'On' : 'Bypassed'}</small>
    </label>
    {#if mode !== 'limiter'}
      <button {disabled} title={'Apply the experimental slap bass ' + title + ' preset'}
        onclick={() => update(mode === 'eq' ? { eq: slapEq() } : { compressor: slapCompressor() })}>Slap bass</button>
    {/if}
    <button {disabled} onclick={reset}>Reset {mode === 'eq' ? 'EQ' : mode}</button>
  </header>
  <p>{master ? 'Whole composition' : 'This instrument'} · {mode==='eq'?'Shapes selected frequencies.':mode==='compressor'?'Evens out loud passages.':'Catches peaks before output.'} {enabled?'Live edits affect the current sound.':'Enable to hear your settings.'}</p>
  {#if recommendation}
    <div class="recommendation">
      <button {disabled} onclick={applyRecommendation}>Apply {family === 'other' ? 'gentle' : familyLabel} {mode === 'eq' ? 'EQ' : 'compressor'}</button>
      <p>{recommendation.hint}</p>
    </div>
  {/if}

  {#if mode === 'eq'}
    <EqGraph {monitor} {disabled} settings={eq} bind:selected onPreview={previewCurve} onChange={commitCurve} />
    <div class="bands" role="group" aria-label="Select EQ band">
      {#each eq.bands as filter, index}
        <button aria-pressed={selected === index} aria-label={'Band ' + (index + 1)}
          data-off={!filter.enabled} title={types[filter.type] + (filter.enabled ? '' : ' · bypassed')}
          onclick={() => selected = index}>
          <b>{index + 1}</b> {filter.frequency >= 1000 ? formatNumber(filter.frequency / 1000) + 'k' : formatNumber(filter.frequency)}
        </button>
      {/each}
    </div>
    <div class="parameters bands-edit">
      <label><input type="checkbox" aria-label={'Band '+(selected+1)+' on'} aria-describedby={id+'-toggle'} {disabled} checked={band.enabled}
        onchange={event => editBand({ enabled: event.currentTarget.checked })} /> Band {selected + 1} on<small id={id+'-toggle'}>Toggles only this band.</small></label>
      <label>Filter
        <select aria-label="Filter" aria-describedby={id+'-type'} value={band.type} {disabled} onchange={event => editBand({ type: event.currentTarget.value as FilterType })}>
          {#each FILTER_TYPES as filter}<option value={filter}>{types[filter]}</option>{/each}
        </select>
        <small id={id+'-type'}>Chooses the shape of the boost or cut.</small>
      </label>
      {#each bandControls as [key, label, min, max, step, unit]}
        <label>{label}
          <input type="number" aria-label={label} aria-describedby={id+key} {min} {max} {step} value={formatNumber(band[key])}
            disabled={disabled || (key === 'gain' && !(band.type === 'bell' || band.type.endsWith('shelf')))}
            onkeydown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}
            onchange={event => {
              const value = readDisplayedNumber(event.currentTarget, band[key]);
              if (value !== band[key]) editBand({ [key]: value });
            }} />{unit}
          <small id={id+key}>{soundHelp(label)}</small>
        </label>
      {/each}
    </div>
    <label><input type="checkbox" aria-label="Automatic gain compensation" {disabled} checked={eq.autoGain}
      onchange={event => update({ eq: { ...eq, autoGain: event.currentTarget.checked } })} />
      Automatic gain compensation
      {#if eq.autoGain}<small>{formatNumber(eqCompensation(eq, monitor?.analyser.context.sampleRate))} dB</small>{/if}
    </label>
    <p>Automatic gain reduces level changes from EQ. Drag a point or use arrow keys to change frequency and gain. Hold Shift for finer changes.</p>
  {:else}
    <div class="levels">
      {@render meter('Input', mode === 'limiter' ? reading?.limiterInput : reading?.compressorInput)}
      {@render meter('Output', mode === 'limiter' ? reading?.outputPeak : reading?.compressorOutput)}
      {@render meter('Reduction', mode === 'limiter' ? reading?.limiterReduction : reading?.compressorReduction, true)}
    </div>
    {#if mode === 'compressor'}
      {#snippet compression(advanced:boolean)}
        <div class="controls">
          {#each compressorControls.filter(([key])=>['knee','makeup','mix','sidechain'].includes(key)===advanced) as [key, label, min, max, step, unit]}
            <SoundKnob {label} {min} {max} {step} {unit} {disabled}
              help={key==='attack'?'Sets how quickly loud sounds are turned down.':key==='release'?'Sets how slowly the level recovers.':undefined}
              value={compressor[key]} defaultValue={defaults.compressor[key]}
              onPreview={value => update({ compressor: { ...compressor, [key]: value } }, true)}
              onChange={value => update({ compressor: { ...compressor, [key]: value } })} />
          {/each}
        </div>
      {/snippet}
      {@render compression(false)}
      <AdvancedControls label="Advanced compression">
        {@render compression(true)}
        <label><input type="checkbox" {disabled} checked={compressor.autoMakeup}
          onchange={event => update({ compressor: { ...compressor, autoMakeup: event.currentTarget.checked } })} /> Automatic makeup gain</label>
        <p>Automatic makeup restores some of the level lost to compression.</p>
      </AdvancedControls>
    {:else}
      {#snippet limiting(advanced:boolean)}
        <div class="controls">
          {#each limiterControls.filter(([key])=>['lookahead','release'].includes(key)===advanced) as [key, label, min, max, step, unit]}
            <SoundKnob {label} {min} {max} {step} {unit} {disabled}
              help={key==='release'?'Sets how slowly the level returns after a peak.':key==='threshold'?'Lower values push more of the mix towards the ceiling.':undefined}
              value={limiter[key]} defaultValue={limiterDefaults[key]}
              onPreview={value => update({ limiter: { ...limiter, [key]: value } }, true)}
              onChange={value => update({ limiter: { ...limiter, [key]: value } })} />
          {/each}
        </div>
      {/snippet}
      {@render limiting(false)}
      <span class="clip" data-clip={!!reading?.clipping}>{reading?.clipping ? 'CLIP' : reading ? 'No clipping' : 'No signal'}</span>
      <AdvancedControls label="Advanced limiting">
        {@render limiting(true)}
        <div class="parameters">
          <label><input type="checkbox" {disabled} checked={limiter.truePeak}
            onchange={event => update({ limiter: { ...limiter, truePeak: event.currentTarget.checked } })} /> True-peak limiting</label>
        </div>
        <p>True-peak mode estimates peaks between samples to help prevent clipping.</p>
      </AdvancedControls>
    {/if}
  {/if}
</section>

<style>
  section { min-width:0; display:grid; grid-template-columns:minmax(0, 1fr); gap:10px; padding:12px; background:#1b1b1b; border:1px solid #333; font-size:13px; }
  header, .parameters, label { display:flex; flex-wrap:wrap; align-items:center; gap:7px; }
  .recommendation { display:flex; flex-wrap:wrap; gap:7px 12px; align-items:center; }
  .recommendation p { flex:1 1 240px; }
  .recommendation button { max-width:100%; white-space:normal; }
  .parameters { gap:8px 18px; }
  .bands-edit { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(150px,100%),1fr)); align-items:start; }
  .bands-edit label { column-gap:4px; }
  .bands-edit small { flex:1 0 100%; }
  .bands-edit select { max-width:100%; min-width:0; }
  .power { margin-right:auto; font-size:15px; font-weight:600; }
  small, p { color:#bcbcbc; font-size:12px; line-height:1.45; font-weight:400; margin:0; }
  input[type=checkbox] { margin:0; accent-color:var(--primary); }
  input[type=number] { width:66px; font-variant-numeric:tabular-nums; }
  .bands { display:grid; grid-template-columns:repeat(6, minmax(0, 1fr)); gap:4px; }
  .bands button { font-size:12px; padding-inline:1px; }
  .bands b { margin-right:4px; }
  .bands button[aria-pressed=true] { border-color:#78bbce; background:#243843; }
  .bands button[data-off=true] { color:#aaa; text-decoration:line-through; }
  .controls { display:grid; grid-template-columns:repeat(auto-fit, minmax(min(115px,100%), 1fr)); gap:12px 10px; padding:5px 0 14px; }
  .levels { padding:8px; background:#101010; display:grid; gap:6px; font-size:12px; }
  .level { display:grid; grid-template-columns:70px minmax(0, 1fr) 78px; align-items:center; gap:5px; color:#dedede; }
  .level span:last-child { text-align:right; font-variant-numeric:tabular-nums; }
  .meter-track { height:6px; background:#333; overflow:hidden; }
  .meter-track i { display:block; height:100%; background:#89cfc4; }
  .level[data-reduction=true] i { margin-left:auto; background:#e4b173; }
  .clip { font-variant-numeric:tabular-nums; margin-left:auto; padding:3px 8px; background:#292929; border:1px solid #444; }
  .clip[data-clip=true] { background:#983939; }
  @media(max-width:550px) {
    section { padding:8px; }
    .bands { grid-template-columns:repeat(3, minmax(0, 1fr)); }
    .bands button { min-height:34px; }
    .recommendation button { min-height:36px; }
    .power { width:100%; }
  }
</style>
