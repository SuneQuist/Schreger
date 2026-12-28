<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { ARTICULATIONS, type Articulation } from '../core/articulation';
  import { noteName } from '../core/instruments';
  import { isFretted } from '../core/families';
  import { isSustained } from '../core/sustained';
  import { familyOf, isStruck } from '../core/modelling';
  import type { Track } from '../core/project';
  import type { AudioEngine } from '../audio/engine';
  import { inspectVelocity, velocityProject, type TestSource } from '../audio/velocity-test';

  let { track, engine, playing, disabled, testing=$bindable(false), initialKey, seed }:{
    track:Track;
    engine?:AudioEngine;
    playing:boolean;
    disabled:boolean;
    testing:boolean;
    initialKey?:number;
    seed:number;
  }=$props();
  let family=$derived(familyOf(track));
  let strings=$derived(isFretted(family));
  let supports=$derived(strings || isStruck(family) || isSustained(family));
  let key=$state(untrack(()=>initialKey ?? (family==='bass'?33:family==='drums'?38:60)));
  let technique=$state<Articulation>(untrack(()=>family==='bass'?'slap':'pick'));
  let mode=$state<TestSource>(untrack(()=>supports?'model':'sample'));
  let single=$state(true);
  let rows=$state.raw<Awaited<ReturnType<typeof inspectVelocity>>['rows']>([]);
  let message=$state('');
  let progress=$state(0);
  let current=$state(-1);
  let active=$state('');
  let request=$state<AbortController>();
  let raw='',matched='';
  let audio:HTMLAudioElement|undefined;
  const db=(v:number|null)=>v===null?'—':(v>0?'+':'')+v.toFixed(2);
  function stop(){
    request?.abort();
    request=undefined;
    audio?.pause();
    audio=undefined;
    testing=false;
    current=-1;
    active='';
  }
  function reset(){
    stop();
    rows=[];
    message='';
    if(raw) URL.revokeObjectURL(raw);
    if(matched) URL.revokeObjectURL(matched);
    raw=matched='';
  }
  onDestroy(reset);
  $effect(()=>{
    // Editing a preset via Undo invalidates the previously measured signal.
    void track;
    untrack(reset);
  });
  async function listen(choice:'Raw'|'Matched',index=0){
    stop();
    if(!rows.length || playing || disabled) return;
    const player=new Audio(choice==='Raw'?raw:matched);
    audio=player;
    testing=true;
    active=choice;
    current=index;
    player.currentTime=index;
    player.ontimeupdate=()=>{ if (audio===player) current=Math.floor(player.currentTime); };
    player.onended=()=>{ if (audio===player) stop(); };
    try { await player.play(); }
    catch {
      if(audio===player) { stop(); message='Press Raw or Matched to listen.'; }
    }
  }
  async function run(){
    if(!engine || playing || disabled || testing) return;
    reset();
    const controller=new AbortController();
    request=controller;
    progress=0;
    testing=true;
    try {
      const song=velocityProject(track,key,technique,mode,single,seed);
      const file=await engine.renderWav(song,controller.signal,x=>progress=Math.round(x*100));
      const data=await inspectVelocity(file);
      if(controller.signal.aborted) return;
      rows=data.rows;
      raw=URL.createObjectURL(data.raw);
      matched=URL.createObjectURL(data.matched);
      request=undefined;
      if(rows.every(r=>!r.peak)){ stop(); message='This key produced no signal. Try another pitch.'; return; }
      await listen('Raw');
    } catch(e) {
      if(controller.signal.aborted) return;
      stop();
      message=e instanceof Error?e.message:'Could not render test.';
    }
  }
</script>

<section aria-label="Velocity response">
  <header>
    <label>Note
      <select aria-label="Test note" disabled={testing} bind:value={key} onchange={reset}>
        {#each Array.from({length:128},(_,i)=>i) as k}<option value={k}>{noteName(k)} · {k}</option>{/each}
      </select>
    </label>
    <label>Source
      <select aria-label="Test source" disabled={testing} bind:value={mode} onchange={reset}>
        {#if supports}<option value="model">Model only</option><option value="current">Current blend</option>{/if}
        <option value="sample">SoundFont only</option>
      </select>
    </label>
    {#if strings && mode!=='sample'}
      <label>Technique
        <select aria-label="Test technique" disabled={testing} bind:value={technique} onchange={reset}>
          {#each ARTICULATIONS.filter(t=>!['hammer','pull','slide'].includes(t.id)) as t}
            <option value={t.id}>{t.label}</option>
          {/each}
        </select>
      </label>
      <label><input type="checkbox" disabled={testing} bind:checked={single} onchange={reset}/> Single string</label>
    {/if}
  </header>
  <p>Eight strikes, one second apart. Variation, automation, repetition and mix effects are off for this test. Your composition stays unchanged.</p>
  <header>
    {#if testing}
      <button onclick={stop}>{request?'Cancel test':'Stop test'}</button>
    {:else}
      <button class="primary" disabled={!engine || playing || disabled} onclick={run}>Run velocity test</button>
    {/if}
    {#if rows.length}
      <button aria-pressed={active==='Raw'} disabled={playing || disabled} onclick={()=>listen('Raw')}>Raw</button>
      <button aria-pressed={active==='Matched'} disabled={playing || disabled} onclick={()=>listen('Matched')}>Matched</button>
    {/if}
    <small role="status">{!engine?'Enable audio to test.':playing?'Stop the song to test.':request?'Rendering '+progress+'%':message || (current>=0?'Velocity '+(rows[current]?.velocity ?? '—'):'')}</small>
  </header>
  {#if rows.length}
    <div class="readings">
      <span>Velocity</span><span>RMS · dBFS</span><span>1–20 kHz · Δ dB</span>
      {#each rows as row,i}
        <button class={i===current?"hit":""} disabled={disabled || playing} onclick={()=>listen(active==='Matched'?'Matched':'Raw',i)} title="Play from here">{row.velocity}</button>
        <span class={i===current?"hit bar":"bar"} style:--fill={Math.max(0,100+(row.level??-80)*100/70)+'%'}>{db(row.level)}</span>
        <span class={i===current?"hit":""}>{row.velocity===100 && row.delta!==null?'Reference':db(row.delta)}</span>
      {/each}
    </div>
    <small>Matched equalises one-second stereo RMS. Δ compares the share of spectral power from 1 to 20 kHz with velocity 100. Positive values mean more high-frequency energy. Select a velocity to replay from it.</small>
    {#if rows.some(r=>r.peak>=32767)}<p>Some strikes clipped. Their measurements may be distorted.</p>{/if}
  {/if}
</section>
<style>
  section { min-width:0; background:#222; padding:13px; border:1px solid #393939; }
  header,label { display:flex; flex-wrap:wrap; align-items:center; gap:8px; min-width:0; font-size:13px; }
  header { gap:10px 15px; }
  button,select { min-width:0; max-width:100%; min-height:32px; }
  p,small { color:#ccc; font-size:13px; line-height:1.55; }
  .readings { display:grid; grid-template-columns:1fr 1.5fr 1.8fr; font-size:13px; gap:3px; margin:15px 0; align-items:stretch; font-variant-numeric:tabular-nums; }
  .readings span { display:flex; align-items:center; padding:5px; background:#2b2b2b; }
  .readings span.bar { background:linear-gradient(to right,#36505c var(--fill),#2b2b2b var(--fill)); }
  button[aria-pressed=true], .readings .hit { color:#c2eeff; background-color:#394e58; outline:1px solid #79a8bc; }
</style>
