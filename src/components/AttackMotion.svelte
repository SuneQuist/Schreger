<script lang="ts">
  import { attackSlices, type EnergyCurve, type MotionReport } from '../audio/attack-motion';
  let { report, latencyMs, correctedMs, side }:{
    report:MotionReport; latencyMs?:number; correctedMs?:number|null; side:string;
  }=$props();
  const number=(x?:number|null,digits=2)=>x==null?'—':x.toFixed(digits);
  const percent=(x?:number|null)=>x==null?'—':number(100*x,1)+'%';
  const gap=(x:MotionReport['a'])=>x.mainMs===null||x.quietMs===null?null:x.mainMs-x.quietMs;
  const frames=(start:number,count:number)=>start+'–'+(start+count-1);
  const bands=[['mid','2–5 kHz'],['high','5–20 kHz'],['low','Below 550 Hz'],['full','Full band']] as const;
  const times=['t10','t25','t50','t75'] as const;
  let threshold=$state(1);
  const readings=$derived([report.a,report.b].map(x=>x.gates.find(g=>g.percent===threshold)));
  let intervalBand=$state<typeof bands[number][0]>('full');
  const intervals=$derived(readings.map(gate=>{
    const c=gate?.[intervalBand];
    return c?attackSlices(c):undefined;
  }));
  const summary=(c:EnergyCurve)=>[c.first5,c.first10-c.first5,c.firstHalf-c.first10,100-c.firstHalf];
  function difference(a?:number,b?:number){
    if(a==null||b==null)return '—';
    const delta=Number((a-b).toFixed(2));
    return (delta>0?'+':'')+number(delta);
  }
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
  {#if report.a.strike && report.b.strike}
    <details data-strike>
      <summary>Quiet lead-in and sustained strike</summary>
      <p>The main strike needs at least half the samples in a 0.5 ms window to reach the threshold. Sparse sounds fall back to their first crossing. The matcher gives uncertain markers less weight.</p>
      <table>
        <caption>Before the main strike</caption>
        <thead><tr><th>Measure</th><th>A</th><th>{side}</th></tr></thead>
        <tbody>
          <tr><th>Strike frame</th>{#each [report.a,report.b] as clip}<td>{clip.strike?.frame}{clip.strike?.fallback?' (fallback)':''}</td>{/each}</tr>
          <tr><th>Confidence</th>{#each [report.a,report.b] as clip}<td>{percent(clip.strike?.confidence)}</td>{/each}</tr>
          <tr><th>Raw range · ms</th>{#each [report.a,report.b] as clip}<td>{number(clip.strike?.rawRangeMs,3)}</td>{/each}</tr>
          <tr><th>Sustained range · ms</th>{#each [report.a,report.b] as clip}<td>{number(clip.strike?.rangeMs,3)}</td>{/each}</tr>
          <tr><th>Lead · ms</th>{#each [report.a,report.b] as clip}<td>{number(clip.lead?.durationMs,3)}</td>{/each}</tr>
          <tr><th>Level · dBFS</th>{#each [report.a,report.b] as clip}<td>{number(clip.lead?.levelDb)}</td>{/each}</tr>
          <tr><th>Above 1%</th>{#each [report.a,report.b] as clip}<td>{percent(clip.lead?.occupancy)}</td>{/each}</tr>
          {#each [5,4,3,2] as ms,i}
            <tr><th>−{ms} to −{ms-1} ms</th>{#each [report.a,report.b] as clip}<td>{percent(clip.lead?.shape[i])}</td>{/each}</tr>
          {/each}
        </tbody>
      </table>
      <p>The level uses −20 dBFS RMS for the whole note. Energy shares and time above 1% cover the four milliseconds ending 1 ms before the strike. Lead error · {number(report.leadError,3)}</p>
      <table aria-label="Strike threshold sweep">
        <caption>First 10 ms · signed correlation</caption>
        <thead><tr><th>Peak</th><th>First</th><th>Sustained</th></tr></thead>
        <tbody>
          {#each report.sweep??[] as r}
            <tr><th>{r.percent}%</th><td>{number(r.rawCorrelation,4)}</td><td>{number(r.correlation,4)}</td></tr>
          {/each}
        </tbody>
      </table>
      <p>Same event · {number(report.sameEvent?.full,4)} at the two sustained 10% crossings. The fixed comparison below uses the original render’s frames.</p>
    </details>
  {/if}
  {#if report.partialScore?.windows.length || report.partialScore?.gap}
    <details data-harmonic-overview>
      <summary>H4–H6 and resonance depth</summary>
      {#if report.partialScore?.gap}
        {@const g=report.partialScore.gap}
        <p>Valley between {number(g.leftHz,1)} and {number(g.rightHz,1)} Hz at 80–180 ms · A {number(g.refDb)} dB · {side} {number(g.takeDb)} dB. Higher values mean a deeper dip.</p>
      {/if}
      {#if report.partialScore?.windows.length}
        <p>Time from the sustained strike. Positive values mean louder or earlier than A. Phase is relative to the fundamental. Confidence reflects the strength of the phase evidence.</p>
        <table>
          <thead><tr><th>Partial · ms</th><th>Δ dB</th><th>Δ °</th><th>Conf.</th></tr></thead>
          <tbody>
            {#each report.partialScore.windows as row}
              <tr><th>H{row.h} · {number(row.startMs,0)}–{row.endMs}</th><td>{number(row.deltaDb)}</td><td>{number(row.degrees,1)}</td><td>{percent(row.phaseConfidence)}</td></tr>
            {/each}
          </tbody>
        </table>
      {/if}
    </details>
  {/if}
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
  {#if report.fixed}
    <p>First 10 ms at the original comparison frames · full {number(report.fixed.full,4)} · lows {number(report.fixed.low,4)} · mids {number(report.fixed.mid,4)} · treble {number(report.fixed.high,4)}</p>
  {/if}
  <details>
    <summary>Sensitivity to a one or two sample shift</summary>
    <p>Only the centre reading uses the measured crossing. The others show how much a small shift can change the result. Mean absolute change at 10% · {number(report.strikeTolerance,4)}</p>
    <table>
      <thead><tr><th>Onset</th>{#each ['−2','−1','0','+1','+2'] as step}<th>{step}</th>{/each}</tr></thead>
      <tbody>{#each report.onsets as item}<tr><th>{item.percent}%</th>{#each item.jitter as v}<td>{number(v,4)}</td>{/each}</tr>{/each}</tbody>
    </table>
  </details>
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
  <h4>Share of energy in each interval</h4>
  <table>
    <thead><tr><th>Band</th><th>Take</th><th>0–5 ms</th><th>5–10</th><th>10–20</th><th>20–40</th></tr></thead>
    <tbody>
      {#each bands as [key,title]}
        {#each readings as gate,i}
          {#if gate?.[key]}<tr><th>{title}</th><td>{i?side:'A'}</td>
            {#each summary(gate[key]) as share}<td>{number(share,1)}%</td>{/each}
          </tr>{/if}
        {/each}
      {/each}
    </tbody>
  </table>
  <h4>Energy in 5 ms intervals</h4>
  <div class="thresholds" role="group" aria-label="Energy band">
    {#each bands as [key,title]}
      <button aria-pressed={intervalBand===key} onclick={()=>intervalBand=key}>{title}</button>
    {/each}
  </div>
  <p>Each row shows the share of the first 40 ms from the {threshold}% crossing. A positive difference means {side} needs more energy in that interval to match A.</p>
  <table>
    <thead><tr><th>Time (ms)</th><th>A (%)</th><th>{side} (%)</th><th>A − {side} (points)</th></tr></thead>
    <tbody>
      {#each [0,5,10,15,20,25,30,35] as start,i}
        <tr><th>{start}–{start+5}</th>
          {#each intervals as row}<td>{number(row?.[i])}</td>{/each}
          <td>{difference(intervals[0]?.[i],intervals[1]?.[i])}</td>
        </tr>
      {/each}
    </tbody>
  </table>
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
