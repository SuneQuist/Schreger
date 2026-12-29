<script lang="ts">
  import { inspectTrace, type traceBands } from '../audio/stage-trace';
  import type { SignalTrace } from '../audio/inspect-render';
  import type { PhaseClip } from '../audio/rc37-phase';
  import { formatNumber as fmt } from '../ui/numbers';

  let { trace, reference, pitchHz }: {trace:SignalTrace; reference:PhaseClip; pitchHz:number}=$props();
  const report=$derived(inspectTrace(reference,trace,pitchHz));
  let selected=$state<keyof typeof traceBands>();
  const metric=$derived(report?.metrics.find(item=>item.key===selected)??report?.metrics[0]);
  const show=(value:number|null|undefined)=>value==null?'—':fmt(value);
  const signed=(value:number|null)=>value===null?'—':(value>=.005?'+':'')+fmt(value);
  function save() {
    if(!report)return;
    const url=URL.createObjectURL(new Blob([JSON.stringify(report,null,2)],{type:'application/json'}));
    const a=document.createElement('a');
    a.href=url;
    a.download='schreger-stage-comparison.json';
    a.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
</script>

<section aria-label="Trace differences from reference">
  {#if report && metric}
    <div class="heading">
      <strong>Where the sound changes</strong>
      <button onclick={save}>Save stage data</button>
    </div>
    <label>Band and time window
      <select value={metric.key} onchange={e=>selected=e.currentTarget.value as keyof typeof traceBands}>
        {#each report.metrics as item}
          <option value={item.key}>{item.label} · {signed(item.final)} dB</option>
        {/each}
      </select>
    </label>
    {#if metric.first.length}
      <p>First gap of at least 1 dB in the same direction as the output on each path ·
        <b>{metric.first.join(' · ')}</b></p>
    {:else if metric.final===null}
      <small>This comparison needs a longer note, more band energy or a higher sample rate.</small>
    {:else}
      <small>Final difference within 1 dB for this window.</small>
    {/if}
    <small>Model and Sample run in parallel. Each tap is compared with the finished recording. A difference at a tap alone cannot establish its cause.</small>
    <div class="scroll">
      <table aria-label="Latency compensated stage comparison">
        <thead><tr><th>Path and stage</th><th>Delay<br/>ms</th><th>1%<br/>ms</th><th>10%<br/>ms</th>
          <th>Band<br/>dBFS</th><th>Gap<br/>dB</th><th>Peak<br/>Hz</th></tr></thead>
        <tbody>
          <tr><th>A · Reference</th><td>—</td><td>0</td><td>{show(report.target.mainMs)}</td>
            <td>{show(report.target.readings[metric.key]?.rawDb)}</td><td>—</td><td>{show(report.target.peakHz)}</td></tr>
          {#each report.rows as row}
            <tr class={{flag:metric.first.includes(row.name)}}>
              <th><small>{row.path}</small> {row.name}</th>
              <td>{fmt(row.delayMs)}</td><td>{show(row.quietMs)}</td><td>{show(row.mainMs)}</td>
              <td>{show(row.readings[metric.key]?.rawDb)}</td><td>{signed(row.delta[metric.key])}</td><td>{show(row.peakHz)}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
    <small>A starts at 1% of peak ({fmt(report.referenceMs)} ms). Taps start at note-on ({fmt(report.startMs)} ms) plus the nominal master safety and limiter delay where applicable. Musical delays remain in the signal.</small>
    <small>Band uses native levels. Gap compares the band after matching RMS over the same {fmt(report.spanMs)} ms. Peak is the strongest resolved 2–5 kHz resonance at 80–180 ms. A dash indicates missing or weak evidence.</small>
    {#if report.modes.length}
      <details>
        <summary>String modes near peaks and fingerprint bands</summary>
        <small>Nearest active mode around 130 ms at the model output. Each companion’s delay reduces its simulated age here. Pickup weights are signed. Stretch measures the offset from a harmonic of the instantaneous fundamental.</small>
        <div class="scroll">
          <table aria-label="Sustained modes near observed resonances">
            <thead><tr><th>String · target</th><th>Target<br/>Hz</th><th>Delay<br/>ms</th><th>Mode</th>
              <th>Mode<br/>Hz</th><th>Gap<br/>Hz</th><th>Stretch<br/>Hz</th><th>Pickup</th></tr></thead>
            <tbody>
              {#each report.modes as row}
                <tr>
                  <th>{row.course?'Companion '+row.course:'Main'} · {row.target.label}</th>
                  <td>{fmt(row.target.hz)}</td><td>{fmt(row.delayMs)}</td><td>{row.nearest.order}</td>
                  <td>{fmt(row.nearest.hz)}</td><td>{signed(row.gapHz)}</td><td>{signed(row.nearest.stretchHz)}</td>
                  <td>{signed(row.nearest.weight)}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
        <small>Close frequencies can reinforce or cancel. Compare the output before and after a small pitch-follow or pickup adjustment.</small>
      </details>
    {/if}
  {:else}
    <small>For an automatic stage comparison, capture a single audible note and choose a reference with at least 10 ms after onset.</small>
  {/if}
</section>

<style>
  section{display:grid;grid-template-columns:minmax(0,1fr);gap:7px;line-height:1.45;overflow-wrap:anywhere;background:#222727;border-left:2px solid #89d9ca;padding:9px}
  .heading{display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap}
  label,select{display:block;width:100%;min-width:0;max-width:100%}
  p{margin:0;font-size:13px}
  small{display:block;color:#bbc6c5}
  .scroll{overflow-x:auto;max-width:100%}
  table{width:100%;border-collapse:collapse;font-size:12px;font-variant-numeric:tabular-nums}
  th,td{font-weight:400;text-align:right;padding:5px;border-bottom:1px solid #404946;white-space:nowrap}
  th:first-child{text-align:left}
  thead th,summary,strong{color:#abdfd7}
  .flag{color:#ebbd7a}
  summary{cursor:pointer;margin-bottom:6px}
</style>
