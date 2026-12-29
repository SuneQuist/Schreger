<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { formatNumber } from '../ui/numbers';
  import { soundHelp } from '../ui/sound-help';
  import { backgrounds } from '../audio/ambience';
  import DrumMic from './DrumMic.svelte';
  import type { Project } from '../core/project';
  import {
    directKit, SPACE_PRESETS, SURFACES, GEOMETRIES, PERSPECTIVES, spacePreset, placementFor, withPerspective,
    sourceDistance, acoustics, usesSpace, type Placement, type Receiver, type RecordingSpace,
    type Geometry, type Perspective, type SpacePreset, type Surface
  } from '../core/space';

  let { project, trackId, disabled, onDrumRoom, onChange, onPreview }:{
    project:Project; trackId:string; disabled:boolean;
    onDrumRoom:(id:string,inRoom:boolean)=>void;
    onChange:(s:RecordingSpace)=>void; onPreview:(s?:RecordingSpace)=>void;
  }=$props();

  type Layer=NonNullable<RecordingSpace['ambience']>;
  const idle={...spacePreset(),enabled:false};
  const materials=[['walls','Walls'],['floor','Floor'],['ceiling','Ceiling']] as const;
  const properties=[
    ['width','Width',2,160,.1,' m'],['length','Length',2,200,.1,' m'],['height','Ceiling height',2,50,.1,' m'],
    ['occupancy','Furnishing & audience'],['scattering','Scattering'],['air','Air absorption'],
    ['early','Early reflections'],['late','Late reverb'],['preDelay','Pre-delay',0,100,1,' ms'],
    ['decay','Decay'],['stereo','Stereo width']
  ] as const;
  let draft=$state.raw<RecordingSpace>();
  let s=$derived(draft ?? project.space ?? idle);
  let sources=$derived([...project.tracks,...project.audioTracks ?? []]);
  let selected=$state(untrack(()=>Math.max(0,sources.findIndex(t=>t.id===trackId))));
  // Negative indices are reserved for receivers, so arbitrary project IDs
  // (including "mic" and "listener") can never collide with them.
  let index=$derived(selected>=sources.length ? 0 : selected);
  const position=(i:number):Placement|Receiver=>i===-1?s.listener:i===-2?s.mic:
    placementFor(s,sources[i].id,i,sources.length);
  const name=(i:number)=>i===-1?'Listener / main mic':i===-2?'Room mic B':sources[i].name;
  let kit=$derived(index>=0 && project.tracks[index]?.instrument.isDrum ? project.tracks[index] : undefined);
  let direct=$derived(kit && directKit(kit));
  let point=$derived(position(index));
  let focused=$derived(index<0 ? 0 : index);
  let source=$derived(position(focused) as Placement);
  let receiver=$derived(index===-2 ? s.mic : s.listener);
  let info=$derived(acoustics(s));
  let distance=$derived(sourceDistance(s,source,receiver));
  let ambience=$derived<Layer>(s.ambience ?? {kind:'tone',level:0});
  let floor:HTMLDivElement;
  let gesture:{id:number;startX:number;startY:number;point:Placement|Receiver;box:DOMRect}|undefined;
  let pending=0;
  let origin:RecordingSpace|undefined;
  const clamp=(n:number)=>Math.round(Math.max(0,Math.min(100,n))*10)/10;
  function preview(value:RecordingSpace) {
    if(disabled) return;
    if(!draft) origin=project.space;
    draft=value;
    if(!pending) pending=requestAnimationFrame(()=>{
      pending=0;
      if(draft) onPreview(draft);
    });
  }
  function finish(value?:RecordingSpace) {
    if(pending) cancelAnimationFrame(pending);
    pending=0;
    gesture=undefined;
    draft=undefined;
    if(value && !disabled) onChange(value);
    else onPreview(project.space);
  }
  function commit(){ if(draft) finish(draft); }
  onDestroy(()=>{if(draft) finish()});
  $effect(()=>{
    if(draft && (origin!==project.space || disabled)) untrack(()=>finish());
  });
  function move(patch:Partial<Placement & Receiver>) {
    if(index>=0) return {...s,sources:{...s.sources,[sources[index].id]:{...source,...patch}}};
    return {...s,perspective:'custom' as const,[index===-1?'listener':'mic']:{...receiver,...patch}};
  }
  function begin(e:PointerEvent & {currentTarget:HTMLButtonElement},i:number) {
    if(!e.isPrimary || e.button!==0 || disabled) return;
    selected=i;
    gesture={id:e.pointerId,startX:e.clientX,startY:e.clientY,point:position(i),box:floor.getBoundingClientRect()};
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function drag(e:PointerEvent){
    const g=gesture;
    if(!g || g.id!==e.pointerId) return;
    preview(move({x:clamp(g.point.x+100*(e.clientX-g.startX)/g.box.width),
      y:clamp(g.point.y+100*(e.clientY-g.startY)/g.box.height)}));
  }
  function end(e:PointerEvent){
    if(gesture?.id!==e.pointerId) return;
    gesture=undefined;
    commit();
  }
  function keys(e:KeyboardEvent,i:number){
    const d=e.shiftKey?5:1;
    const dx=e.key==='ArrowRight'?d:e.key==='ArrowLeft'?-d:0;
    const dy=e.key==='ArrowDown'?d:e.key==='ArrowUp'?-d:0;
    if(!(dx||dy)) return;
    e.preventDefault(); e.stopPropagation();
    selected=i;
    const p=position(i);
    finish(move({x:clamp(p.x+dx),y:clamp(p.y+dy)}));
  }
  function enable(enabled:boolean) {
    let next=s.preset==='dry'?spacePreset('studio',s):s;
    if(enabled && next.perspective==='direct') next=withPerspective(next,'stereo');
    finish({...next,enabled});
  }
</script>

{#snippet slider(label:string,value:number,set:(n:number)=>RecordingSpace,min=0,max=100,step=1,unit='%')}
  <label class="meter">
    <span>{label}</span><output>{formatNumber(value)}{unit}</output>
    <input type="range" aria-label={label} {disabled} {value} {min} {max} {step}
      oninput={e=>preview(set(e.currentTarget.valueAsNumber))} onchange={commit} onblur={commit}
      onpointercancel={()=>finish()} />
    <small>{label==='Decay'?'Sets how long the room rings after a note.':soundHelp(label)}</small>
  </label>
{/snippet}

<section aria-label="Recording Space controls">
  <div class="top">
    <label class="toggle"><input type="checkbox" checked={usesSpace(s)} {disabled}
      onchange={e=>enable(e.currentTarget.checked)}/> Enable room</label>
    <label>Environment
      <select value={s.preset} {disabled} onchange={e=>finish(spacePreset(e.currentTarget.value as SpacePreset,s))}>
        {#each SPACE_PRESETS as env}<option value={env.id}>{env.label}</option>{/each}
      </select>
    </label>
    <label>Perspective
      <select value={s.perspective} {disabled} onchange={e=>finish(withPerspective({...s,enabled:true,
        preset:s.preset==='dry'?'studio':s.preset},e.currentTarget.value as Perspective))}>
        {#each PERSPECTIVES as view}<option value={view.id}>{view.label}</option>{/each}
      </select>
    </label>
  </div>

  <p>Move a source or microphone to change its sound during playback. Kits set to Direct keep their saved positions for Room mode.</p>
  <div class="stage">
    <div class="diagram">
      <div class="legend"><span>{formatNumber(s.width)} × {formatNumber(s.length)} m</span><strong>STAGE</strong><span>{usesSpace(s)?'LIVE ROOM':'BYPASS'}</span></div>
      <div class={["surface",{bypass:!usesSpace(s)}]}>
        <div class="floor" bind:this={floor} style:--gx={100/Math.min(32,Math.ceil(s.width))+'%'} style:--gy={100/Math.min(28,Math.ceil(s.length))+'%'}>
          {#if !direct}
          <svg width="100%" height="100%" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
            <line x1={source.x} y1={source.y} x2={s.listener.x} y2={s.listener.y} stroke="#8fd3c4" />
            {#if s.micBlend}
              <line x1={source.x} y1={source.y} x2={s.mic.x} y2={s.mic.y} stroke="#dda396" />
            {/if}
          </svg>
          {/if}
          {#each [...sources.map((_,i)=>i),-1,-2] as i (i)}
            <button type="button" class={['pin',{receiver:i===-1,second:i===-2,
              chosen:i===index,quiet:(i===-2 && !s.micBlend) || sources[i]?.muted}]}
              aria-pressed={i===index} aria-label={'Move '+name(i)} title={name(i)+' · drag or use arrow keys'}
              style:left={position(i).x+'%'} style:top={position(i).y+'%'} style:--angle={position(i).angle+'deg'} {disabled}
              onpointerdown={e=>begin(e,i)} onpointermove={drag} onpointerup={end}
              onpointercancel={()=>finish()} onlostpointercapture={end}
              onkeydown={e=>keys(e,i)} onclick={()=>selected=i}>
              {i===-1?'A':i===-2?'B':i+1}
            </button>
          {/each}
        </div>
      </div>
      <div class="legend"><span>{#if direct}Direct kit · stage bypassed{:else}{distance.toFixed(2)} m · {(distance/343*1000).toFixed(1)} ms{/if}</span>
        <span title="Estimated mid-frequency decay time">RT60 ≈ {info.rt60.toFixed(2)} s</span></div>
    </div>

    <div class="inspector">
      <label>Position
        <select aria-label="Stage selection" value={index} onchange={e=>selected=Number(e.currentTarget.value)}>
          {#each sources as t,i}<option value={i}>{i+1} · {t.name}</option>{/each}
          <option value={-1}>A · Listener / main mic</option><option value={-2}>B · Room mic</option>
        </select>
      </label>
      {#if kit}
        <DrumMic track={kit} roomEnabled={usesSpace(s)} {disabled} {onDrumRoom}/>
      {/if}
      <div class="duo">
        {@render slider('Left to right',point.x,x=>move({x}),0,100,.1)}
        {@render slider('Front to back',point.y,y=>move({y}),0,100,.1)}
        {@render slider('Height',point.height,height=>move({height}),0,5,.05,' m')}
        {@render slider('Facing',point.angle,angle=>move({angle}),0,360,1,'°')}
      </div>
      {#if index>=0}
        {@render slider('Directionality',source.directionality,directionality=>move({directionality}))}
        {@render slider('Source width',source.width,width=>move({width}))}
        {@render slider('Reflections send',source.send,send=>move({send}))}
      {:else}
        <div class="duo">
          <label>Microphone
            <select value={receiver.kind} {disabled} onchange={e=>finish(move({kind:e.currentTarget.value as Receiver['kind']}))}>
              <option value="neutral">Neutral</option><option value="dynamic">Dynamic</option>
              <option value="condenser">Condenser</option><option value="ribbon">Ribbon</option>
            </select>
          </label>
          <label>Pattern
            <select value={receiver.pattern} {disabled} onchange={e=>finish(move({pattern:e.currentTarget.value as Receiver['pattern']}))}>
              <option value="omni">Omni</option><option value="cardioid">Cardioid</option><option value="eight">Figure-eight</option>
            </select>
          </label>
        </div>
        <small>Microphone changes the tone. Pattern chooses which directions the mic picks up best.</small>
        {@render slider('Mic sensitivity',receiver.gain,gain=>move({gain}),-12,12,.5,' dB')}
      {/if}
      {@render slider('Room mic B blend',s.micBlend,micBlend=>({...s,micBlend}))}
      <label class="toggle"><input type="checkbox" checked={s.compensate} {disabled}
        onchange={e=>finish({...s,compensate:e.currentTarget.checked})}/> Compensate for distance</label>
      <small>Keeps levels more even as distance changes.</small>
    </div>
  </div>
  <p>Drag a numbered source, the listener (A) or room mic (B). Arrow keys adjust the selected point. {#if !usesSpace(s)}Enable the room to hear placement.{:else if s.perspective==='close'}Close mics follow each source at 18 cm.{:else if !s.micBlend}Raise B’s blend to hear a second microphone.{/if}</p>
  <details>
    <summary>Room shape and surfaces</summary>
    <div class="fields">
      <label>Geometry
        <select value={s.geometry} {disabled} onchange={e=>finish({...s,preset:'custom',geometry:e.currentTarget.value as Geometry})}>
          {#each GEOMETRIES as g}<option value={g}>{g[0].toUpperCase()+g.slice(1)}</option>{/each}
        </select>
      </label>
      {#each materials as [key,label]}
        <label>{label}
          <select value={s[key]} {disabled} onchange={e=>finish({...s,preset:'custom',[key]:e.currentTarget.value as Surface})}>
            {#each SURFACES as material}<option value={material.id}>{material.label}</option>{/each}
          </select>
        </label>
      {/each}
    </div>
    <small>Geometry sets which surfaces reflect sound. Soft materials absorb more treble than hard ones.</small>
    <div class="fields sliders">
      {#each properties as [key,label,min,max,step,unit]}
        {@render slider(label,s[key],n=>({...s,preset:'custom',[key]:n}),min,max,step,unit)}
      {/each}
    </div>
    <p>Estimated high-frequency decay {info.highRT.toFixed(2)} s. Reflection times follow the room dimensions. The diagram scales each axis to fit.</p>
  </details>
  <details>
    <summary>Background sound · {ambience.level && usesSpace(s)?ambience.level+'%':'Off'}</summary>
    <div class="fields">
      <label>Ambience
        <select value={ambience.kind} {disabled} onchange={e=>finish({...s,ambience:{...ambience,kind:e.currentTarget.value as Layer['kind']}})}>
          {#each backgrounds as b}<option value={b.id}>{b.label}</option>{/each}
        </select>
      </label>
      {@render slider('Ambience level',ambience.level,level=>({...s,ambience:{...ambience,level}}))}
    </div>
    <p>Ambience adds a generated background during playback. Choosing a room never adds background sound on its own.</p>
  </details>
</section>

<style>
  section { min-width:0; background:#202121; color:#f1eeea; border:1px solid #3c3e3d; padding:14px; container-type:inline-size; }
  .top,.fields,.duo,.stage { display:grid; min-width:0; align-items:center; gap:10px 14px; }
  .top { grid-template-columns:auto 1fr 1fr; padding-bottom:14px; border-bottom:1px solid #414241; }
  label { display:grid; gap:5px; font-size:12px; color:#ddd; min-width:0; }
  select { min-width:0; width:100%; min-height:32px; font-size:13px; }
  .toggle { display:flex; align-items:center; gap:6px; min-height:30px; color:white; font-size:13px; }
  .top .toggle { padding-top:16px; }
  input { accent-color:#badac9; }
  .stage { grid-template-columns: minmax(0,1.3fr) minmax(248px,1fr); margin:14px 0 0; gap:20px; }
  .legend { display:flex; align-items:center; justify-content:space-between; color:#bdbdbd; font-variant-numeric:tabular-nums; gap:6px; font-size:11px; }
  .legend strong { color:#b1bbb6; font-weight:500; letter-spacing:2px; }
  .surface { margin:9px 0; border:2px solid #677b72; box-shadow:inset 0 0 0 3px #1a2321,inset 0 0 0 4px #597269;
    background:linear-gradient(180deg,#263630,#1a2424); padding:22px; border-radius:4px; }
  .surface.bypass { border-color:#636361; background:#272929; box-shadow:inset 0 0 0 3px #222,inset 0 0 0 4px #404542; }
  .floor { position:relative; height:clamp(196px,34cqw,310px);
    background:linear-gradient(#adc5bc19 1px, transparent 1px),linear-gradient(90deg,#adc5bc19 1px, transparent 1px);
    background-size:var(--gx) var(--gy); border-bottom:1px solid #adc5bc19; border-right:1px solid #adc5bc19; }
  svg { position:absolute; inset:0; pointer-events:none; }
  line { vector-effect:non-scaling-stroke; stroke-width:1.4px; stroke-dasharray:4 4; opacity:.72; }
  .pin { --fill:#e2c183; z-index:1; position:absolute; transform:translate(-50%,-50%); touch-action:none; user-select:none;
    display:grid; place-items:center; width:30px; height:30px; min-width:0; min-height:0; color:#121612; padding:0;
    font:600 12px system-ui; background:var(--fill); border:none; border-radius:50%; cursor:grab; box-shadow:0 2px 6px #0007; }
  .pin::after { content:''; position:absolute; top:-8px; width:0; height:0; border:4px solid transparent;
    border-bottom:6px solid var(--fill); border-top:none; transform-origin:50% 23px; transform:rotate(var(--angle)); }
  .pin.receiver { --fill:#91d8cb; border-radius:8px; }
  .pin.second { --fill:#e9a198; border-radius:8px; }
  .pin.quiet:not(.chosen) { opacity:.62; }
  .pin.chosen,.pin:focus-visible { z-index:3; outline:2px solid #fff; outline-offset:3px; }
  .floor button.pin:hover { z-index:4; background:var(--fill); color:#121612; filter:brightness(1.12); }
  .pin:active { cursor:grabbing; }
  .duo { grid-template-columns:repeat(2,minmax(0,1fr)); gap:9px; }
  .inspector { display:grid; min-width:0; gap:8px; }
  .stage,.duo,.fields { align-items:start; }
  .diagram { min-width:0; position:sticky; top:0; }
  .meter { display:grid; grid-template-columns:1fr auto; align-items:center; gap:0 5px; }
  small { font-size:12px; color:#bcbfbd; line-height:1.38; overflow-wrap:anywhere; }
  .meter small { grid-column:1/-1; }
  .meter input { grid-column:1/-1; margin:0; width:100%; min-width:0; height:18px; cursor:pointer; }
  output { color:#e4c992; font-size:12px; font-variant-numeric:tabular-nums; }
  p { color:#bcbfbd; font-size:12px; line-height:1.5; margin:9px 0 10px; }
  details { border-top:1px solid #414241; }
  summary { cursor:pointer; font-size:13px; padding:11px 0; }
  .fields { grid-template-columns:repeat(auto-fit,minmax(min(150px,100%),1fr)); padding:3px 0 12px; }
  .sliders { gap:12px 26px; grid-template-columns:repeat(auto-fit,minmax(min(192px,100%),1fr)); }
  @container (max-width:570px) {
    .stage,.top { grid-template-columns:1fr; }
    .diagram { position:static; }
    .top .toggle { padding-top:0; }
    .floor { height:195px; }
    .meter input { height:26px; }
    .legend { flex-wrap:wrap; }
    .duo { grid-template-columns:repeat(auto-fit,minmax(min(128px,100%),1fr)); }
  }
</style>
