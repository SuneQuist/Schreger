<script lang="ts">
  import type { phraseDifference } from '../audio/phrase-difference';
  let {chart,labels}:{chart:ReturnType<typeof phraseDifference>;labels:string[]}=$props();
  const names=$derived([...labels,'Difference']);
  const change=$derived(chart.change);
</script>

<figure aria-label="Measured stereo waveforms" data-zoom={chart.zoom} data-db={change?.db}>
  {#each chart.rows as row,i}
    <span>{names[i]}{#if i===2 && chart.zoom>1} ×{chart.zoom}{/if}</span>
    <svg viewBox={'0 0 '+chart.size+' 36'} preserveAspectRatio="none" aria-hidden="true">
      {#if change}
        <rect x={chart.size*change.from/chart.duration} width={chart.size*(change.to-change.from)/chart.duration} height="36"/>
      {/if}
      <path d={'M0 18H'+chart.size} class="baseline"/>
      <path d={row}/>
    </svg>
  {/each}
  <div class="time"><span>0 s</span><span>{(chart.duration/2).toFixed(2)} s</span><span>{chart.duration.toFixed(2)} s</span></div>
  <figcaption>
    {#if change}
      <strong>Listen at {change.from.toFixed(2)}–{change.to.toFixed(2)} s.</strong>
      The shaded part has the largest change. The bottom row shows what differs after matching volume.
      {#if chart.zoom>1}Only the drawing is enlarged.{/if}
      <div>Difference level relative to the first take · {change.db.toFixed(1)} dB RMS</div>
    {:else if chart.identical}
      Both takes are identical. These settings leave this phrase unchanged.
    {:else}
      The difference disappears when the two takes are matched in volume.
    {/if}
  </figcaption>
</figure>
<style>
  figure{display:grid;grid-template-columns:auto minmax(0,1fr);align-items:center;gap:3px 8px;
    color:var(--secondary-text);margin:0;font-size:12px;line-height:1.42;font-variant-numeric:tabular-nums}
  svg{display:block;width:100%;height:34px;background:var(--background);border-radius:3px}
  path{fill:none;stroke:var(--accent);stroke-width:1}
  svg:first-of-type path{stroke:var(--secondary-text)}
  svg:last-of-type path{stroke:var(--marker)}
  rect{fill:var(--marker);opacity:.2}
  .baseline{opacity:.42}
  .time{grid-column:2;display:flex;justify-content:space-between;font-size:11px;color:var(--muted)}
  figcaption{grid-column:1/-1;margin-top:3px}
  strong{color:var(--text);font-weight:600}
  figcaption div{margin-top:3px;color:var(--muted)}
  @media(forced-colors:active){path{stroke:CanvasText!important}rect{fill:Highlight}}
</style>
