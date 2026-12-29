<script lang="ts">
  import { frequencyLevel, overtoneSeries, partials, resolvedPitch, type Reading } from '../audio/reference';
  import type { StringExcitation } from '../audio/string-probe';
  import { formatNumber as fmt, readInteger } from '../ui/numbers';

  let {rows,phase,ink,strike,tracedC}:{
    rows:Reading[];phase:number;ink:string[];strike?:StringExcitation;tracedC:boolean
  }=$props();
  let view=$state('harmonics'),partial=$state(1),cursor=$state(1000),stretch=$state(false);
  let frequency=$derived(view==='frequency');
  let limit=$derived(Math.ceil(Math.min(20000,...rows.map(row=>row.frames[phase].limit)))-1);
  let hz=$derived(Math.min(cursor,limit));
  let grid=$derived(stretch&&strike?.partials.some(m=>m.n===1)?strike.partials:undefined);
  let mode=$derived(strike?.partials.find(m=>m.n===partial));
  let energy=$derived(strike?.partials.reduce((sum,m)=>sum+m.energy,0)??0);
  let overtones=$derived(rows.map(row=>overtoneSeries(row,phase,grid)));
  let x=$derived(600*(frequency?(hz-20)/(limit-20):(partial-1)/(partials-1)));
  function line(values:(number|undefined)[]){
    let d='',pen=false;
    for(const [i,value] of values.entries()){
      if(value===undefined){pen=false;continue;}
      d+=(pen?'L':'M')+fmt(600*i/(values.length-1))+' '+fmt(-100*value/60);
      pen=true;
    }
    return d;
  }
  // Sample overlapping windows. Moving the cursor does not rebuild these paths.
  let paths=$derived(rows.map((row,i)=>{
    if(!frequency)return line(overtones[i].map(p=>p?.level));
    const steps=Math.ceil((limit-20)/12.5);
    return line(Array.from({length:steps+1},(_,j)=>frequencyLevel(row.frames[phase],20+j*(limit-20)/steps)));
  }));
  function upperBand(row:Reading){
    const frame=row.frames[phase];
    if(frame.limit<=5000)return 'Out of range';
    if(!resolvedPitch(row))return 'Unclear pitch';
    return frame.upperBetween===null?'Below floor':fmt(100*frame.upperBetween)+'%';
  }
  function reading(row:Reading,i:number){
    const frame=row.frames[phase];
    if(!frame.present)return 'No signal';
    if(!frequency&&!resolvedPitch(row))return 'Unclear pitch';
    const point=overtones[i][partial-1];
    if(!frequency&&grid&&!mode)return 'Outside model grid';
    const level=frequency?frequencyLevel(frame,hz):point?.level;
    if(level===undefined)return 'Out of range';
    return (frequency?'':fmt(point!.hz)+' Hz · ')+(level<=-60?'≤−60':fmt(level))+' dB';
  }
</script>

<div class="harmonics">
  <div class="row">
    <select aria-label="Comparison axis" bind:value={view}>
      <option value="harmonics">Overtones · 1–{partials}</option>
      <option value="frequency">Frequency · Hz</option>
    </select>
    {#if frequency}
      <label>Hz <input aria-label="Frequency in Hz" type="number" min="20" max={limit} value={hz}
        onchange={e=>cursor=readInteger(e.currentTarget,hz)}/></label>
    {:else}
      <label>Partial <input aria-label="Partial" type="number" min="1" max={partials} value={partial}
        onchange={e=>partial=readInteger(e.currentTarget,partial)}/></label>
      {#if strike?.partials.some(m=>m.n===1)}
        <label><input type="checkbox" bind:checked={stretch}/> Follow {tracedC?'C':'B'} string stretch</label>
      {/if}
    {/if}
  </div>
  <svg role="img" aria-label={frequency?'Overlaid frequency levels':'Overlaid harmonic levels'} viewBox="0 0 600 100" preserveAspectRatio="none">
    <path d="M0 33H600M0 66H600" stroke="#444"/>
    <path d={'M'+x+' 0v100'} stroke="#aaa" stroke-dasharray="3"/>
    {#each paths as d,i}
      <path {d} stroke={ink[i]} fill="none" stroke-width="1.75" vector-effect="non-scaling-stroke"/>
    {/each}
  </svg>
  <small class="scale">{#each [0,.25,.5,.75,1] as p}<span>{frequency?Math.round(20+(limit-20)*p)+' Hz':'H'+Math.round(1+(partials-1)*p)}</span>{/each}</small>
  {#if frequency}
    <input type="range" aria-label="Inspect frequency" min="20" max={limit} value={hz} oninput={e=>cursor=e.currentTarget.valueAsNumber}/>
  {:else}
    <input type="range" aria-label="Inspect partial" min="1" max={partials} bind:value={partial}/>
  {/if}
  <div class="row">
    {#each rows as row,i}
      <strong style:color={ink[i]}>{'ABC'[i]} · {reading(row,i)}</strong>
    {/each}
  </div>
  <small>
    {#if frequency}
      Each 25 Hz band includes sound between partials. Short clips blur nearby peaks.
    {:else}
      Unclear pitches and analysis windows shorter than four cycles are omitted.
      {#if grid}The same model ratios are applied to each measured pitch. This does not measure the reference string’s stiffness.{/if}
    {/if}
    Levels span 0 to −60 dB relative to each recording’s energy in this section.
  </small>
  {#if !frequency&&strike}
    <small>{tracedC?'C':'B'} string model · H{partial} ·
      {#if mode}
        {fmt(mode.hz)} Hz · {energy?fmt(100*mode.energy/energy)+'% of initial energy':'no initial energy'}
        {#if strike.spatial} · pickup weight {fmt(mode.weight)}. Near-zero weights can suppress an excited mode.{/if}
      {:else}
        Mode absent from this simulation.
      {/if}
    </small>
  {/if}
  <details>
    <summary>Between harmonics above 5 kHz</summary>
    <div class="row">
      {#each rows as row,i}
        <strong style:color={ink[i]}>{'ABC'[i]} · {upperBand(row)}</strong>
      {/each}
    </div>
    <small>Share of upper-band power outside the ideal harmonic grid, including frequencies beyond H96. Shifted modes, contact and room noise can all contribute. The recording alone cannot establish the cause of a weak or missing peak.</small>
  </details>
</div>

<style>
  .harmonics{min-width:0;background:#292929;border:1px solid #414141;padding:10px;display:grid;gap:8px;grid-template-columns:minmax(0,1fr)}
  .row,label,.scale{display:flex;flex-wrap:wrap;align-items:center;gap:6px 12px}
  .scale{justify-content:space-between;font-size:11px;gap:2px}
  label{gap:5px}
  input,select{min-width:0;max-width:100%;min-height:32px;font-size:13px;accent-color:#7ec2b8}
  input[type=number]{width:75px}
  input[type=range]{width:100%;margin:0;min-height:20px}
  small{color:#c8c8c8;font-size:12px;line-height:1.5;overflow-wrap:anywhere}
  svg{display:block;width:100%;height:100px;background:#1a1b1b}
  summary{cursor:pointer;color:#bfdfd9;padding:5px 0}
</style>
