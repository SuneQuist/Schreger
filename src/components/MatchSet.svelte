<script lang="ts">
  import { noteName } from '../core/instruments';
  import { clamp, type Note, type Track } from '../core/project';
  import type { ReferenceTake } from '../audio/reference';
  import { formatNumber as fmt, readPreciseNumber } from '../ui/numbers';
  let {track,takes,disabled,add,change,listen}:{
    track:Track;takes:ReferenceTake[];disabled:boolean;
    add:(input:HTMLInputElement,id:string,validation:boolean)=>void;
    change:(takes:ReferenceTake[])=>void;listen:(take:ReferenceTake)=>void;
  }=$props();
  let query=$state(''), noteId=$state(''), role=$state('train');
  let file=$state<HTMLInputElement>();
  const label=(n:Note)=>noteName(n.key)+' · '+(n.articulation??'normal')+' · vel '+n.velocity+' · tick '+fmt(n.start);
  const items=$derived(track.notes.filter(n=>n.velocity>0).sort((a,b)=>a.start-b.start));
  const options=$derived(items.filter(n=>!query || label(n).toLowerCase().includes(query.trim().toLowerCase())).slice(0,100));
  const selected=$derived(options.find(n=>n.id===noteId)??options[0]);
  const paired=$derived(takes.map(take=>({take,n:items.find(n=>n.id===take.noteId)})));
  function update(i:number,values:Partial<ReferenceTake>){
    const row={...takes[i],...values};
    row.from=clamp(row.from,0,row.buffer.duration-.04);
    row.seconds=clamp(row.seconds,.04,Math.min(12,row.buffer.duration-row.from));
    change(takes.map((v,j)=>j===i?row:v));
  }
</script>

<details data-match-set>
  <summary>More reference notes · {takes.filter(t=>!t.validation).length+1} to fit · {takes.filter(t=>t.validation).length} to check</summary>
  <div class="content">
    <small>Pair a recording with a written note on this instrument. Each training take has equal influence, including A. Checks run only after the fit. More takes take longer.</small>
    {#if items.length}
      {#if items.length>100}
        <label>Filter by pitch, technique or tick<input type="search" bind:value={query} {disabled}/></label>
        <small>Showing the first 100 matches.</small>
      {/if}
      <label>Source note
        <select value={selected?.id} {disabled} onchange={e=>noteId=e.currentTarget.value}>
          {#each options as n (n.id)}<option value={n.id}>{label(n)}</option>{/each}
        </select>
      </label>
      <div class="line">
        <label>Role<select bind:value={role} {disabled}><option value="train">Train</option><option value="check">Check only</option></select></label>
        <input bind:this={file} type="file" aria-label="Additional reference" hidden accept=".wav,.mp3,audio/wav,audio/mpeg" {disabled}
          onchange={e=>selected&&add(e.currentTarget,selected.id,role==='check')}/>
        <button disabled={disabled||!selected||takes.length>=9} onclick={()=>file?.click()}>Add WAV or MP3</button>
      </div>
      <small>Choose recordings up to 30 seconds. Fit up to nine more excerpts of 12 seconds each. Clear the main recording to release all takes.</small>
    {:else}
      <small>Add a note in the piano roll to pair another recording.</small>
    {/if}
    {#each paired as {take,n},i}
      <div class="take">
        <strong>{take.name}</strong>
        <small>{n?label(n):'Note missing. Remove this take or restore the note.'}</small>
        <div class="line">
          <label>Start · ms<input type="number" step="1" min="0" max={1000*(take.buffer.duration-.04)} {disabled}
            value={fmt(1000*take.from)} onchange={e=>update(i,{from:readPreciseNumber(e.currentTarget,take.from*1000)/1000})}/></label>
          <label>Length · ms<input type="number" step="1" min="40" max={1000*Math.min(12,take.buffer.duration-take.from)} {disabled}
            value={fmt(1000*take.seconds)} onchange={e=>update(i,{seconds:readPreciseNumber(e.currentTarget,take.seconds*1000)/1000})}/></label>
          <label class="check"><input type="checkbox" {disabled} checked={take.validation} onchange={()=>update(i,{validation:!take.validation})}/>Check only</label>
        </div>
        <div class="line"><button {disabled} onclick={()=>listen(take)}>Hear trim</button><button {disabled} onclick={()=>change(takes.filter((_,j)=>i!==j))}>Remove take</button></div>
      </div>
    {/each}
  </div>
</details>

<style>
  details{background:#222727;border:1px solid #414a48;line-height:1.45;min-width:0}
  summary{cursor:pointer;padding:7px 10px;color:#bfdfd9}
  .content,.take{display:grid;grid-template-columns:minmax(0,1fr);gap:7px;overflow-wrap:anywhere;padding:0 10px 10px}
  .take{border-top:1px solid #485351;padding:8px 0 0}
  .line{display:flex;flex-wrap:wrap;gap:8px;align-items:end}
  label{display:grid;gap:4px;min-width:0}
  select,input{min-width:0;max-width:100%}
  input[type=number]{width:88px}
  .check{display:flex;align-items:center;align-self:center}
  small{color:#c1cecb}
</style>
