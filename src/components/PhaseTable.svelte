<script lang="ts">
  import {fineEdges, phaseEdges, type comparePhases, type PhaseName, type PhaseRow} from '../audio/rc37-phase';
  import {formatNumber as fmt} from '../ui/numbers';

  let {comparison}:{comparison:ReturnType<typeof comparePhases>}=$props();
  let selected=$state(0), band=$state('high'), heatmap=$state(false), detail=$state(false);
  const windowIndex=$derived(Math.min(selected,comparison.perWindow.length-1));
  const result=$derived(comparison.perWindow[windowIndex]);
  const names:Record<PhaseName,string>={
    impact:'Impact', developing:'Developing attack', lateAttack:'Late attack',
    attack:'Attack total', early:'Early ringing', sustain:'Sustain',
    late:'Late sustain', release:'Release'
  };
  const labels=phaseEdges.slice(1).map((edge,i)=>{
    const start=phaseEdges[i];
    return start>=1000 ? (start/1000)+'–'+(edge/1000)+' kHz' : start+'–'+edge+' Hz';
  });
  const narrow=fineEdges.slice(1).map((edge,i)=>fineEdges[i]/1000+'–'+edge/1000+' kHz');
  const peaks=$derived(result?.rows.filter(r=>r.peakHz.a!==null||r.peakHz.b!==null)??[]);
  const checks=$derived(result?.thresholds??[]);
  const metric=(row:PhaseRow,key:string)=>{
    if(key==='high'||key==='level'||key==='noise'||key==='centroidHz')return row[key];
    if(key.startsWith('fine-'))return row.fine[Number(key.slice(5))];
    return row.bands[Number(key)];
  };
  const title=(key:string)=>{
    if(key==='high')return '5–20 kHz';
    if(key==='level')return 'Full signal';
    if(key==='noise')return 'Off-grid power';
    if(key==='centroidHz')return 'Centroid';
    if(key.startsWith('fine-'))return narrow[Number(key.slice(5))];
    return labels[Number(key)];
  };
  const columns=['high',...labels.map((_,i)=>String(i)),'level','centroidHz','noise'];
  const heading=$derived(title(band));
  const readings=$derived(result?.rows.map(row=>({row,value:metric(row,band)}))??[]);
  const signed=(x:number|null)=>x===null?'—':(x>=.005?'+':'')+fmt(x);
  const read=(x:number|null)=>x===null?'—':fmt(x);
  const span=(a:number,b:number)=>fmt(a)+'–'+fmt(b);
  const tint=(x:number|null)=>{
    if(x===null||Math.abs(x)<.005)return 'transparent';
    const colour=x>0?'211 115 38':'20 159 168';
    return 'rgb('+colour+' / '+Math.min(.53,Math.abs(x)/12)+')';
  };
</script>

{#if result}
  <details data-match-phases>
    <summary>Differences by time and frequency</summary>
    <div class="content">
      <div class="controls">
        {#if comparison.perWindow.length>1}
          <label>Window
            <select value={windowIndex} onchange={e=>selected=Number(e.currentTarget.value)}>
              {#each comparison.perWindow as _, i}<option value={i}>{i+1}</option>{/each}
            </select>
          </label>
        {/if}
        <label>Measure
          <select bind:value={band}>
            {#each columns as key}<option value={key}>{title(key)}</option>{/each}
            <optgroup label="Inside 2–5 kHz">
              {#each narrow as label,i}<option value={'fine-'+i}>{label}</option>{/each}
            </optgroup>
          </select>
        </label>
        <label class="inline"><input type="checkbox" bind:checked={heatmap}/>Heatmap</label>
      </div>
      <small>Each complete clip is matched to −20 dBFS RMS. Positive differences mean more in the simulation. Original onset difference {signed(result.onsetDeltaMs)} ms.</small>
      {#if result.rows.length}
        {#if result.impactSensitive}
          <small class="caution">The 5–20 kHz difference in the first 10 ms changes with the onset threshold. Check the readings before adjusting the strike.</small>
        {/if}
        <button type="button" class="expand" aria-expanded={detail} onclick={()=>detail=!detail}>
          {detail?'Hide':'Show'} attack and harmonic detail
        </button>
        {#if detail}
          {#if checks.length}
            <div class="scroll">
              <table>
                <caption>Onset sensitivity · simulation minus reference</caption>
                <thead>
                  <tr><th scope="col">Peak</th><th scope="col">Onset<small>Diff. · ms</small></th><th scope="col">0–10 ms<small>5–20 kHz · dB</small></th><th scope="col">10–25 ms<small>2–5 kHz · dB</small></th></tr>
                </thead>
                <tbody>
                  {#each checks as item}
                    <tr>
                      <th scope="row">{item.percent}%</th>
                      <td>{signed(item.onsetMs.delta)}</td>
                      <td style:background={heatmap?tint(item.impact.delta):'transparent'}>
                        {signed(item.impact.delta)}{!item.reliable&&item.impact.delta!==null?' †':''}
                      </td>
                      <td style:background={heatmap?tint(item.developing.delta):'transparent'}>{signed(item.developing.delta)}</td>
                    </tr>
                  {/each}
                </tbody>
              </table>
            </div>
            <small>Each row starts at the first crossing of that percentage of each clip’s peak. The timing of the notes stays the same.</small>
            {#if checks.some(t=>!t.reliable&&t.impact.delta!==null)}
              <small>† Low confidence. Cutting through a loud signal can raise the measured treble.</small>
            {/if}
          {/if}
          <div class="scroll">
            <table>
              <caption>Inside 2–5 kHz · simulation minus reference in dB</caption>
              <thead>
                <tr><th scope="col">Phase</th>{#each narrow as label}<th scope="col">{label}</th>{/each}</tr>
              </thead>
              <tbody>
                {#each result.rows as row}
                  <tr class={{aggregate:row.name==='attack'}}>
                    <th scope="row">{names[row.name]}{!row.complete?' *':''}</th>
                    {#each row.fine as value}
                      <td style:background={heatmap?tint(value.delta):'transparent'}>{signed(value.delta)}</td>
                    {/each}
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
          <small>Opposite differences can cancel in the wider band. Select a narrower band under Measure to see both levels.</small>
          {#if peaks.length}
            <div class="scroll">
              <table>
                <caption>Strongest local peak in 2–5 kHz · Hz</caption>
                <thead><tr><th scope="col">Phase</th><th scope="col">Ref.</th><th scope="col">Sim.</th><th scope="col">Diff.</th></tr></thead>
                <tbody>
                  {#each peaks as row}
                    <tr>
                      <th scope="row">{names[row.name]}</th>
                      <td>{read(row.peakHz.a)}{#if row.nearPartial.a}<small>Near H{row.nearPartial.a}</small>{/if}</td>
                      <td>{read(row.peakHz.b)}{#if row.nearPartial.b}<small>Near H{row.nearPartial.b}</small>{/if}</td>
                      <td>{signed(row.peakHz.delta)}</td>
                    </tr>
                  {/each}
                </tbody>
              </table>
            </div>
            <small>Peaks require a clear maximum and at least 40 ms. H numbers show the nearest harmonic of the written pitch when four cycles fit. The peaks may come from different sources.</small>
          {/if}
          {#if result.h2.length}
            <div class="scroll">
              <table>
                <caption>Second harmonic region · {span(result.h2[0].lowHz,result.h2[0].highHz)} Hz · dBFS</caption>
                <thead><tr><th scope="col">Time · ms</th><th scope="col">Ref.</th><th scope="col">Sim.</th><th scope="col">Diff.</th></tr></thead>
                <tbody>
                  {#each result.h2 as item}
                    <tr>
                      <th scope="row">{span(item.startMs,item.endMs)}</th>
                      <td>{read(item.level.a)}</td>
                      <td>{read(item.level.b)}</td>
                      <td style:background={heatmap?tint(item.level.delta):'transparent'}>{signed(item.level.delta)}</td>
                    </tr>
                  {/each}
                </tbody>
              </table>
            </div>
            <small>The band follows twice the written frequency and includes nearby energy. Each interval needs four cycles of the fundamental before release.</small>
          {/if}
        {/if}
        <div class="scroll">
          <table>
            <caption>{heading} · {band==='centroidHz'?'Hz':'dBFS'} · time in ms</caption>
            <thead>
              <tr><th scope="col">Phase</th><th scope="col">Ref.</th><th scope="col">Sim.</th><th scope="col">Diff.</th><th scope="col">Step</th></tr>
            </thead>
            <tbody>
              {#each readings as {row,value}}
                <tr class={{aggregate:row.name==='attack'}}>
                  <th scope="row">{names[row.name]}{!row.complete?' *':''}{band==='high'&&!row.highReliable&&value.delta!==null?' †':''}
                    <small>{span(row.startMs,row.endMs)}</small>
                    {#if row.trialStartMs!==null && row.trialEndMs!==null && (row.startMs!==row.trialStartMs || row.endMs!==row.trialEndMs)}
                      <small>Sim. {span(row.trialStartMs,row.trialEndMs)}</small>
                    {/if}
                  </th>
                  <td>{read(value.a)}</td>
                  <td>{read(value.b)}</td>
                  <td class="difference" style:background={heatmap&&band!=='centroidHz'?tint(value.delta):'transparent'}>{signed(value.delta)}</td>
                  <td>{signed(value.stepDelta)}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
        <small>Diff. is simulation minus reference. Step shows how that difference changed since the previous interval. Attack total combines the first three intervals and is skipped for steps.</small>
        {#if result.rows.some(r=>!r.complete)}<small>* Shortened or missing interval. A dash means no comparable reading.</small>{/if}
        {#if band==='high'&&result.rows.some(r=>!r.highReliable&&r.high.delta!==null)}<small>† Low confidence. Cutting through a loud signal can raise the measured treble.</small>{/if}
        {#if band==='noise'}
          <small>Power away from expected harmonics can include shifted string modes and mechanical noise. Available only for single pitched notes with at least four cycles.</small>
        {/if}
        {#if heatmap}
          <small>Orange indicates excess energy and teal indicates a deficit. Shading saturates near ±6 dB.</small>
          <div class="scroll">
            <table>
              <caption>All bands · simulation minus reference in dB</caption>
              <thead>
                <tr><th scope="col">Phase</th>{#each labels as label}<th scope="col">{label}</th>{/each}</tr>
              </thead>
              <tbody>
                {#each result.rows as row}
                  <tr class={{aggregate:row.name==='attack'}}>
                    <th scope="row">{names[row.name]}</th>
                    {#each row.bands as value}
                      <td style:background={tint(value.delta)}>{signed(value.delta)}</td>
                    {/each}
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
        {/if}
      {:else}
        <small>This window is too short to measure a phase.</small>
      {/if}
    </div>
  </details>
{/if}

<style>
  details{background:#222727;border:1px solid #414a48;line-height:1.4;min-width:0}
  summary{cursor:pointer;padding:7px 10px;color:#bfdfd9}
  .content{display:grid;grid-template-columns:minmax(0,1fr);gap:8px;padding:0 9px 10px}
  .controls{display:flex;flex-wrap:wrap;gap:8px 12px;align-items:end}
  label{display:grid;gap:3px;min-width:0}
  .inline{display:flex;align-items:center;padding:5px 0}
  .expand{justify-self:start;max-width:100%;height:auto;white-space:normal;text-align:left}
  .caution{color:#f4cd94}
  select{max-width:100%}
  small{color:#c1cecb;font-size:11px;display:block}
  .scroll{overflow-x:auto;min-width:0}
  table{width:100%;border-spacing:0;font-size:12px;font-variant-numeric:tabular-nums;color:#e9e9e9}
  caption{text-align:left;color:#bfdfd9;padding:2px 0 5px}
  td,th{padding:5px;text-align:right;border-top:1px solid #3b4543}
  th{font-weight:500;line-height:1.2}
  th:first-child{position:sticky;left:0;background:#222727;text-align:left;min-width:5.2em}
  td,th small{white-space:nowrap}
  th small{font-size:10px;margin-top:3px}
  .difference{font-weight:700}
  .aggregate th,.aggregate td{border-block:1px solid #748681;color:#c0e0d9}
  @media(max-width:480px){td,th{padding:4px 3px}table{font-size:11px}}
</style>
