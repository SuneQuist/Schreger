<script lang="ts">
  import { eqResponse, eqCompensation, type EqBand, type EqSettings } from '../core/processing';
  import { frequencyAt, frequencyPosition, spectrumColumn, type OutputMonitor } from '../audio/monitor';
  import { formatNumber } from '../ui/numbers';

  let { settings, monitor, disabled, selected = $bindable(0), onPreview, onChange }: {
    settings: EqSettings;
    monitor?: OutputMonitor;
    disabled: boolean;
    selected: number;
    onPreview: (value: EqSettings) => void;
    onChange: (value: EqSettings) => void;
  } = $props();

  let canvas!: HTMLCanvasElement;
  let plot!: HTMLDivElement;
  let drag = $state.raw<{ id: number; index: number; x: number; y: number; width: number; height: number; original: EqSettings; fine: boolean }>();
  let rate = $derived(monitor?.analyser.context.sampleRate ?? 48000);
  const ticks = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000];
  const x = (freq: number) => frequencyPosition(freq, 20, 20000) * 100;
  const y = (gain: number) => (18 - gain) / 36 * 100;
  const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
  const hasGain = (band: EqBand) => band.type === 'bell' || band.type.endsWith('shelf');

  // Use the worklet coefficients at the monitor's real sample rate. Include
  // exact band centres to keep very narrow notches visible at low zoom.
  let response = $derived.by(() => {
    const eq = { ...settings, enabled: true };
    const trim = eqCompensation(eq, rate);
    const points = Array.from({ length: 513 }, (_, i) => frequencyAt(i / 512, 20, 20000));
    points.push(...eq.bands.map(b => b.frequency));
    return points.sort((a,b) => a-b).map(hz => {
      const db = clamp(eqResponse(eq, hz, rate) + trim, -18, 18);
      return x(hz).toFixed(3) + ',' + y(db).toFixed(3);
    }).join(' ');
  });

  function down(event: PointerEvent, index: number) {
    if (disabled || drag || event.button !== 0) return;
    const target = event.currentTarget as HTMLButtonElement;
    event.preventDefault();
    target.focus({preventScroll:true});
    target.setPointerCapture(event.pointerId);
    selected = index;
    const { width, height } = plot.getBoundingClientRect();
    drag = { id: event.pointerId, index, x: event.clientX, y: event.clientY, width, height, original: settings, fine: event.shiftKey };
  }

  function adjust(eq: EqSettings, index: number, frequency: number, gain: number) {
    const band = eq.bands[index];
    const edited = { ...band, frequency: clamp(Math.round(frequency), 20, 20000),
      gain: hasGain(band) ? clamp(Math.round(gain * 10) / 10, -18, 18) : band.gain };
    return { ...eq, bands: eq.bands.map((b, i) => index === i ? edited : b) };
  }

  function move(event: PointerEvent) {
    if (!drag || drag.id !== event.pointerId || disabled) return;
    const band = drag.original.bands[drag.index];
    const scale = drag.fine ? .15 : 1;
    const dx = (event.clientX - drag.x) / drag.width * scale;
    const dy = (event.clientY - drag.y) / drag.height * scale;
    onPreview(adjust(drag.original, drag.index, band.frequency * 1000 ** dx, band.gain - dy * 36));
  }

  function finish(id: number, cancel = false) {
    if (!drag || id !== drag.id) return;
    const { original, index } = drag;
    drag = undefined;
    const before = original.bands[index], after = settings.bands[index];
    if (cancel || disabled || before.frequency === after.frequency && before.gain === after.gain)
      onPreview(original);
    else onChange(settings);
  }

  function key(event: KeyboardEvent, index: number) {
    if (drag && event.key === 'Escape') {
      event.preventDefault();
      finish(drag.id, true);
      return;
    }
    if (drag || disabled || !['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    const band = settings.bands[index];
    const horizontal = Number(event.key === 'ArrowRight') - Number(event.key === 'ArrowLeft');
    const vertical = Number(event.key === 'ArrowUp') - Number(event.key === 'ArrowDown');
    const f = band.frequency + horizontal * (event.shiftKey ? 1 : Math.max(1, band.frequency * .035));
    if (vertical && !hasGain(band)) return;
    onChange(adjust(settings, index, f, band.gain + vertical * (event.shiftKey ? .1 : .5)));
  }

  $effect(() => {
    const analyser = monitor?.analyser;
    const surface = canvas;
    const ctx = surface?.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0,0,surface.width,surface.height);
    if (!analyser) return;
    const bins = new Float32Array(analyser.frequencyBinCount);
    const timer = window.setInterval(() => {
      if (document.hidden || !surface.clientWidth) return;
      analyser.getFloatFrequencyData(bins);
      const w = surface.clientWidth, h = surface.clientHeight;
      if (surface.width !== w || surface.height !== h) {
        surface.width = w;
        surface.height = h;
      }
      ctx.clearRect(0,0,w,h);
      ctx.fillStyle = '#52728c8c';
      const count = Math.ceil(w / 3);
      for (let i = 0; i < count; i++) {
        const db = spectrumColumn(bins, analyser.context.sampleRate, analyser.fftSize,
          frequencyAt(i / count, 20, 20000), frequencyAt((i+1) / count, 20, 20000));
        const top = clamp(-db / 90, 0, 1) * h;
        ctx.fillRect(3 * i, top, 2, h - top);
      }
    }, 75);
    return () => clearInterval(timer);
  });
</script>

<div class="graph" role="group" aria-label="EQ response and output spectrum" data-dragging={!!drag}>
  <div class="plot" bind:this={plot}>
    <canvas aria-hidden="true" bind:this={canvas}></canvas>
    {#each [18, 12, 6, 0, -6, -12, -18] as gain}
      <div class={gain === 0 ? 'line zero' : 'line'} style:top={y(gain) + '%'}><span>{gain > 0 ? '+' : ''}{gain}</span></div>
    {/each}
    {#each ticks as freq}
      <div class="freq" style:left={x(freq) + '%'}><span>{freq < 1000 ? freq : freq/1000 + 'k'}</span></div>
    {/each}
    <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      <polyline points={response} vector-effect="non-scaling-stroke" fill="none" stroke={settings.enabled ? '#9cdedb' : '#888'}
        stroke-width="2" stroke-dasharray={settings.enabled ? undefined : '5 4'} />
    </svg>
    {#each settings.bands as band, i}
      <button class="point" data-active={selected === i} data-off={!band.enabled} aria-pressed={selected === i}
        style:left={x(band.frequency) + '%'} style:top={y(hasGain(band) ? band.gain : 0) + '%'}
        aria-label={'EQ point ' + (i+1)}
        title={'Band ' + (i+1) + ' · ' + formatNumber(band.frequency) + ' Hz' + (hasGain(band) ? ' · ' + formatNumber(band.gain) + ' dB' : '')}
        {disabled} onclick={() => selected = i} onkeydown={e => key(e, i)}
        onpointerdown={e => down(e, i)} onpointermove={move} onpointerup={e => finish(e.pointerId)}
        onpointercancel={e => finish(e.pointerId,true)} onlostpointercapture={e => finish(e.pointerId,true)}>
        <span>{i+1}</span>
      </button>
    {/each}
  </div>
</div>

<style>
  .graph { padding:18px 26px 30px 44px; background:#101416; border:1px solid #404547; border-radius:3px; }
  .plot { position:relative; height:clamp(150px, 24vh, 220px); user-select:none; }
  canvas, svg { position:absolute; inset:0; width:100%; height:100%; pointer-events:none; }
  .line, .freq { position:absolute; pointer-events:none; color:#b6bcc2; font-size:11px; }
  .line { width:100%; border-top:1px solid #ffffff19; }
  .line.zero { border-color:#ffffff57; }
  .line span { position:absolute; right:calc(100% + 13px); transform:translateY(-55%); }
  .freq { height:100%; border-left:1px solid #ffffff19; }
  .freq span { position:absolute; top:calc(100% + 10px); transform:translateX(-50%); }
  .point { position:absolute; transform:translate(-50%, -50%); border:none; background:none; padding:0; width:32px; height:32px;
    touch-action:none; cursor:move; border-radius:50%; display:grid; place-items:center; }
  .point span { color:#b8f5f0; border:1px solid #86cece; font-size:11px; line-height:19px; width:21px; border-radius:50%; background:#1b3c44; }
  .point:hover:not(:disabled) { background:#80d2e224; }
  .point[data-active=true] { z-index:1; }
  .point[data-active=true] span { color:#111; background:#9de4d9; box-shadow:0 0 0 3px #79e0e02e; }
  .point[data-off=true] span { background:#282828; border-color:#888; color:#c2c2c2; }
  @media(max-width:480px) { .freq:nth-of-type(even):not(:last-of-type) span { display:none; } .graph { padding-right:21px; } }
</style>
