<script lang="ts">
  import {isLocked, panelLock, type MatchField, type MatchScope} from '../audio/match-fields';
  let {fields,scope,locked,disabled,onchange}:{
    fields:MatchField[];scope:MatchScope;locked:string[];disabled:boolean;onchange:(next:string[])=>void;
  }=$props();

  let total=$derived(fields.filter(f=>isLocked(f,locked)).length);
  let groups=$derived.by(()=>{
    const panels=new Map<string,MatchField[]>();
    for(const f of fields){
      for(const panel of [f.panel,f.alsoIn]){
        if(!panel)continue;
        if(!panels.has(panel))panels.set(panel,[]);
        panels.get(panel)!.push(f);
      }
    }
    return [...panels].map(([panel, list])=>{
      const key=panelLock(panel);
      const knobs=list.map(f=>{
        const other=f.panel===panel?f.alsoIn:f.panel;
        return {f,linked:other && locked.includes(panelLock(other))?other:undefined};
      });
      return {panel,key,knobs,frozen:locked.includes(key)};
    });
  });
  function toggle(id:string){
    onchange(locked.includes(id)?locked.filter(k=>k!==id):[...locked,id]);
  }
</script>

<details data-match-locks>
  <summary>Parameter locks · {total} of {fields.length} locked</summary>
  <div class="tools">
    <button disabled={disabled||total===fields.length} onclick={()=>onchange([...new Set([...locked,...fields.map(f=>f.id)])])}>Lock all knobs</button>
    <button disabled={disabled||!locked.length} onclick={()=>onchange([])}>Clear all locks</button>
    <small>Checked settings stay fixed. Locks follow this instrument across matching depths in this tab.</small>
  </div>
  <div class="groups">
    {#each groups as {panel,key,knobs,frozen} (panel)}
      <div class="group">
        <label class="panel">
          <input type="checkbox" aria-label={'Lock '+panel+' panel'} {disabled} checked={frozen} onchange={()=>toggle(key)}/>
          {panel}
        </label>
        <div class="knobs">
          {#each knobs as {f,linked} (f.id)}
            <label>
              <input type="checkbox" aria-label={'Lock '+panel+' '+f.label} disabled={disabled||frozen||!!linked}
                checked={isLocked(f,locked)} onchange={()=>toggle(f.id)}/>
              <span>{f.label}{#if scope==='combined'&&!f.note}<small> · shared</small>{/if}
                {#if linked && !frozen}<small> · locked in {linked}</small>{/if}</span>
            </label>
          {/each}
        </div>
      </div>
    {/each}
  </div>
</details>

<style>
  details{min-width:0;background:#222727;border:1px solid #414a48;line-height:1.4}
  summary{cursor:pointer;padding:7px 10px;color:#bfdfd9}
  .tools,.groups{padding:0 10px 8px;display:flex;flex-wrap:wrap;gap:6px;align-items:center}
  .groups{display:block;max-height:min(350px,45vh);overflow:auto;overscroll-behavior:contain}
  .group{border-top:1px solid #414a48;padding:5px 0}
  .knobs{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(158px,100%),1fr));gap:1px 8px}
  label{display:flex;align-items:center;gap:6px;min-height:26px;overflow-wrap:anywhere;min-width:0;font-size:12px}
  label.panel{color:#a6e3d6;font-weight:600;font-size:13px}
  input[type=checkbox]{margin:0;accent-color:#89d9ca;width:15px;height:15px;flex-shrink:0}
  label:has(input:enabled){cursor:pointer}
  label:has(input:disabled){opacity:.7}
  small{color:#b4bfbe;font-size:12px}
  @media (pointer:coarse){label{min-height:36px}}
</style>
