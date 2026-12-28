<script lang="ts">
  import type { MeterReading } from '../core/processing';
  import { formatNumber, readDisplayedNumber } from '../ui/numbers';
  import type { OutputMonitor } from '../audio/monitor';
  import {
    MIN_DISPLAY_HZ, MAX_DISPLAY_HZ, SPECTRUM_FLOOR_DB,
    frequencyAt, frequencyPosition, rmsDecibels, spectrumColumn, strongestPeak
  } from '../audio/monitor';

  let { monitor, master = false, status = '', reading }: { master?: boolean; reading?: MeterReading; monitor?: OutputMonitor; status?: string } = $props();
  let mode = $state<'spectrum' | 'waveform' | 'harmonics'>('spectrum');
  export function showView(view: typeof mode) {
    mode = view;
  }
  let fundamental = $state(41.2);

  const metering = [
    ['peak', 'Peak', 'dBFS'], ['truePeak', 'True peak', 'dBTP'],
    ['momentary', 'Momentary', 'LUFS'], ['shortTerm', 'Short-term', 'LUFS'], ['integrated', 'Integrated', 'LUFS'],
    ['compressorReduction', 'Compressor reduction', 'dB'], ['limiterReduction', 'Limiter reduction', 'dB']
  ] as const;
  function levelText(value: number | undefined, unit: string) {
    return value === undefined ? '—' : (Number.isFinite(value) ? value.toFixed(1) : '−∞') + ' ' + unit;
  }
  let canvas = $state<HTMLCanvasElement>();
  let peak = $state<number | null>(null);
  let level = $state<number | null>(null);

  function drawAxes(context: CanvasRenderingContext2D, width: number, height: number, left: number, right: number, top: number, bottom: number) {
    context.fillStyle = '#0c0c0c';
    context.fillRect(0, 0, width, height);
    context.strokeStyle = '#303030';
    context.fillStyle = '#b0b0b0';
    context.font = '11px Roboto, sans-serif';
    context.lineWidth = 1;

    return { width: Math.max(1, right - left), height: Math.max(1, bottom - top) };
  }

  function drawSpectrum(context: CanvasRenderingContext2D, width: number, height: number, bins: Float32Array, sampleRate: number, fftSize: number) {
    const left = 44;
    const right = width - 18;
    const top = 12;
    const bottom = height - 23;
    const plot = drawAxes(context, width, height, left, right, top, bottom);
    const maximum = Math.min(MAX_DISPLAY_HZ, sampleRate / 2);

    context.textAlign = 'right';

    for (const db of [0, -30, -60, -90]) {
      const y = top + (-db / -SPECTRUM_FLOOR_DB) * plot.height;

      context.beginPath();
      context.moveTo(left, y);
      context.lineTo(right, y);
      context.stroke();
      context.fillText(`${db}`, left - 6, y + 3);
    }

    const ticks = width < 440 ? [20, 100, 1000, 10000] : [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000];

    context.textAlign = 'center';

    for (const hz of ticks) {
      if (hz > maximum)
        continue;

      const x = left + frequencyPosition(hz, MIN_DISPLAY_HZ, maximum) * plot.width;

      context.beginPath();
      context.moveTo(x, top);
      context.lineTo(x, bottom);
      context.stroke();
      context.fillText(hz >= 1000 ? `${hz / 1000}k` : String(hz), x, height - 7);
    }

    const columns = Math.max(1, Math.floor(plot.width / 2));
    const columnWidth = plot.width / columns;

    context.fillStyle = '#c1c1c1';

    for (let column = 0; column < columns; column++) {
      const start = frequencyAt(column / columns, MIN_DISPLAY_HZ, maximum);
      const end = frequencyAt((column + 1) / columns, MIN_DISPLAY_HZ, maximum);
      const db = spectrumColumn(bins, sampleRate, fftSize, start, end);
      const bar = Math.max(0, (db - SPECTRUM_FLOOR_DB) / -SPECTRUM_FLOOR_DB) * plot.height;

      context.fillRect(left + column * columnWidth, bottom - bar, Math.max(1, columnWidth - .8), bar);
    }
  }

  // A fixed reference keeps the series stable on chords and bass notes
  // where the loudest partial can be an octave above the fundamental.
  function drawHarmonics(context: CanvasRenderingContext2D, width: number, height: number, bins: Float32Array, sampleRate: number, fftSize: number) {
    const left = 44, right = width - 18, top = 12, bottom = height - 23;
    const plot = drawAxes(context, width, height, left, right, top, bottom);
    const count = Math.min(20, Math.floor(sampleRate / (2 * fundamental)));
    const step = plot.width / Math.max(1, count);
    context.textAlign = 'right';
    for (const db of [0, -30, -60, -90]) {
      const y = top + db / SPECTRUM_FLOOR_DB * plot.height;
      context.beginPath();
      context.moveTo(left, y);
      context.lineTo(right, y);
      context.stroke();
      context.fillText(String(db), left - 6, y + 3);
    }
    context.textAlign = 'center';
    for (let n = 1; n <= count; n++) {
      const hz = n * fundamental;
      const radius = Math.min(fundamental * .4, Math.max(sampleRate / fftSize, hz * .01));
      const db = spectrumColumn(bins, sampleRate, fftSize, hz - radius, hz + radius);
      const h = (1 - db / SPECTRUM_FLOOR_DB) * plot.height;
      const x = left + (n - .5) * step;
      const w = Math.min(44, step * .7);
      context.fillStyle = n === 1 ? '#9cdedb' : '#c1c1c1';
      context.fillRect(x - w / 2, bottom - h, w, h);
      if (step > 18 || n % 2 === 1)
        context.fillText(String(n), x, height - 7);
    }
  }

  function drawWaveform(context: CanvasRenderingContext2D, width: number, height: number, samples: Float32Array, sampleRate: number) {
    const left = 44;
    const right = width - 18;
    const top = 12;
    const bottom = height - 23;
    const plot = drawAxes(context, width, height, left, right, top, bottom);
    const center = top + plot.height / 2;

    context.textAlign = 'right';

    for (const amplitude of [1, 0, -1]) {
      const y = center - amplitude * plot.height / 2;

      context.beginPath();
      context.moveTo(left, y);
      context.lineTo(right, y);
      context.stroke();
      context.fillText(String(amplitude), left - 6, y + 3);
    }

    // Display the latest FFT window in milliseconds. Use a min/max envelope
    // rather than dropping samples when there are more samples than pixels.
    const columns = Math.max(1, Math.floor(plot.width));

    context.strokeStyle = '#c1c1c1';
    context.beginPath();

    for (let column = 0; column < columns; column++) {
      const start = Math.floor(column * samples.length / columns);
      const end = Math.max(start + 1, Math.floor((column + 1) * samples.length / columns));
      let low = 1;
      let high = -1;

      for (let index = start; index < Math.min(end, samples.length); index++) {
        low = Math.min(low, samples[index]);
        high = Math.max(high, samples[index]);
      }

      const x = left + column * plot.width / columns;
      const scale = plot.height / 2;
      context.moveTo(x, center - Math.max(-1, Math.min(1, high)) * scale);
      context.lineTo(x, center - Math.max(-1, Math.min(1, low)) * scale);
    }

    context.stroke();
    context.textAlign = 'center';
    context.fillText('0', left, height - 7);
    context.fillText(`${(samples.length / sampleRate * 500).toFixed(0)}`, left + plot.width / 2, height - 7);
    context.fillText(`${(samples.length / sampleRate * 1000).toFixed(0)} ms`, right - 5, height - 7);
  }

  $effect(() => {
    const analyser = monitor?.analyser;
    const display = mode;
    if (!canvas)
      return;

    const surface: HTMLCanvasElement = canvas;
    const context = surface.getContext('2d');

    if (!context)
      return;

    const fftSize = analyser?.fftSize ?? 8192;
    const sampleRate = analyser?.context.sampleRate ?? 48000;
    const bins = new Float32Array(fftSize / 2);
    const samples = new Float32Array(fftSize);
    bins.fill(-Infinity);

    let frame = 0;
    let lastReadout = -Infinity;
    let lastDraw = -Infinity;

    function draw(time: number) {
      if (!context)
        return;

      // Audio synthesis takes priority over decorative analysis, particularly
      // while a second isolated SoundFont worklet is providing this display.
      if (!document.hidden && time - lastDraw >= 1000 / 20) {
        lastDraw = time;
        const width = Math.max(1, surface.clientWidth);
        const height = Math.max(1, surface.clientHeight);
        const ratio = Math.min(2, window.devicePixelRatio || 1);
        const pixelWidth = Math.round(width * ratio);
        const pixelHeight = Math.round(height * ratio);

        if (surface.width !== pixelWidth || surface.height !== pixelHeight) {
          surface.width = pixelWidth;
          surface.height = pixelHeight;
        }

        context.setTransform(ratio, 0, 0, ratio, 0, 0);
        const updateReadout = time - lastReadout >= 150;
        if (display === 'spectrum' || updateReadout || display === 'harmonics')
          analyser?.getFloatFrequencyData(bins);
        if (display === 'waveform' || updateReadout)
          analyser?.getFloatTimeDomainData(samples);

        if (display === 'spectrum')
          drawSpectrum(context, width, height, bins, sampleRate, fftSize);
        else if (display === 'harmonics')
          drawHarmonics(context, width, height, bins, sampleRate, fftSize);
        else
          drawWaveform(context, width, height, samples, sampleRate);

        if (updateReadout) {
          lastReadout = time;
          const rms = rmsDecibels(samples);

          level = Number.isFinite(rms) && rms > -90 ? rms : null;
          peak = level === null ? null : strongestPeak(bins, sampleRate, fftSize)?.hz ?? null;
        }
      }

      frame = requestAnimationFrame(draw);
    }

    frame = requestAnimationFrame(draw);

    return () => cancelAnimationFrame(frame);
  });
</script>

<section class="analyzer" aria-label="Live output analyzer">
  <div class="analyzer-heading">
    <div class="analyzer-switch" role="group" aria-label="Analyzer display">
      <button aria-pressed={mode === 'spectrum'} onclick={() => mode = 'spectrum'}>Spectrum</button>
      <button aria-pressed={mode === 'waveform'} onclick={() => mode = 'waveform'}>Waveform</button>
      <button aria-pressed={mode === 'harmonics'} onclick={() => mode = 'harmonics'}>Harmonics</button>
    </div>
    <span class="analyzer-source">{master ? 'Master output ·' : 'Selected instrument ·'} {mode === 'spectrum' ? 'Hz / dBFS' : mode === 'harmonics' ? 'Partial / dBFS' : 'ms / amplitude'}</span>
  </div>
  {#if mode === 'harmonics'}
    <div class="reference">
      <label>Fundamental <input aria-label="Harmonic reference" type="number" min="20" max="5000" step=".01"
        value={formatNumber(fundamental)} onkeydown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}
        onchange={e => fundamental = readDisplayedNumber(e.currentTarget, fundamental)} /> Hz</label>
      <button disabled={peak === null || peak > 5000} onclick={() => { if (peak) fundamental = Math.max(20, peak); }}>Use peak</button>
      <small>Bars show energy near each multiple of the reference. The strongest component can be an overtone.</small>
    </div>
  {/if}
  <canvas bind:this={canvas} aria-hidden="true"></canvas>
  <div class="analyzer-readouts">
    <span>Strongest component <output>{peak === null ? '—' : `${peak.toFixed(1)} Hz`}</output></span>
    <span>RMS <output>{levelText(reading?.rms ?? level ?? undefined, 'dBFS')}</output></span>
  </div>
  <div class="loudness" aria-label="Live loudness and gain reduction" role="group">
    {#each metering as [key, title, unit]}
      {#if key !== 'limiterReduction' || master}
        <div data-clip={key === 'peak' && reading?.clipping}>{title}
          <span>{levelText(reading?.[key], unit)}</span>
        </div>
      {/if}
    {/each}
  </div>
  <small class="analyzer-status" role="status">{status || (monitor ? master ? 'Master output after effects and compression. RMS shows the measured signal level.' : 'Selected instrument before master effects and compression.' : 'Enable audio to see the live signal.')}</small>
</section>

<style>
  .analyzer { background: #101010; border: 1px solid #333; padding: 10px; display: flex; flex-direction: column; gap: 8px; min-width: 0; }
  .analyzer-heading, .analyzer-readouts { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; }
  .analyzer-switch { display: flex; flex-wrap:wrap; gap: 3px; }
  .reference { display:flex; flex-wrap:wrap; gap:8px; align-items:center; font-size:12px; }
  .reference input[type=number] { width:80px; }
  .reference small { flex:1 1 200px; }
  .loudness { display:grid; grid-template-columns:repeat(auto-fit, minmax(125px, 1fr)); gap:3px; font-size:12px; color:#bcbcbc; }
  .loudness div { background:#202020; padding:6px; }
  .loudness span { display:block; font-size:14px; margin-top:3px; font-variant-numeric:tabular-nums; color:#f9f9f9; }
  .loudness div[data-clip=true] { background:#903737; color:white; }
  @media(max-width:560px) {
    .analyzer-switch { width:100%; }
    .analyzer-switch button { font-size:13px; padding:4px; min-height:36px; flex:auto; }
  }
  .analyzer-source, .analyzer-readouts, small { color: #bcbcbc; font-size: 12px; font-weight: 400; }
  output { margin-left: 5px; font-variant-numeric: tabular-nums; color: #f9f9f9; }
  canvas { display: block; width: 100%; height: clamp(110px, 23vh, 220px); background: #0c0c0c; }
  .analyzer-status { min-height: 2.8em; line-height: 1.4; overflow-wrap: anywhere; }
  button[aria-pressed=true] { background: var(--primary); border-color: var(--primary); color: var(--primary-text); }
</style>
