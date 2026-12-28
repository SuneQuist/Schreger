<script lang="ts">
  import {
    auditionGain, inspectStage, inspectionWindows, partialCount, powerDb, prepareAudition,
    stageEvolution, stageTiming, type InspectionReading, type InspectionStage
  } from '../audio/inspection-analysis';
  import { formatNumber as fmt, readInteger, readPreciseNumber } from '../ui/numbers';

  let { stages, pitchHz, onlisten, onstop, disabled = false }: {
    stages: InspectionStage[];
    pitchHz: number;
    onlisten: (audio: AudioBuffer) => void;
    onstop: () => void;
    disabled?: boolean;
  } = $props();

  const colors = ['#89d9ca', '#ebbd7a'];
  let selected = $state('');
  let overlay = $state('previous');
  let align = $state(true);
  let match = $state(true);
  let windowName = $state('Whole note');
  let customFrom = $state(0);
  let customTo = $state(100);
  let pitchOverride = $state<number>();
  let order = $state(1);
  let lowHz = $state(1000);
  let highHz = $state(5000);
  let showMap = $state(false);
  let cursor = $state(0);
  let canvas = $state<HTMLCanvasElement>();

  const pitch = $derived(pitchOverride ?? (pitchHz > 0 ? pitchHz : 440));
  const index = $derived.by(() => {
    const found = stages.findIndex(stage => stage.name === selected);
    return found >= 0 ? found : stages.length - 1;
  });
  const second = $derived.by(() => {
    if (overlay === 'none') return 'none';
    if (stages.some((stage, i) => stage.name === overlay && i !== index)) return overlay;
    return index > 0 ? 'previous' : 'none';
  });
  const compared = $derived.by(() => {
    if (index < 0) return [];
    const other = second === 'previous' ? stages[index - 1] : stages.find(stage => stage.name === second);
    return other ? [stages[index], other] : [stages[index]];
  });
  const sources = $derived(compared.map(stage => {
    const timing = stageTiming(stage);
    const origin = align ? timing.onsetMs : 0;
    return { stage, origin, timing, duration: timing.durationMs - origin };
  }));
  const duration = $derived(Math.min(...sources.map(source => source.duration), 12000));
  const release = $derived(sources.find(source => source.stage.releaseMs !== undefined));
  const choices = $derived(inspectionWindows(duration, release ? release.stage.releaseMs! - release.origin : undefined));
  const custom = $derived(windowName === 'Custom');
  const from = $derived(Math.max(0, Math.min(customFrom, duration - 1)));
  const to = $derived(Math.min(duration, Math.max(from + 1, customTo)));
  const span = $derived(custom ? { startMs: from, endMs: to } :
    choices.find(window => window.name === windowName) ?? choices[0]);
  const limit = $derived(Math.min(20000, ...compared.map(stage => stage.audio.sampleRate / 2)));
  const lower = $derived(Math.min(lowHz, limit - 1));
  const upper = $derived(Math.min(limit, Math.max(highHz, lower + 1)));
  const options = $derived({ pitchHz: pitch, lowHz: lower, highHz: upper, align });

  const readings = $derived(span && duration >= 1 ? sources.map(({ stage, timing }) =>
    inspectStage(stage, { ...options, ...span }, timing)) : []);
  const peakScale = $derived(Math.max(...readings.map(row => row.peak), 1e-8));
  const decline = $derived(duration >= 180 ? sources.map(({ stage, timing }) => {
    const impact = inspectStage(stage, { ...options, startMs: 0, endMs: 40 }, timing);
    const sustain = inspectStage(stage, { ...options, startMs: 80, endMs: 180 }, timing);
    return { change: sustain.bandDb - impact.bandDb, uncertain: impact.edgeSensitive || sustain.edgeSensitive };
  }) : []);
  const evolution = $derived(duration >= 1 ? sources.map(({ stage, origin }) =>
    stageEvolution(stage, pitch, origin, duration)) : []);
  const times = $derived(evolution[0]?.frames);
  const point = $derived(Math.min(cursor, times?.length - 1));
  const ceiling = $derived(Math.min(partialCount, Math.max(0, Math.floor(limit / pitch - .5))));
  const canTrace = $derived(order <= ceiling && evolution.every(item =>
    item.frames.length > 1 && item.frames[0].resolved));

  function play(position: number) {
    const row = readings[position];
    onlisten(prepareAudition(compared[position].audio, row, auditionGain(row, readings, match)));
  }

  function signed(value: number, unit: string) {
    if (!Number.isFinite(value)) return '—';
    return (value >= .005 ? '+' : '') + fmt(value) + ' ' + unit;
  }

  function db(value: number) {
    return Number.isFinite(value) ? fmt(value) + ' dBFS' : '—';
  }

  function bars(row: InspectionReading) {
    return Array.from(row.wave, (value, i) => {
      const height = 48 * value / peakScale;
      return 'M' + (i + .5) * 2 + ' ' + (50 - height) + 'v' + (2 * height);
    }).join(' ');
  }

  function curve(values: number[]) {
    return values.map((value, i) => {
      const x = 640 * i / Math.max(1, values.length - 1);
      const y = Math.max(0, Math.min(100, -100 * powerDb(value) / 90));
      return (i ? 'L' : 'M') + x + ' ' + y;
    }).join(' ');
  }

  // This map is built only while visible, from the same spectra used for
  // the partial trace. Column times refer to the centres of complete frames.
  $effect(() => {
    if (!canvas || !times?.length) return;
    canvas.width = times.length;
    canvas.height = times[0].spectrum.length;
    const context = canvas.getContext('2d');
    if (!context) return;
    times.forEach((frame, x) => frame.spectrum.forEach((power, y) => {
      const value = Math.max(0, Math.min(1, 1 + powerDb(power) / 90));
      const red = 22 + 221 * value ** 2;
      const green = 24 + 215 * value;
      const blue = 25 + 155 * Math.sin(value * 2.4);
      context.fillStyle = 'rgb(' + red + ',' + green + ',' + blue + ')';
      context.fillRect(x, frame.spectrum.length - y - 1, 1, 1);
    }));
  });

  type Measure = {
    label: string;
    value: (row: InspectionReading, index: number) => number;
    unit: string;
    absolute?: boolean;
  };
  const metrics = $derived<Measure[]>([
    { label: 'RMS', value: row => row.level, unit: 'dB', absolute: true },
    { label: 'Peak', value: row => powerDb(row.peak ** 2), unit: 'dB', absolute: true },
    { label: 'Brightness', value: row => row.total ? row.centroid : NaN, unit: 'Hz' },
    { label: 'Share above 1 kHz', value: row => row.total ? row.highShare * 100 : NaN, unit: '%' },
    { label: 'Band level', value: row => row.bandDb, unit: 'dB', absolute: true },
    { label: 'Band share', value: row => row.total ? row.bandShare * 100 : NaN, unit: '%' },
    { label: 'Partial ' + order, value: row => powerDb(row.harmonics[order - 1]), unit: 'dB', absolute: true },
    { label: 'Band change¹', value: (_, i) => decline[i]?.change, unit: 'dB' },
    { label: 'Rise · 10–90%¹', value: row => row.riseMs ?? NaN, unit: 'ms' },
    { label: 'First 12 dB drop¹', value: row => row.dropMs ?? NaN, unit: 'ms' }
  ]);
  const table = $derived(metrics.map(metric => ({ metric, values: readings.map(metric.value) })));
</script>

{#snippet graph(name: string, lines: number[][], labels: string[], marker?: number)}
  <div class="chart">
    <div class="between"><span>{name}</span><small>0 to −90 dBFS</small></div>
    <svg role="img" aria-label={name} viewBox="0 0 640 100" preserveAspectRatio="none">
      <path d="M0 33.3H640M0 66.7H640M213 0V100M427 0V100" stroke="#424242" />
      {#if marker !== undefined}
        <path d={'M' + marker * 640 + ' 0v100'} stroke="#bbb" stroke-dasharray="3" />
      {/if}
      {#each lines as line, i}
        <path d={curve(line)} fill="none" stroke={colors[i]} stroke-width="1.75"
          stroke-dasharray={i ? '5 3' : undefined} vector-effect="non-scaling-stroke" />
      {/each}
    </svg>
    <div class="between">{#each labels as label}<small>{label}</small>{/each}</div>
  </div>
{/snippet}

{#if compared.length}
  <section aria-label="Inspect captured signals">
    <div class="grid">
      <label>Signal stage
        <select value={stages[index].name} onchange={event => { onstop(); selected = event.currentTarget.value; }}>
          {#each stages as stage}<option value={stage.name}>{stage.name}</option>{/each}
        </select>
      </label>
      <label>Overlay
        <select value={second} onchange={event => { onstop(); overlay = event.currentTarget.value; }}>
          <option value="previous" disabled={index < 1}>Previous stage</option>
          <option value="none">None</option>
          {#each stages as stage}
            <option value={stage.name} disabled={stage === stages[index]}>{stage.name}</option>
          {/each}
        </select>
      </label>
    </div>
    {#each sources as source, i}
      <div>
        <strong style:color={colors[i]}>{i ? 'II' : 'I'} · {source.stage.name}</strong>
        <small> · {source.stage.onsetMs === undefined ? 'Detected onset' : 'Start marker'} {fmt(source.timing.onsetMs)} ms</small>
        {#if source.stage.description}<small class="description">{source.stage.description}</small>{/if}
      </div>
    {/each}
    <div class="row">
      <label class="inline"><input type="checkbox" bind:checked={align} onchange={onstop} />Align onsets</label>
      <label class="inline"><input type="checkbox" bind:checked={match} onchange={onstop} />Match playback RMS</label>
    </div>
    {#if readings.length && span}
      <div class="grid">
        <label>Time window
          <select value={custom ? 'Custom' : choices.find(item => item === span)?.name}
            onchange={event => { onstop(); windowName = event.currentTarget.value; }}>
            {#each choices as item}
              <option value={item.name}>{item.name} · {fmt(item.startMs)}–{fmt(item.endMs)} ms</option>
            {/each}
            <option value="Custom">Custom</option>
          </select>
        </label>
        {#if custom}
          <label>From · ms<input type="number" min="0" max={duration - 1} step=".1" value={fmt(from)}
            onchange={event => { onstop(); customFrom = readPreciseNumber(event.currentTarget, from); }} /></label>
          <label>To · ms<input type="number" min={from + 1} max={duration} step=".1" value={fmt(to)}
            onchange={event => { onstop(); customTo = readPreciseNumber(event.currentTarget, to); }} /></label>
        {/if}
      </div>
      <small>
        Times run from {align ? 'each onset' : 'clip start'} to the end of the shorter signal.
        {#if windowName === 'Release' && release}Release follows {release.stage.name}.{/if}
        Detected onsets use 1% of peak and may include background sound.
      </small>
      <div class="row">
        {#each readings as row, i}
          <button disabled={disabled || !row.rms} onclick={() => play(i)}>Play {i ? 'II' : 'I'}</button>
        {/each}
        <button disabled={disabled} onclick={onstop}>Stop inspection</button>
        <small>Plays the selected window only. Measurements use the original levels.</small>
      </div>
      <div class="chart">
        <div class="between"><span>Waveform</span><small>Shared peak scale</small></div>
        <svg class="wave" role="img" aria-label="Stage waveform overlay" viewBox="0 0 640 100" preserveAspectRatio="none">
          <path d="M0 50H640" stroke="#555" />
          {#each readings as row, i}
            <path d={bars(row)} stroke={colors[i]} stroke-width={i ? 1 : 1.8} opacity=".82" />
          {/each}
        </svg>
        <div class="between"><small>{fmt(span.startMs)} ms</small><small>{fmt(span.endMs)} ms</small></div>
      </div>
      {@render graph('Stage spectrum', readings.map(row => row.spectrum), ['20 Hz', '200', '2k', '20k'])}

      <div class="grid">
        <label>Band low · Hz<input type="number" min="20" max={upper - 1} value={fmt(lower)}
          onchange={event => lowHz = readPreciseNumber(event.currentTarget, lower)} /></label>
        <label>Band high · Hz<input type="number" min={lower + 1} max={limit} value={fmt(upper)}
          onchange={event => highHz = readPreciseNumber(event.currentTarget, upper)} /></label>
        <label>Expected pitch · Hz<input type="number" min="10" max="12000" step=".01" value={fmt(pitch)}
          onchange={event => pitchOverride = readPreciseNumber(event.currentTarget, pitch)} /></label>
        <label>Track partial<input type="number" min="1" max={partialCount} value={order}
          onchange={event => order = readInteger(event.currentTarget, order)} /></label>
      </div>
      <div class="row">
        {#if pitchOverride !== undefined}
          <button onclick={() => pitchOverride = undefined}>Use note pitch</button>
        {/if}
        <small>Partial {order} · {fmt(order * pitch)} Hz. The expected pitch sets the analysis grid only.</small>
      </div>
      {#if readings.some(row => !row.peak)}
        <small class="warning">This window includes a silent stage. Its missing levels and ratios appear as dashes.</small>
      {/if}
      {#if readings.some(row => row.frameMs * (upper - lower) < 2000)}
        <small class="warning">This band is narrow for the selected window. Widen it or use a longer window to reduce leakage.</small>
      {/if}
      {#if readings.some(row => row.edgeSensitive) || decline.some(row => row.uncertain)}
        <small class="warning">Low confidence in the band level or its change. Sound cut off at a window edge can leak
          into this band. Check a nearby window or the moving partial trace.</small>
      {/if}
      {#if order > ceiling}
        <small class="warning">This partial exceeds the shared analysis range. Choose a lower partial or check the expected pitch.</small>
      {/if}
      {#if readings.every(row => row.resolved) && ceiling >= 2}
        {@render graph('Harmonic distribution', readings.map(row => row.harmonics.slice(0, ceiling)),
          ['1', 'Partial ' + ceiling], order <= ceiling ? (order - 1) / (ceiling - 1) : undefined)}
      {:else}
        <small class="warning">Individual partials need four pitch cycles ({fmt(4000 / pitch)} ms) and enough bandwidth.
          Choose a longer window or compare broader bands.</small>
      {/if}
      <table>
        <thead><tr>
          <th>Measure</th><th style:color={colors[0]}>I</th>
          {#if readings.length > 1}<th style:color={colors[1]}>II</th><th>I − II</th>{/if}
        </tr></thead>
        <tbody>
          {#each table as { metric, values }}
            <tr>
              <th>{metric.label}</th>
              {#each values as value, i}
                <td>{#if !Number.isFinite(value)}—
                  {:else if metric.unit === 'ms' && !value}&lt;{fmt(readings[i].blockMs)} ms
                  {:else if metric.absolute}{db(value)}
                  {:else}{fmt(value)} {metric.unit}{/if}</td>
              {/each}
              {#if values.length > 1}
                <td>{metric.unit === 'ms' && values.includes(0) ? '—' :
                  signed(values[0] - values[1], metric.unit === '%' ? 'pp' : metric.unit)}</td>
              {/if}
            </tr>
          {/each}
        </tbody>
      </table>
      <small>
        ¹ Whole-note timing uses 5 ms RMS blocks. Band change compares mean band power at 80–180 ms with 0–40 ms.
        {#if !decline.length}It needs 180 ms of audio.{/if}
        Shares use 20 Hz to the lower of 20 kHz and Nyquist. Differences in shares use percentage points (pp).
        The spectrum uses {fmt(readings[0].frameMs)} ms Hann windows with {fmt(readings[0].step)} Hz bin spacing for I.
      </small>
      {#if canTrace}
        {@render graph('Partial ' + order + ' over time', evolution.map(item =>
          item.frames.map(frame => frame.harmonics[order - 1])),
          [fmt(times[0].centreMs) + ' ms', fmt(times[times.length - 1].centreMs) + ' ms'], point / (times.length - 1))}
        <input aria-label="Partial trace time" type="range" min="0" max={times.length - 1} step="1" value={point}
          oninput={event => cursor = event.currentTarget.valueAsNumber} />
        <div class="row">
          <small>{fmt(times[point].centreMs)} ms</small>
          {#each evolution as item, i}
            <strong style:color={colors[i]}>{i ? 'II' : 'I'} ·
              {db(powerDb(item.frames[Math.round(point * (item.frames.length - 1) / (times.length - 1))].harmonics[order - 1]))}
            </strong>
          {/each}
        </div>
      {:else if order <= ceiling}
        <small>Use a longer recording for a moving partial trace.</small>
      {/if}
      <label class="inline"><input type="checkbox" bind:checked={showMap} />Show spectrogram for I</label>
      {#if showMap}
        <div class="map">
          <div class="axis"><small>20k</small><small>2k</small><small>200</small><small>20 Hz</small></div>
          <canvas bind:this={canvas} aria-label="Spectrogram of signal I over time"></canvas>
        </div>
        <div class="between"><small>{fmt(times[0].centreMs)} ms</small><small>Dark −90 to light 0 dBFS</small>
          <small>{fmt(times[times.length - 1].centreMs)} ms</small></div>
      {/if}
      <small>
        Time plots use complete {fmt(evolution[0].frameMs)} ms windows across the shared note. Times indicate window centres.
        Each partial sums power halfway to its neighbours. Detuning, string stiffness and other notes can shift energy between bands.
      </small>
    {:else}
      <small>No shared audio remains after alignment. Turn off alignment or select a longer recording.</small>
    {/if}
  </section>
{/if}

<style>
  section,.grid,.chart,label{display:grid;min-width:0;gap:6px;grid-template-columns:minmax(0,1fr)}
  section{gap:10px;font-size:13px;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
  .grid{grid-template-columns:repeat(auto-fit,minmax(min(150px,100%),1fr));gap:10px}
  .row,.inline,.between{display:flex;flex-wrap:wrap;align-items:center;gap:7px;min-width:0}
  .between{justify-content:space-between}
  small{color:#c8c8c8;line-height:1.45;font-size:12px}
  .description{display:block}
  .warning{color:#f0c58a}
  strong{font-weight:500}
  button,input,select{min-width:0;max-width:100%;font-size:13px;white-space:normal}
  input[type=number],input[type=range],select{width:100%}
  button,select,input[type=number]{min-height:32px}
  svg,canvas{display:block;width:100%;height:100px;background:#1a1b1b}
  svg.wave{height:56px}
  table{border-collapse:collapse;table-layout:fixed;font-size:12px;width:100%}
  td,th{text-align:right;font-weight:400;padding:6px 3px;border-bottom:1px solid #444}
  th:first-child{text-align:left;width:32%;color:#c9c9c9}
  .map{display:grid;grid-template-columns:auto minmax(0,1fr);gap:8px}
  .axis{display:flex;flex-direction:column;justify-content:space-between;text-align:right}
  canvas{height:170px}
</style>
