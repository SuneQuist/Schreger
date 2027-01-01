<script lang="ts">
  import { patchId,type Patch } from '../core/project';
  import { noteName } from '../core/instruments';
  import type { SearchResult } from '../audio/preset-search';
  import type { VerifiedPatch } from '../audio/preset-selection';
  let {report,current,disabled,onListen,onUse,onReference}:{
    report:SearchResult;current:Patch;disabled:boolean;onListen:(p:VerifiedPatch)=>void;
    onUse:(p:Patch)=>void;onReference:()=>void;
  }=$props();
  let selected=$state(0);
  let choice=$derived(report.choices[selected]);
  const initial=$derived(report.choices.find(r=>patchId(r.patch)===patchId(current)));
  const total=$derived(report.summaries.reduce((sum,b)=>sum+b.total,0));
  const cached=$derived(report.summaries.reduce((sum,b)=>sum+b.cached,0));
  const rendered=$derived(report.summaries.reduce((sum,b)=>sum+b.rendered,0));
  const first=$derived(report.probes[0]);
  const advice=$derived(report.advice);
  const number=(x:number)=>x.toFixed(2);
</script>
<div class="found" aria-label="Preset matches">
  <small>{noteName(first.key)} · velocity {first.velocity} · {report.screened.length} playable of {total} presets · {cached} cached probes · {rendered} new</small>
  <div class="summary">
    {#if advice.confidence==='low'}No clear recommendation
    {:else if initial===report.choices[0]}Keep the current sound
    {:else}Best verified fit · {report.choices[0].patch.name}{/if}
    <small>Preset confidence · {advice.confidence}. {advice.reason} {advice.next}</small>
    {#if advice.support}<small>The first choice beats the runner-up on {advice.support} of {advice.total} training notes.</small>{/if}
  </div>
  <div class="choices">
    {#each report.choices as c,i}
      <button {disabled} aria-pressed={selected===i} onclick={()=>selected=i}>
        <span>{c.patch.name}{initial===c?' · current':''}<small>{c.bank} · {c.patch.bankMSB}:{c.patch.bankLSB}:{c.patch.program}</small></span>
        <b>{number(c.score)}</b>
      </button>
    {/each}
  </div>
  <small>Lower is closer. Scores compare the rendered track with {report.measured.length===1?'the isolated reference':'each training note equally'}. Listen to the primary note below.</small>
  <div class="actions">
    <button {disabled} onclick={onReference}>Hear reference</button>
    <button {disabled} onclick={()=>onListen(choice)}>Hear preset</button>
    <button class="primary" disabled={disabled||choice===initial} onclick={()=>onUse(choice.patch)}>Use this sound</button>
  </div>
  <details>
    <summary>Profile and cache details</summary>
    <p>Dry score {number(choice.dry)} · verified {number(choice.score)}. The shortlist includes up to four alternatives plus the current preset when playable.</p>
    {#each choice.profiles as m,i}
      {@const probe=report.probes[i]}
      <p>{noteName(probe.key)} · velocity {probe.velocity} · {probe.durationMs} ms
        {#if m} · {Math.round(m.frames[0].centroid)} Hz attack centroid · {m.attack} ms rise · {m.level.toFixed(1)} dBFS peak window
        {:else} · No usable signal{/if}
      </p>
    {/each}
    {#each report.summaries as b}
      <small>{b.bank} · {b.usable}/{b.total} playable · {b.cached} reused · {b.rendered} measured</small>
    {/each}
    <p>Only dry measurements are cached locally. Use SoundFont libraries to refresh or clear them. Recheck the accepted sound with Deep to refine the model.</p>
  </details>
  {#each report.warnings as notice}<small>{notice}</small>{/each}
</div>
<style>
  .found,.choices,.summary,.choices span{display:grid;min-width:0;gap:8px;grid-template-columns:minmax(0,1fr)}
  .summary{color:inherit;font-size:15px;gap:3px}
  .choices{gap:4px}
  .choices button{display:flex;align-items:center;text-align:left;white-space:normal;gap:10px;justify-content:space-between;padding:8px 11px;height:auto}
  .choices span{gap:2px;overflow-wrap:anywhere}
  small,p{font-size:12px;color:#c0c6c6;line-height:1.45;display:block;margin:4px 0;overflow-wrap:anywhere}
  .choices small{margin:0}.choices b{font-variant-numeric:tabular-nums;font-weight:500}
  .choices button[aria-pressed=true]{border-color:#80d2bb;background:#203d39;color:#fff}
  .actions{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
  summary{cursor:pointer;color:#bbb}
</style>
