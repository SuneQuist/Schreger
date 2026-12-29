<script lang="ts">
  import type { MotionReport } from '../audio/attack-motion';
  let { report, latencyMs, correctedMs, side }:{
    report:MotionReport; latencyMs?:number; correctedMs?:number|null; side:string;
  }=$props();
  const number=(x?:number|null,digits=2)=>x==null?'—':x.toFixed(digits);
  const gap=(x:MotionReport['a'])=>x.mainMs===null||x.quietMs===null?null:x.mainMs-x.quietMs;
  const frames=(start:number,count:number)=>start+'–'+(start+count-1);
  const bands=[['mid','2–5 kHz'],['high','5–20 kHz'],['low','Below 550 Hz'],['full','Full band']] as const;
  const times=['t10','t25','t50','t75'] as const;
  let threshold=$state(1);
  const readings=$derived([report.a,report.b].map(x=>x.gates.find(g=>g.percent===threshold)));
  const points=$derived([...new Set(report.partials.map(p=>p.startMs))]);
</script>

<details data-motion>
  <summary>Attack timing and phase</summary>
  <p>All times in ms. The first nonzero sample marks the end of digital silence. The 1% and 10% crossings estimate quiet contact and the main attack.</p>
  <table>
    <thead><tr><th>Onset</th><th>A</th><th>{side}</th></tr></thead>
    <tbody>
      <tr><th>First nonzero frame</th>{#each [report.a,report.b] as clip}<td>{clip.firstFrame??'—'}</td>{/each}</tr>
      <tr><th>1% of peak</th>{#each [report.a,report.b] as clip}<td>{number(clip.quietMs)}</td>{/each}</tr>
      <tr><th>10% of peak</th>{#each [report.a,report.b] as clip}<td>{number(clip.mainMs)}</td>{/each}</tr>
      <tr><th>1% to 10%</th>{#each [report.a,report.b] as clip}<td>{number(gap(clip))}</td>{/each}</tr>
    </tbody>
  </table>
  <p>Output delay allowed for in scoring · {number(latencyMs)} ms. Remaining 1% onset difference · {number(correctedMs)} ms. The reference may include its own recording delay.</p>
  <h4>First 10 ms · signed correlation</h4>
  <p>One full-note lag of {report.lagFrames} frames. The original window includes any leading silence. The audible window starts at {side}’s 1% crossing and keeps the same lag.</p>
  <table aria-label="Comparison frames">
    <thead><tr><th>Frames</th><th>A</th><th>{side}</th></tr></thead>
    <tbody>
      {#each [report.windows.legacy,report.windows.audible] as span,i}
        <tr><th>{i?'Audible':'Original'}</th>
          <td>{span?frames(span.aFrame,span.count):'—'}</td>
          <td>{span?frames(span.bFrame,span.count):'—'}</td>
        </tr>
      {/each}
    </tbody>
  </table>
  <table>
    <tbody>
      <tr><th>Original window</th><td>{number(report.legacy,4)}</td></tr>
      <tr><th>Audible window</th><td>{number(report.audible,4)}</td></tr>
      <tr><th>Below 550 Hz</th><td>{number(report.low,4)}</td></tr>
      <tr><th>5–20 kHz</th><td>{number(report.high,4)}</td></tr>
      {#each report.onsets as item}
        <tr><th>Aligned at {item.percent}%</th><td>{number(item.correlation,4)}</td></tr>
      {/each}
    </tbody>
  </table>
  <h4>Energy in the first 40 ms</h4>
  <div class="thresholds" role="group" aria-label="Energy curve onset">
    {#each [1,5,10] as n}
      <button aria-pressed={threshold===n} onclick={()=>threshold=n}>{n}% onset</button>
    {/each}
  </div>
  <p>Each time shows when that share of the band’s energy has arrived. The last column shows the percentage already delivered halfway through the attack.</p>
  {#each bands as [key,title]}
    <table>
      <caption>{title}</caption>
      <thead><tr><th>Take</th><th>10%</th><th>25%</th><th>50%</th><th>75%</th><th>By 20 ms</th></tr></thead>
      <tbody>
        {#each readings as gate,i}
          <tr><th>{i?side:'A'}</th>{#each times as t}<td>{number(gate?.[key]?.[t],1)}</td>{/each}
            <td>{gate?.[key]?number(gate[key]?.firstHalf,1)+'%':'—'}</td></tr>
        {/each}
      </tbody>
    </table>
  {/each}
  <h4>Energy delivered by each time</h4>
  <p>Each share is cumulative from the selected onset. The final level uses the raw stereo signal over all 40 ms.</p>
  {#each bands as [key,title]}
    <table>
      <caption>{title} · cumulative %</caption>
      <thead><tr><th>Take</th><th>5 ms</th><th>10 ms</th><th>20 ms</th><th>40 ms</th><th>dBFS</th></tr></thead>
      <tbody>
        {#each readings as gate,i}
          <tr><th>{i?side:'A'}</th><td>{number(gate?.[key]?.first5,1)}</td><td>{number(gate?.[key]?.first10,1)}</td>
            <td>{number(gate?.[key]?.firstHalf,1)}</td><td>{number(gate?.[key]?.first40,0)}</td><td>{number(gate?.[key]?.level40Db,1)}</td></tr>
        {/each}
      </tbody>
    </table>
  {/each}
  <p>Mid minus treble at 50% · A {number(readings[0]?.leadMs)} ms · {side} {number(readings[1]?.leadMs)} ms. Negative means the mids arrive first.</p>
  <p>{report.stableOrder
    ? 'All three reference thresholds agree on the order. The score includes the timing difference between bands.'
    : 'The reference has no consistent order across all three thresholds. The score uses the available energy curves alone.'}</p>
  {#if report.ringing?.length}
    <h4>Ring texture</h4>
    <p>Flatter spectra have more energy between peaks. Lower overlap means the spectrum changes more between windows 40 ms apart. Both can also reflect noise.</p>
    <table aria-label="Ring texture">
      <thead><tr><th>Band</th><th>Take</th><th>Flatness</th><th>Overlap</th></tr></thead>
      <tbody>
        {#each report.ringing as item}
          {#each [item.a,item.b] as v,i}
            <tr><th>{item.band==='mid'?'2–5':'5–13.5'} kHz</th><td>{i?side:'A'}</td>
              <td>{number(v.flatnessDb,1)} dB</td><td>{number(v.overlap,3)}</td></tr>
          {/each}
        {/each}
      </tbody>
    </table>
    {#each report.ringing as item}
      {#if item.windows?.length}
        <details>
          <summary>{item.band==='mid'?'2–5':'5–13.5'} kHz · Ringing peaks</summary>
          <p>Each window starts relative to the 1% crossing. The two strongest resolved peaks can trade places as the note rings. Lower error means a closer match to A.</p>
          <table>
            <caption>Local error · {number(item.peakError,3)}</caption>
            <thead><tr><th>ms</th><th>Take</th><th>Top Hz</th><th>Next Hz</th><th>Band dB</th></tr></thead>
            <tbody>
              {#each item.windows as w}
                {#each [w.a,w.b] as frame,i}
                  <tr><th>{w.startMs}–{w.endMs}</th><td>{i?side:'A'}</td>
                    <td>{number(frame?.peaks[0]?.hz,0)}</td><td>{number(frame?.peaks[1]?.hz,0)}</td>
                    <td>{number(frame?.levelDb,1)}</td></tr>
                {/each}
              {/each}
            </tbody>
          </table>
          <p>Band level is relative to the full spectrum in each window. The score also checks peak strength, prominence and the dips between neighbours. Quiet or poorly resolved reference peaks carry less weight.</p>
        </details>
      {/if}
    {/each}
  {/if}
  {#if points.length}
    <h4>Partial phase relative to A</h4>
    <p>Degrees at each aligned window. Positive values lead. {report.polarity===-1?'Overall polarity was reversed for this estimate.':''}</p>
    <table>
      <thead><tr><th>Time</th><th>H1</th><th>H2</th><th>H3</th></tr></thead>
      <tbody>
        {#each points as time}
          <tr><th>{number(time,0)}–{number(report.partials.find(p=>p.startMs===time)?.endMs,0)}</th>
            {#each [1,2,3] as h}<td>{number(report.partials.find(p=>p.startMs===time&&p.h===h)?.degrees,1)}</td>{/each}
          </tr>
        {/each}
      </tbody>
    </table>
  {/if}
  <p>A dash means the signal, duration or bandwidth was insufficient. Comparisons leave the audio and note positions unchanged.</p>
</details>

<style>
  details{background:#202525;padding:5px 8px;min-width:0;font-size:12px}
  summary{cursor:pointer;color:#b8e3da;font-size:14px}
  h4{font-size:13px;font-weight:500;margin:12px 0 4px;color:#b8e3da}
  p{margin:5px 0 8px;color:#bbc8c6;line-height:1.45}
  table{font-variant-numeric:tabular-nums;width:100%;margin:7px 0;border-collapse:collapse;table-layout:fixed}
  th,td{font-weight:400;text-align:right;padding:4px 1px;border-top:1px solid #3c4544;overflow-wrap:anywhere}
  th:first-child,caption{text-align:left;color:#c5d0ce}
  caption{color:#e5c28e;padding:5px 0}
  .thresholds{display:flex;flex-wrap:wrap;gap:6px}
  button{font-size:12px;min-height:32px}
  button[aria-pressed=true]{background:#354a50;color:#b9f4f3;outline:1px solid #79a8bc}
  @media(max-width:420px){table{font-size:11px}}
</style>
