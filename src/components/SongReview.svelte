<script lang="ts">
  import { changedSettings, type SongCheck, type SongSessions } from '../audio/song-context';
  import { noteName } from '../core/instruments';
  import { formatNumber as fmt } from '../ui/numbers';

  let {plan,original,adjusted,reference,preview,disabled,active,oncheck,onplay,reach,alternative,alternativeLabel}:{
    reach?:string; alternative?:SongCheck; alternativeLabel?:string;
    plan:SongSessions; original?:SongCheck; adjusted?:SongCheck;
    reference?:SongCheck['songMeter']; preview?:SongCheck['songMeter'];
    disabled:boolean; active:string; oncheck:()=>void;
    onplay:(kind:'phrase'|'selected',index:number)=>void;
  }=$props();
  const changes=$derived(changedSettings(plan.details.preview,plan.details.scheduled));
  const differs=$derived(changedSettings(plan.details.selected,plan.details.scheduled));
  const hits=$derived([
    ['Preview',plan.details.preview],['Selected',plan.details.selected],['Song',plan.details.scheduled]
  ] as const);
  const rows=$derived([
    ['A · Reference',reference],['C · Preview',preview],
    ['B · Selected',original?.selectedMeter],['C · Selected',adjusted?.selectedMeter],
    ['B · Song',original?.songMeter],['C · Song',adjusted?.songMeter],
    [alternativeLabel+' · Selected',alternative?.selectedMeter],
    [alternativeLabel+' · Song',alternative?.songMeter]
  ] as const);
</script>

<div class="context" data-song-check>
  <div class="buttons">
    <strong>Performance check{reach?' · '+reach:''}</strong>
    <button class="play" disabled={disabled} aria-pressed={active==='phrase1'}
      onclick={()=>adjusted ? onplay('phrase',1) : oncheck()}>In song</button>
    {#if adjusted && original}
      <button disabled={disabled} aria-pressed={active==='phrase0'} onclick={()=>onplay('phrase',0)}>Original in song</button>
    {/if}
  </div>
  <small>Tick {plan.tick} · {plan.inferred?'Closest velocity at this pitch':plan.count===1?'One note':plan.count+' notes'} · First strike</small>
  {#if changes.length}
    <strong class="warning">Preview and song differ in {changes.join(', ')}.</strong>
  {/if}
  <div class="hits">
    {#each hits as [name,hit]}
      <div>
        <b>{name}</b>
        <span>{noteName(hit.key)} · {hit.technique}{hit.fret===0?' · Open':hit.fret!==undefined?' · Fret '+hit.fret:''}</span>
        <small>{hit.blend}% model · {fmt(hit.durationMs??0)} ms · Velocity {hit.writtenVelocity}{hit.velocity!==hit.writtenVelocity?' → '+hit.velocity:''}</small>
        {#if changes.includes('preset')}<small>{hit.preset}</small>{/if}
      </div>
    {/each}
  </div>
  {#if differs.length}<small class="warning">The isolated selection also differs from playback in {differs.join(', ')}.</small>{/if}
  {#if adjusted && original}
    {@const delta=adjusted.songMeter.balance-original.songMeter.balance}
    <div class="buttons">
      <button disabled={disabled} aria-pressed={active==='selected0'} onclick={()=>onplay('selected',0)}>B · Selected notes</button>
      <button disabled={disabled} aria-pressed={active==='selected1'} onclick={()=>onplay('selected',1)}>C · Selected notes</button>
    </div>
    <small data-song-ready>
      {#if Math.abs(delta)<.00005}The song’s spectral balance is unchanged.
      {:else}In the song, C’s spectral balance is {fmt(Math.abs(delta)*100)} points {delta<0?'closer to':'farther from'} A than B’s.{/if}
      {#if adjusted.songMeter.correlation<original.songMeter.correlation-.0005}<span class="warning">Waveform correlation fell in the mix.</span>{/if}
      The check leaves the ranking unchanged.
    </small>
    <div class="table">
      <table aria-label="Performance check against the reference">
        <thead><tr><th>Audio</th><th>Hz</th><th>&gt;1 kHz</th><th>Corr.</th><th>Balance ↓</th></tr></thead>
        <tbody>
          {#each rows as [name,row]}
            {#if row}<tr><th>{name}</th><td>{Math.round(row.brightness)}</td><td>{fmt(row.high)}%</td><td>{row.correlation.toFixed(3)}</td><td>{fmt(100*row.balance)}</td></tr>{/if}
          {/each}
        </tbody>
      </table>
    </div>
    <small>Brightness, treble share, aligned waveform correlation and spectral balance error against A. Song measurements start at the written beat and include tails, other parts and mix processing. Playback includes {Math.round(adjusted.pre*1000)} ms before that beat.
      {#if adjusted.seek>0}The transport starts two seconds earlier. Older tails may differ.{/if}
      Model percentages are control settings.
    </small>
  {:else}
    <small>In song renders B and C on the selection and in the full mix. Hear the adjusted phrase first, then switch to the original.</small>
  {/if}
</div>

<style>
  .context {display:grid;grid-template-columns:minmax(0,1fr);gap:8px;min-width:0;padding:10px;background:#232c2c;border:1px solid #455451;overflow-wrap:anywhere}
  strong,b {font-weight:500;color:#a6e3d6}
  .buttons {display:flex;align-items:center;gap:8px;flex-wrap:wrap}
  .buttons strong {margin-right:auto}
  .play {background:#324641;border-color:#587d74;color:#b5eddf}
  button[aria-pressed=true] {outline:1px solid #89d9ca}
  .hits {display:grid;grid-template-columns:repeat(auto-fit,minmax(min(150px,100%),1fr));gap:7px}
  .hits>div {display:grid;align-content:start;gap:3px;padding:7px;background:#1f2424}
  .warning {color:#ebbd7a}
  small {font-size:12px;line-height:1.45;color:#c3cecc}
  .table {overflow:auto}
  table {width:100%;border-collapse:collapse;font-size:12px;white-space:nowrap;overflow-wrap:normal}
  th,td {padding:5px 4px;border-bottom:1px solid #444f4c;text-align:right;font-weight:400}
  th {color:#b4d7cf}
  th:first-child {text-align:left}
</style>
