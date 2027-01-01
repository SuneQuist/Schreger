<script lang="ts">
  import AttackMotion from './AttackMotion.svelte';
  import PhaseTable from './PhaseTable.svelte';
  import { formatNumber as fmt } from '../ui/numbers';
  import { objectiveKeys, type Objective } from '../audio/match-objectives';
  import type { MatchDiagnostics, MatchResult } from '../audio/match-reference';
  import type { SpectrumProfile } from '../audio/match-spectrum';
  import type { auditionInfo } from '../audio/reference';

  let {data,result,objectives,info,settings,disabled,checksPending,onlisten,displayThreshold}:{
    data:MatchDiagnostics; result:MatchResult; objectives:Record<Objective,[string,string]>;
    info?:ReturnType<typeof auditionInfo>; settings:Record<string,unknown>; disabled:boolean;
    checksPending:boolean; onlisten:(i:number,j:number)=>void; displayThreshold:number;
  }=$props();
  const points=(n:number)=>fmt(100*n);
  const penaltyNames={movement:'Movement',limits:'Extremes',complexity:'Extra changes',resonance:'Resonance'};
  const terms=Object.keys(penaltyNames) as (keyof typeof penaltyNames)[];
  const repeated=$derived(Object.entries(data.attemptedLimits).filter(([,n])=>n>1));
  const training=$derived(data.examples.filter(e=>!e.validation));
  const aural=$derived(training.filter(r=>r.after.auditoryWeight));
  const lost=$derived(data.examples.filter(e=>e.after.error-e.before.error>=displayThreshold).length);
  const changes=$derived.by(()=>{
    const a=result.initialComponents, b=result.components;
    if(!a || !b)return [];
    return objectiveKeys.map(k=>({name:objectives[k][0],delta:b[k]-a[k]}))
      .filter(c=>Math.abs(c.delta)>=displayThreshold)
      .sort((x,y)=>Math.abs(y.delta)-Math.abs(x.delta));
  });
  const closer=$derived(changes.filter(c=>c.delta<0).map(c=>c.name+' '+points(c.delta)));
  const farther=$derived(changes.filter(c=>c.delta>0).map(c=>c.name+' +'+points(c.delta)));
  const phaseTakes=$derived(data.examples.filter(e=>e.phaseBefore || e.phaseAfter));
  let take=$state(0), after=$state(true);
  const takeIndex=$derived(Math.min(take,phaseTakes.length-1));
  const focus=$derived(phaseTakes[takeIndex]);
  const showAfter=$derived(!!focus?.phaseAfter && (after || !focus?.phaseBefore));
  const motionTake=$derived(showAfter?focus?.after:focus?.before);
  const comparison=$derived(showAfter?focus?.phaseAfter:focus?.phaseBefore);
  const entries=$derived(data.examples.map(entry=>({
    entry,a:entry.before,b:entry.after,weight:objectiveKeys.reduce((n,k)=>n+entry.before.weights[k],0),
    windows:entry.before.target?.map((a,w)=>[a,entry.before.spectrum![w],entry.after.spectrum![w]])??[]
  })));
  // Keep the measurements per take. Averaging signed attacks can hide a
  // reversal on one note, and the check-only recordings never enter a fit.
  let reading=$state(0);
  const measured=$derived(data.presetSearch?entries[reading]??entries[0]:undefined);
  // The gates are measured independently in A, B and C. Subtract within
  // each take so a change of playback latency cannot mimic a slower rise.
  const timings=$derived(measured?[
    measured.a.motion?.a??measured.b.motion?.a,measured.a.motion?.b,measured.b.motion?.b
  ]:[]);
  const sustained=$derived(timings.flatMap((m,i)=>m?.strike&&!m.strike.fallback?['ABC'[i]]:[]));
  const measures=$derived.by(()=>{
    if(!measured)return [];
    const {a,b,windows}=measured;
    type Score=typeof a;
    const show=(v:number|null|undefined,digits:number)=>v==null?'—':v.toFixed(digits);
    const correlation=(label:string,read:(s:Score)=>number|null|undefined)=>{
      const x=read(a),y=read(b);
      return {label,target:'',before:show(x,3),after:show(y,3),warn:x!=null&&y!=null&&x-y>=.02};
    };
    const rows=[
      correlation('Whole note',s=>s.wave?.correlation),
      correlation('Fixed attack',s=>s.motion?.fixed?.full),
      ...[1,5,10].map(p=>correlation(p+'% onset',s=>s.motion?.onsets.find(g=>g.percent===p)?.correlation))
    ];
    for(const percent of [5,10]){
      const [ref,x,y]=timings.map(m=>{
        const start=m?.gates.find(g=>g.percent===1)?.onsetMs;
        const end=m?.gates.find(g=>g.percent===percent)?.onsetMs;
        if(start==null||end==null||end<start||!Number.isFinite(end-start))return;
        return end-start;
      });
      rows.push({label:'Rise 1–'+percent+'% · ms',target:ref?.toFixed(2)??'',
        before:x?.toFixed(2)??'',after:y?.toFixed(2)??'',
        warn:ref!=null&&x!=null&&y!=null&&Math.abs(y-ref)-Math.abs(x-ref)>=.5-1e-9});
    }
    // Compare the same passband and only single-strike measurements.
    const frame=windows[0];
    if(windows.length===1&&frame.every(s=>s.power>0&&s.upperHz===frame[0].upperHz)){
      const spectral=(label:string,read:(s:SpectrumProfile)=>number,digits:number,limit:number)=>{
        const [ref,x,y]=frame.map(read);
        rows.push({label,target:show(ref,digits),before:show(x,digits),after:show(y,digits),
          warn:Math.abs(y-ref)-Math.abs(x-ref)>=limit});
      };
      spectral('Centroid · Hz',s=>s.centroidHz,0,20);
      const first=data.edges.indexOf(1000);
      if(first>=0&&frame[0].upperHz>1000)
        spectral('Above 1 kHz · %',s=>100*s.shares.slice(first).reduce((sum,n)=>sum+n,0),2,.5);
    }
    return rows;
  });
  const cautions=$derived(measures.filter(r=>r.warn).map(r=>r.label));
  function hf(s:SpectrumProfile){
    if(s.highChangeDb===null)return '—';
    return fmt(s.highChangeDb)+' dB'+(s.highReliable?'':' *');
  }
  function save(){
    const report={...data,settings:data.settings,render:settings,firstAttack:info,checksPending,
      trials:result.trials,changes:result.rows,initialError:result.initialError,error:result.error,
      sharedFingerprint:result.patch.prints?.shared,noteFingerprints:Object.fromEntries(result.patch.prints?.local??[])};
    const url=URL.createObjectURL(new Blob([JSON.stringify(report,null,2)],{type:'application/json'}));
    const a=document.createElement('a');
    a.href=url;
    a.download='schreger-deep-match.json';
    a.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
</script>

<div class="report" data-deep-report>
  <div class="summary">
    <strong>Deep score · {points(result.initialError)} → {points(result.error)}</strong>
    <button onclick={save}>Save report</button>
  </div>
  <small>Measured error {points(data.before)} → {points(data.after)} &nbsp; + &nbsp; naturalness penalty {points(data.initialCost.total)} → {points(data.cost.total)}. Lower is closer. Listen to judge the result.</small>
  <small>{data.coordinated} coordinated {data.coordinated===1?'trial':'trials'} · Changes in mean training error of at least {points(displayThreshold)} points are highlighted.</small>
  {#if aural.length}
    <details>
      <summary>Auditory bands · {aural.length} {aural.length===1?'take':'takes'}</summary>
      <small>Short windows trace the attack, then longer ones compare sustained colour. Nearby strong frequencies reduce the influence of quiet ones. These scores estimate differences in the recording.</small>
      {#each aural as {label,before,after}}
        <small>{label} · acoustic {points(before.classic)} → {points(after.classic)}
          · auditory {points(before.auditoryError!)} → {points(after.auditoryError!)} · weight {points(after.auditoryWeight)}%</small>
      {/each}
    </details>
  {/if}
  {#if data.presetSearch}
    {@const search=data.presetSearch}
    <div data-deep-presets class="preset-fits">
      <strong>{search.original.name} → {search.selected.name} · {search.bank}</strong>
      {#if search.interim}
        <small class="warn" data-interim>Early preview from training takes. The search was stopped before the final comparison.
          {#if search.pendingChecks}Check-only takes have not been evaluated.{/if}</small>
      {/if}
      <small>{search.screened} playable presets · {result.trials} of {search.budget} refinement trials · {search.verificationRenders} extra screening renders</small>
      {#if search.screening}
        <small>Confidence before refinement · {search.screening.confidence}. {search.screening.reason} Deep can favour another preset after fitting.</small>
      {/if}
      {#if search.profiles}<small>SoundFont probes · {search.profiles.cached} reused · {search.profiles.rendered} measured</small>{/if}
      {#each search.runs as run}
        {#if run.limit}
          <small>{run.patch.name} · {run.bank} · {run.trials} trials · r {run.correlation.toFixed(3)}
            {#if run.bestCorrelation!==undefined} → {run.bestCorrelation.toFixed(3)}{:else if run.trials||!search.interim} · no qualifying improvement{:else} · pending{/if}
            {#if run.earlyStop} · shortened exploration after {run.earlyStop} trials{/if}
            {#if run.reallocated} · tested with spare trials{/if}</small>
        {/if}
      {/each}
      <small>Preset rows show mean signed correlation across training takes. Each choice must improve the original Deep error with and without the naturalness penalty. {search.waveformProtection?'The original main and mean waveform scores are protected.':'Waveform protection is off.'}</small>
      {#each search.warnings as warning}<small>{warning}</small>{/each}
      {#if measured}
        {#if entries.length>1}
          <label>Measurements for
            <select value={entries.indexOf(measured)} onchange={e=>reading=+e.currentTarget.value}>
              {#each entries as {entry},i}
                <option value={i}>{entry.validation?'Check only':'Training'} · {entry.label}</option>
              {/each}
            </select>
          </label>
        {/if}
        <table class="comparison" aria-label="Preset measurements">
          <caption>{measured.entry.validation?'Check only':'Training'} · {measured.entry.label}</caption>
          <thead><tr><th scope="col">Against A</th><th scope="col">B · Before</th><th scope="col">C · After</th></tr></thead>
          <tbody>
            {#each measures as row}
              <tr><th scope="row">{row.label}{#if row.target}<small>A · {row.target}</small>{/if}</th>
                <td>{row.before}</td><td class:warn={row.warn}>{row.after}</td></tr>
            {/each}
          </tbody>
        </table>
        {#if sustained.length}
          <small data-sustained-gates>10% uses a sustained crossing for {sustained.join(', ')}.</small>
        {/if}
        {#if cautions.length}
          <small class="warn" data-preset-caution>Farther from A · {cautions.join(' · ')}</small>
        {/if}
        <small>Signed r compares the whole note and the first 10 ms at each attack marker. Rise measures time from 1% of peak to each higher threshold. A dash or blank means no reading. Warnings mark a drop of 0.02 or more in r, or a gap that grew by at least 0.5 ms, 20 Hz or 0.5 percentage points.</small>
      {/if}
    </div>
  {/if}
  {#if data.finalReview}
    <small>Final review · {data.finalReview.selected} · previous measured error {points(data.finalReview.originalRaw)} · previous total {points(data.finalReview.originalPenalized)}</small>
  {/if}
  {#if data.branches?.length}
    <details>
      <summary>Joint refinement · {data.branches.length} starting points</summary>
      <small>Each branch refits its own attack and harmonics. The final choice must also pass the onset and penalty checks.</small>
      <table>
        <thead><tr><th>Branch</th><th>Trials</th><th>Raw start</th><th>Raw end</th></tr></thead>
        <tbody>
          {#each data.branches as b}
            <tr><th>{b.label}</th><td>{b.end-b.start}</td><td>{points(b.initial)}</td><td>{points(b.final)}</td></tr>
          {/each}
        </tbody>
      </table>
      {#each data.branches as b}
        <details>
          <summary>{b.label} · {b.seedTrial} → {b.selectedTrial}{b.protectedSeed?' · preserved attack':''}</summary>
          {#if b.seedFixed!=null && b.fixed!=null && b.seedStrike!=null && b.strike!=null}
            <small>Fixed {b.seedFixed.toFixed(4)} → {b.fixed.toFixed(4)} · Main strike {b.seedStrike.toFixed(4)} → {b.strike.toFixed(4)}</small>
          {/if}
          {#if b.penalized!=null}<small>Including penalties · {points(b.penalized)} points</small>{/if}
          {#if b.allocation}
            <small>{Object.entries(b.allocation).map(([k,n])=>k+' × '+n).join(' · ')}</small>
          {/if}
        </details>
      {/each}
    </details>
  {/if}
  {#if data.tradeOff}
    <strong>Audition alternative · This take trades a small loss at 10% onset for improvements elsewhere. The main result keeps onset protection.</strong>
  {/if}
  {#if data.onsetRejected || data.onsetTrades}
    <small>10% onset protection · {data.onsetRejected} rejected · {data.onsetTrades} considered for audition · {data.onsetFrontier} retained.</small>
    <small>Reasons by take · {Object.entries(data.onsetReasons).map(([k,n])=>(k==='outsideTolerance'?'outside measured tolerance':k)+' × '+n).join(' · ')}</small>
  {/if}
  {#if closer.length}<small class="better">Closer · {closer.join(' · ')}</small>{/if}
  {#if farther.length}<small class="warn">Farther · {farther.join(' · ')}</small>{/if}
  {#if checksPending}<small class="warn">Early preview. Check recordings have not been evaluated.</small>{/if}
  {#if lost}<small class="warn">{lost} {lost===1?'take moved':'takes moved'} further away. Review the individual results.</small>{/if}
  {#if data.cost.pairs}<small class="warn">{data.cost.pairs} close boost/cut {data.cost.pairs===1?'pair':'pairs'} in the active fingerprint settings. Before the fit · {data.initialCost.pairs}.</small>{/if}
  {#if comparison}
    <div class="phase-bar">
      {#if phaseTakes.length>1}
        <label>Comparison take
          <select value={takeIndex} onchange={e=>take=+e.currentTarget.value}>
            {#each phaseTakes as item,i}
              <option value={i}>{item.validation?'Check':'Train'} · {item.label}</option>
            {/each}
          </select>
        </label>
      {/if}
      <div role="group" aria-label="Compare with reference">
        <button aria-pressed={!showAfter} disabled={!focus.phaseBefore} onclick={()=>after=false}>B · Before</button>
        <button aria-pressed={showAfter} disabled={!focus.phaseAfter} onclick={()=>after=true}>C · After</button>
      </div>
    </div>
    <PhaseTable {comparison}/>
    {#if motionTake?.motion}
      <AttackMotion report={motionTake.motion} latencyMs={motionTake.latencyMs} correctedMs={motionTake.correctedMs} side={showAfter?'C':'B'}/>
    {:else}
      <small>Use one isolated note per take for attack timing and phase measurements.</small>
    {/if}
  {/if}
  <details>
    <summary>Score breakdown · {training.length} training · {data.examples.length-training.length} checked</summary>
    <small>Each take uses the sum of weighted errors divided by the sum of its effective weights. The score averages training takes with measurable priorities equally, then adds the penalty once. Values below are rounded. The JSON report preserves full precision.</small>
    <table>
      <thead><tr><th>Penalty</th><th>B</th><th>C</th></tr></thead>
      <tbody>{#each terms as k}
        <tr><th>{penaltyNames[k]}</th><td>{points(data.initialCost.terms[k])}</td><td>{points(data.cost.terms[k])}</td></tr>
      {/each}</tbody>
    </table>
    <small>Unlocked controls at a limit · {data.cost.limits.join(', ')||'None'}</small>
    {#if repeated.length}<small>Repeated boundary trials · {repeated.map(([key,n])=>key+' × '+n).join(', ')}</small>{/if}
    {#each entries as {entry,a,b,weight},i}
      <div class="entry">
        <b>{entry.validation?'Check only':'Train'} · {entry.label}</b>
        {#if weight}
          <span class={{warn:b.error-a.error>=displayThreshold}}>Error {points(a.error)} → {points(b.error)}</span>
        {:else}
          <span>Unscored</span>
        {/if}
        {#if i}
          <div class="summary">
            {#each ['A','B','C'] as label,j}
              <button {disabled} onclick={()=>onlisten(i,j)}>Hear {label}</button>
            {/each}
          </div>
        {/if}
        <small>Pitch confidence {points(a.confidence)}%. {a.resolved?.some(r=>!r)?'Some windows use band estimates because the pitch is unresolved or percussive.':''}
          {data.live?'Live recording weights applied.':''}</small>
        {#if !weight}
          <small>No evidence for these priorities in this take.</small>
        {:else}
        <details>
          <summary>Effective weights and contributions</summary>
          <table>
            <thead><tr><th>Quality</th><th>Weight</th><th>B</th><th>C</th></tr></thead>
            <tbody>{#each objectiveKeys as k}
              <tr><th>{objectives[k][0]}</th><td>{fmt(a.weights[k])}</td><td>{points(a.components![k]*a.weights[k]/weight)}</td>
                <td class={{warn:(b.components![k]-a.components![k])*a.weights[k]/weight>=displayThreshold}}>{points(b.components![k]*a.weights[k]/weight)}</td></tr>
            {/each}</tbody>
          </table>
        </details>
        {/if}
      </div>
    {/each}
  </details>
  <details>
    <summary>Spectral balance and decay · A / B / C</summary>
    <small>5–20 kHz change compares 80–180 ms with 0–40 ms from onset. An asterisk marks weak evidence. A dash means the interval or bandwidth was unavailable.</small>
    {#each entries as {entry,windows}}
      {#each windows as [a,b,c],w}
        <table>
          <caption>{entry.label} · window {w+1}</caption>
          <thead><tr><th>Measurement</th><th>A</th><th>B</th><th>C</th></tr></thead>
          <tbody>
            <tr><th>5–20 kHz change</th>{#each [a,b,c] as s}<td>{hf(s)}</td>{/each}</tr>
            <tr><th>Centroid · Hz</th>{#each [a,b,c] as s}<td>{fmt(s.centroidHz)}</td>{/each}</tr>
            <tr><th>95% roll-off · Hz</th>{#each [a,b,c] as s}<td>{fmt(s.rolloffHz)}</td>{/each}</tr>
            {#each a.shares as _,j}
              <tr><th>{data.edges[j]}–{data.edges[j+1]} Hz</th>
                {#each [a,b,c] as s}<td>{data.edges[j+1]>s.upperHz?'—':points(s.shares[j])+'%'}</td>{/each}
              </tr>
            {/each}
          </tbody>
        </table>
      {/each}
    {/each}
  </details>
</div>

<style>
  .preset-fits{display:grid;grid-template-columns:minmax(0,1fr);min-width:0;gap:4px;overflow-wrap:anywhere;border-left:2px solid #80d2bb;padding:6px 10px}
  .preset-fits label{display:grid;gap:3px;min-width:0;margin-top:5px}
  .comparison{margin:0}
  .comparison th:first-child{width:44%}
  .comparison th small{font-size:11px;color:#e5c28e}
  .report,.entry{display:grid;grid-template-columns:minmax(0,1fr);gap:7px;overflow-wrap:anywhere;line-height:1.45}
  .summary{display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap}
  .entry{border-top:1px solid #485351;margin-top:8px;padding-top:8px}
  .phase-bar,.phase-bar>div{display:flex;flex-wrap:wrap;align-items:end;gap:6px;min-width:0}
  .phase-bar label{flex:1 1 190px;display:grid;gap:4px;min-width:0}
  select,button{min-width:0;max-width:100%;min-height:32px;overflow-wrap:anywhere;font-size:13px}
  select{width:100%}
  button[aria-pressed=true]{background:#354a50;color:#b9f4f3;outline:1px solid #79a8bc}
  .better{color:#a6e3d6}
  .warn{color:#f3b998}
  small{display:block;color:#bbc8c6}
  details{background:#202525;padding:5px 8px;min-width:0}
  summary{cursor:pointer;color:#b8e3da}
  table{font-variant-numeric:tabular-nums;width:100%;margin:7px 0;border-collapse:collapse;font-size:12px;table-layout:fixed}
  th,td{font-weight:400;text-align:right;padding:4px 2px;border-top:1px solid #3c4544}
  th:first-child,caption{width:37%;text-align:left;color:#c5d0ce}
  caption{width:100%;color:#e5c28e;padding:5px 0}
</style>
