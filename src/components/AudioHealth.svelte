<script lang="ts">
  import { onMount } from 'svelte';
  import { audioLease, capabilities, resumeAudio, type AudioMode, type DeviceEvent } from '../audio/audio-readiness';
  import type { AudioEngine } from '../audio/engine';
  import { gm, makeTrack } from '../core/project';
  import { downloadFile } from '../export/download';
  import { activeWorkerVersion } from '../storage/offline';

  let { engine, loading, ready, playing, status, history, interruptions, failures, locked,
    initializationError, mode, selectMode, device, onClose }:{
    engine?:AudioEngine; loading:boolean; ready:boolean; playing:boolean; status?:DeviceEvent;
    history:{at:string;status:DeviceEvent;reason:string}[]; interruptions:number; failures:number;
    locked:boolean; initializationError:string; mode:AudioMode; selectMode:(value:AudioMode)=>void;
    device:(restart?:boolean)=>Promise<AudioEngine>; onClose:()=>void;
  }=$props();
  let dialog:HTMLDialogElement;
  let feedback=$state(''), testing=$state(false), worker=$state('Checking…');
  let active=true;
  let stopTone:(()=>void)|undefined;
  let testBank:AudioEngine|undefined;
  function snapshot() {
    const ctx=engine?.voiceContext, levels=engine?.healthMeters, budget=engine?.budget;
    const latency=ctx?.outputLatency;
    return {
      release:'RC64.3',build:document.querySelector<HTMLMetaElement>('meta[name="schreger-build"]')?.content??'development',
      worker,capabilities:capabilities(),
      state:loading?'loading':status??(ready?(playing||engine?.live?'playing':'ready'):'off'),
      context:ctx?.state??'none',rate:ctx?.sampleRate,clock:ctx?.currentTime,
      latencyMs:typeof latency==='number'?Math.round(latency*1000):undefined,
      peak:levels?.peak,rms:levels?.rms,
      banks:engine?.routingHealth.map(({id,outputs,voices,channels,routes,inserts},i)=>({
        bank:id==='generaluser'?'GeneralUser GS':'Local bank '+(i+1), outputs, voices, channels, routes, inserts
      }))??[],
      mode, reduced:budget?.reduced??mode==='compatibility',latePercent:budget?.latePercent,
      maxTimerGapMs:budget?.maxTimerGapMs,maxFrameGapMs:budget?.maxFrameGapMs,
      slowFrames:budget?.slowFrames,lateBatches:budget?.lateBatches,maxNoteDelayMs:budget?.maxNoteDelayMs,
      misses:budget?.misses,changes:budget?.changes,interruptions,failures,history
    };
  }
  let info=$state.raw<ReturnType<typeof snapshot>>();
  onMount(()=>{
    dialog.showModal();
    info=snapshot();
    void activeWorkerVersion().then(value=>{worker=value??'No version reported';});
    const timer=setInterval(()=>info=snapshot(),350);
    return ()=>{
      active=false;clearInterval(timer);stopTone?.();testBank?.stopPreview();
    };
  });
  async function tone(){
    // The native probe must work even when a worklet or bank failed to load.
    const release=audioLease();
    const temporary=!engine;
    let ctx:AudioContext|undefined,osc:OscillatorNode|undefined;
    try{
      ctx=engine?.voiceContext??new AudioContext();
      stopTone=()=>{osc?.disconnect();if(temporary)void ctx?.close().catch(()=>{});release();};
      if(engine)await engine.activate();else await resumeAudio(ctx);
      if(!active)return;
      const gain=ctx.createGain(),now=ctx.currentTime;
      osc=ctx.createOscillator();
      gain.gain.setValueAtTime(0,now);
      gain.gain.linearRampToValueAtTime(.035,now+.03);
      gain.gain.linearRampToValueAtTime(0,now+.6);
      osc.connect(gain).connect(ctx.destination);
      osc.start(now);osc.stop(now+.62);
      await new Promise(resolve=>setTimeout(resolve,700));
    }finally{stopTone?.();stopTone=undefined;release();}
  }
  async function test(which:'tone'|'bank'|'restart'){
    if(testing)return;
    testing=true;feedback='';
    try{
      if(which==='tone'){
        await tone();
        feedback='A soft 440 Hz tone was requested. If silent, check volume and the output device.';
      }else{
        const audio=await device(which==='restart');
        if(!active)return;
        if(which==='bank'){
          await audio.activate();
          if(!active)return;
          testBank=audio;
          audio.preview(makeTrack(gm(40,'Violin')),69,60,undefined,undefined,false,undefined,undefined,undefined,true,true);
          await new Promise(resolve=>setTimeout(resolve,900));
          if(active && engine===audio)audio.stopPreview();
          testBank=undefined;
          feedback=engine===audio?'Requested a short GeneralUser violin note at the current master volume.':'The test was interrupted.';
        }else feedback='Audio restarted. Press Play to continue from the marker.';
      }
    }catch(error){feedback=error instanceof Error?error.message:'Audio test failed.';}
    finally{testing=false;info=snapshot();}
  }
  function report(){return JSON.stringify(snapshot(),null,2);}
  async function copy(){
    try{await navigator.clipboard.writeText(report());feedback='Report copied.';}
    catch{feedback='Clipboard unavailable. Download the report instead.';}
  }
  function download(){downloadFile(new Blob([report()],{type:'application/json'}),'Schreger-RC64.3-audio','json');}
  const db=(v?:number)=>v===undefined?'—':Number.isFinite(v)?v.toFixed(1):'−∞';
</script>

<dialog bind:this={dialog} aria-labelledby="health-title" oncancel={onClose}>
  <header><h2 id="health-title">Audio Health</h2><button onclick={onClose}>Close</button></header>
  {#if info}
    <section>
      <div class="summary">
        <strong class="status">{info.state}</strong>
        <span>{info.rate?info.rate.toLocaleString()+' Hz':'Audio device idle'}</span>
        {#if info.latencyMs!==undefined}<span>{info.latencyMs} ms output</span>{/if}
      </div>
      {#if status}<p role="alert">{initializationError || history.at(-1)?.reason}</p>{/if}
      <label>Live playback
        <select value={mode} onchange={event=>{selectMode(event.currentTarget.value as AudioMode);}}>
          <option value="automatic">Automatic</option>
          <option value="full">Full quality</option>
          <option value="compatibility">Compatibility</option>
        </select>
      </label>
      <p>{mode==='automatic'?'Schreger slows visual updates when playback falls behind.':mode==='compatibility'?'Fewer meter and playhead updates leave more time for playback.':'Keep the fastest meter and playhead updates.'} Sound and offline exports stay at full quality.</p>
      <div class="actions">
        <button disabled={testing || playing || locked} onclick={()=>test('tone')}>Test audio</button>
        <button disabled={testing || playing || locked} onclick={()=>test('bank')}>Test SoundFont</button>
        <button disabled={testing || locked} onclick={()=>test('restart')}>Restart audio engine</button>
      </div>
      <small role="status">{testing?'Working…':feedback || (playing?'Pause to test. Restarting pauses playback.':'Start at low volume. Compare a pure tone with a violin note.')}</small>
    </section>
    <section>
      <h3>Live signal</h3>
      <dl>
        <dt>Output peak / RMS</dt><dd>{db(info.peak)} / {db(info.rms)} dBFS</dd>
        <dt>Audio clock</dt><dd>{info.clock===undefined?'—':info.clock.toFixed(2)+' s'} · {info.context}</dd>
        <dt>Active voices</dt><dd>{info.banks.reduce((n,b)=>n+b.voices,0)}</dd>
        <dt>Late scheduler calls</dt><dd>{info.latePercent==null?'—':info.latePercent+'%'} · {info.reduced?'Reduced updates':'Full updates'}</dd>
        <dt>Interruptions / failures</dt><dd>{interruptions} / {failures}</dd>
      </dl>
      {#each info.banks as b}
        <small>{b.bank} loaded · {b.routes} {b.routes===1?'route':'routes'} · {b.outputs} stereo outputs · {b.inserts} {b.inserts===1?'insert':'inserts'}</small>
      {:else}<small>{loading?'Loading instruments…':'No SoundFont loaded'}</small>{/each}
      <details>
        <summary>Device and build details</summary>
        <dl>
          <dt>Longest frame gap</dt><dd>{info.maxFrameGapMs||'—'}{info.maxFrameGapMs?' ms':''}</dd>
          <dt>Longest timer gap</dt><dd>{info.maxTimerGapMs||'—'}{info.maxTimerGapMs?' ms':''}</dd>
          <dt>Overdue note batches</dt><dd>{info.lateBatches??'—'}{info.lateBatches?' · up to '+info.maxNoteDelayMs+' ms':''}</dd>
          <dt>Secure context</dt><dd>{info.capabilities.secure?'Yes':'No'}</dd>
          <dt>Web Audio / Worklet</dt><dd>{info.capabilities.audio?'Yes':'No'} / {info.capabilities.worklets?'Yes':'No'}</dd>
          <dt>Audio session</dt><dd>{info.capabilities.audioSession}</dd>
          <dt>Build</dt><dd>RC64.3 · {info.build}</dd>
          <dt>Offline worker</dt><dd>{worker}</dd>
        </dl>
        <small>Frame and timer gaps cover the latest playback. A note batch counts as overdue when the first event is over 5 ms late. These readings cannot measure speaker delay.</small>
        {#each history as event}<small>{event.at.slice(11,19)} UTC · {event.reason}</small>{/each}
        <a href={import.meta.env.BASE_URL+'apple-audio-check.html'} target="_blank" rel="noopener noreferrer">Open seven audio checks ↗</a>
      </details>
    </section>
    <section>
      <div class="actions"><button onclick={copy}>Copy diagnostic report</button><button onclick={download}>Download diagnostic report</button></div>
      <small>Reports stay on this device. They omit recordings, project details and imported file names.</small>
    </section>
  {/if}
</dialog>

<style>
  dialog{width:min(510px,94vw);max-height:90dvh;overflow:auto;padding:0;background:var(--panel);color:var(--text);border:1px solid var(--line);border-radius:10px;font-size:13px}
  dialog::backdrop{background:#0007}
  header,section{padding:12px 18px;border-bottom:1px solid var(--line)}
  header,label,.summary,.actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
  header,label{justify-content:space-between}
  header{position:sticky;top:0;background:var(--panel);z-index:1}
  h2,h3{font-size:16px;margin:0}h3{font-size:14px}
  .summary{margin-bottom:14px;gap:12px;justify-content:flex-start}
  .status{text-transform:capitalize;border-inline-start:3px solid var(--accent);padding-inline-start:8px}
  p,small,summary{line-height:1.48}
  p{margin:8px 0 12px}
  small{display:block;font-size:12px;margin-top:8px;opacity:.86}
  dl{display:grid;grid-template-columns:1fr 1.15fr;gap:6px;margin:12px 0;font-variant-numeric:tabular-nums}
  dd{text-align:right;margin:0;overflow-wrap:anywhere}
  button,select{min-height:32px;font-size:13px;font-weight:500;max-width:100%;white-space:normal}
  details{margin-top:12px}summary{cursor:pointer}a{display:inline-block;color:var(--accent);margin-top:12px}
  @media(max-width:440px){header,section{padding:12px}.actions button{flex-grow:1}}
</style>
