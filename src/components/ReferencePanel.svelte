<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { MEDIA, clamp, type Track, type Project } from '../core/project';
  import { noteName } from '../core/instruments';
  import { isFretted } from '../core/families';
  import { isSustained } from '../core/sustained';
  import { familyOf,isStruck } from '../core/modelling';
  import SignalInspection from './SignalInspection.svelte';
  import { clipAudio, type SignalTrace } from '../audio/inspect-render';
  import type { InspectionStage } from '../audio/inspection-analysis';
  import type { TestSource } from '../audio/velocity-test';
  import { TempoMap } from '../core/tempo';
  import type { AudioEngine } from '../audio/engine';
  import { importAudioFiles } from '../storage/audio-project';
  import { formatNumber as fmt, readInteger, readPreciseNumber } from '../ui/numbers';
  import { cut, waveform, analyse, matchTarget, colour, applyColour, suggestion, phases, partials,
    auditionProject, auditionInfo, auditionSource, previewVibration, type Excerpt, type Colour, type Reading, type ReferenceRecording } from '../audio/reference';

  let {score,track,engine,selection,initialKey,playing,disabled,reference=$bindable(),testing=$bindable(false),onPerformance}:{
    reference?: ReferenceRecording;
    score:Project;track:Track;engine?:AudioEngine;selection:readonly string[];initialKey?:number;
    playing:boolean;disabled:boolean;testing:boolean;onPerformance:(next:Project)=>void;
  }=$props();

  // Always compare instrument defaults. Don't accidentally save a section's sound globally.
  let source=$derived(score.tracks.find(t=>t.id===track.id) ?? track);
  let family=$derived(familyOf(source));
  let canModel=$derived(isFretted(family)||isStruck(family)||isSustained(family));
  let route=$state<TestSource>('current');
  let original=$derived(route==='model' && canModel ? auditionSource(source,'model') : source);
  let profile=$derived(colour(original));
  let canApply=$derived(route!=='sample' && colour(source).id===profile.id);
  let evolving=$state<boolean>();
  let originalVibration=$derived(!!original.articulation?.physical?.vibration?.enabled);
  let master=$state(false);
  let inspecting=$state(false);
  let info=$state.raw<ReturnType<typeof auditionInfo>>();
  let trace=$state.raw<SignalTrace>();
  let tracedC=$state(false);
  let strike=$derived(trace?.attacks[0]);
  let initialEnergy=$derived(strike?.partials.reduce((sum,m)=>sum+m.energy,0)||1);
  let origin=$derived(Object.fromEntries(profile.fields.map(field=>[field.id,field.value])));
  let draft=$state.raw<Colour>({});
  let sliders=$derived({...origin,...draft});
  let modified=$derived((evolving!==undefined && evolving!==originalVibration) || profile.fields.some(f=>sliders[f.id]!==f.value));
  let inputFile:HTMLInputElement;
  let file = $derived(reference?.buffer);
  let from = $derived(reference?.from ?? 0);
  let length = $derived(reference?.length ?? 1);
  let mode=$state<Excerpt['mode']>(untrack(()=>selection.length ? 'notes':'pitch'));
  let key=$state(untrack(()=>initialKey??source.notes[0]?.key??60));
  let velocity=$state(100);
  let start=$state(untrack(()=>new TempoMap(score).secondsAt(source.notes[0]?.start??0)));
  let room=$state(false);
  let phase=$state(0),partial=$state(1);
  let ref=$state.raw<Reading>(),before=$state.raw<Reading>(),after=$state.raw<Reading>();
  let rows=$derived([ref,before,after].filter((x):x is Reading=>!!x));
  let advice=$derived(route!=='sample'&&ref&&before?suggestion(ref,before,original):undefined);
  let stageList=$derived.by(()=>{
    if(!inspecting||!trace)return [];
    const list:InspectionStage[]=[];
    for(const [index,r] of [ref,before,after].entries()){
      if(!r)continue;
      const {left,right,rate}=r.clip;
      list.push({name:title[index],audio:clipAudio([left,right],rate,0,Math.min(left.length,Math.round(trace.seconds*rate))),
        description:index?'Decoded comparison WAV.':'Selected recording excerpt.',releaseMs:index?trace.releaseMs:undefined});
    }
    return [...list,...trace.stages];
  });
  let maxTime=$derived(file?Math.max(0,file.duration-length):0);
  let message=$state(''),progress=$state(''),active=$state('');
  let match=$state(true);
  let presetName=$state('');
  type Saved={name:string; values:Colour};
  let saved=$state.raw<Saved[]>([]);
  const blocked=$derived(playing||disabled||!!progress);
  const title=['A · Reference','B · Instrument','C · Adjusted'];
  const ink=['#89d9ca','#ebbd7a','#bcb7fc'];
  let request:AbortController|undefined;
  let play:AudioBufferSourceNode|undefined;

  function stop(){
    request?.abort();
    request=undefined;
    progress='';
    if(play){ play.onended=null; play.stop(); play.disconnect(); play=undefined; }
    active='';
    testing=false;
  }
  onDestroy(stop);
  function invalidate(clearRef=false){
    stop();
    if(clearRef) ref=undefined;
    before=after=undefined;info=undefined;trace=undefined;
    message='';
  }
  $effect(()=>{
    void score; void source; void selection;
    untrack(()=>{invalidate();draft={};evolving=undefined;if(!canModel)route='current';});
  });

  const storageKey=$derived('schreger.reference.1.'+profile.id);
  $effect(()=>{
    const name=storageKey;
    untrack(()=>{
      try{
        const items=JSON.parse(localStorage.getItem(name)??'[]');
        if(!Array.isArray(items)) throw Error();
        saved=items.slice(0,40).filter(row=>{
          try{applyColour(original,row.values);return typeof row.name==='string'&&row.name.length<=48;}catch{return false;}
        });
      } catch { saved=[]; }
    });
  });
  function writePresets(next:Saved[]){
    try { localStorage.setItem(storageKey,JSON.stringify(next));saved=next;presetName=''; }
    catch { message='This browser could not save the preset.'; }
  }
  function save(){
    const name=presetName.trim();
    if(!name)return;
    const rest=saved.filter(row=>row.name!==name);
    if(rest.length>=40){message='Remove a preset to make space.';return;}
    writePresets([{name,values:sliders},...rest]);
  }
  function adjust(value:Colour) {
    stop(); draft=value; after=undefined; message='';
    if(tracedC)trace=undefined;
  }
  function apply() {
    if(!canApply||!modified||blocked||!after)return;
    stop();
    onPerformance({...score, tracks:score.tracks.map(t=>t.id===source.id?previewVibration(applyColour(t,sliders),evolving):t)});
  }
  function begin(note:string){
    stop();
    const job=new AbortController();
    request=job;
    progress=note;
    testing=true;
    message='';
    return job;
  }
  function report(e:unknown,job:AbortController){
    if(job.signal.aborted)return;
    stop();
    message=e instanceof Error?e.message:'Could not prepare this comparison.';
  }
  async function load(input:HTMLInputElement){
    const value=input.files?.[0];
    input.value='';
    if(!value||blocked)return;
    const job=begin('Reading recording…');
    try{
      const [audio]=await importAudioFiles({...score,audioTracks:[]},[value],0);
      if(job.signal.aborted)return;
      const buffer=audio[MEDIA]!.buffer;
      if(buffer.duration<.04)throw Error('Choose a recording at least 40 ms long.');
      // Only replace the previous recording after the new one is ready.
      reference = {
        buffer,
        name: value.name,
        from: 0,
        length: Math.min(1, buffer.duration),
        overview: waveform(cut(buffer, 0, buffer.duration), 520)
      };
      invalidate(true);
    }catch(e){report(e,job);}
  }
  function clearRecording() {
    invalidate(true);
    reference = undefined;
  }

  function trim(startSeconds: number, duration = length) {
    if (!reference) return;

    const total = reference.buffer.duration;
    const nextLength = clamp(duration, .04, Math.min(12, total));
    const nextStart = clamp(startSeconds, 0, total - nextLength);
    if (nextStart === from && nextLength === length) return;

    reference = { ...reference, from: nextStart, length: nextLength };
    invalidate(true);
  }
  function readRef(){
    if(!file)throw Error('Choose a WAV or MP3 first.');
    return ref??(ref=analyse(cut(file,from,length)));
  }
  async function render(tweak=false,inspect=false){
    if(!engine||blocked||(!file&&!inspect))return;
    const job=begin('Analysing…');
    try{
      if(file)readRef();
      const session=auditionProject(score,tweak?previewVibration(applyColour(original,sliders),evolving):source,
        {path:route,mode,key,velocity,start,seconds:length,selection,room,master});
      const details=auditionInfo(session);
      let capture:SignalTrace|undefined;
      const blob=await engine.renderWav(session,job.signal,p=>{if(!job.signal.aborted)progress='Rendering '+Math.round(p*100)+'%';},
        undefined,inspect?{seconds:length,receive:data=>{capture=data;}}:undefined);
      if(job.signal.aborted)return;
      const generated=await engine.voiceContext.decodeAudioData(await blob.arrayBuffer());
      if(job.signal.aborted)return;
      const result=analyse(cut(generated,0,length));
      if(tweak)after=result;else {before=result;if(!inspect)after=undefined;}
      if(!tweak || inspect) {trace=capture;tracedC=tweak;}
      if(!tweak)info=details;
      stop();
    }catch(e){report(e,job);}
  }
  async function listenStage(buffer:AudioBuffer){
    if(!engine||blocked)return;
    const job=begin('Preparing stage…');
    try{
      const ctx=engine.voiceContext;
      await ctx.resume();
      if(job.signal.aborted)return;
      const node=ctx.createBufferSource();
      node.buffer=buffer;
      node.connect(ctx.destination);
      node.onended=()=>{if(play===node)stop();};
      play=node;
      node.start();
      progress='';
      active='inspection';
    }catch(e){report(e,job);}
  }
  async function listen(index:number){
    if(!engine||blocked)return;
    const job=begin('Preparing…');
    try{
      readRef();
      const row=rows[index];
      const ctx=engine.voiceContext;
      await ctx.resume();
      if(job.signal.aborted)return;
      const c=row.clip;
      const buffer=ctx.createBuffer(2,c.left.length,c.rate);
      const volume=match?matchTarget(rows)/row.rms:Math.min(1,.95/row.peak);
      for(let ch=0;ch<2;ch++){
        const out=buffer.getChannelData(ch),x=ch?c.right:c.left;
        for(let i=0;i<out.length;i++)out[i]=x[i]*volume*Math.min(1,i/(.002*c.rate),(out.length-i-1)/(.003*c.rate));
      }
      const node=ctx.createBufferSource();
      node.buffer=buffer;
      node.connect(ctx.destination);
      node.onended=()=>{if(play===node)stop();};
      play=node;
      node.start();
      progress='';
      active=title[index];
    }catch(e){report(e,job);}
  }

  const measurements:[string,(r:Reading)=>string][]=[
    ['Estimated pitch',r=>r.hz&&r.confidence>.3?fmt(r.hz)+' Hz':'Unclear'],
    ['Pitch confidence',r=>(r.confidence>=.65?'High ':r.confidence>.3?'Fair ':'Low ')+Math.round(r.confidence*100)+'%'],
    ['Mean level',r=>fmt(r.level)+' dBFS'],
    ['Peak above mean',r=>fmt(r.crest)+' dB'],
    ['Side level¹',r=>fmt(r.width)+'%'],
    ['Rise · 10–90%',r=>(r.attack===0?'<'+fmt(r.blockMs):fmt(r.attack))+' ms'],
    ['First 12 dB drop',r=>r.decay===null?'—':fmt(r.decay)+' ms'],
    ['Brightness²',r=>Math.round(r.frames[0].centroid)+' Hz'],
    ['Share above 1 kHz',r=>fmt(r.frames[0].high)+' dB · '+fmt(100*10**(r.frames[0].high/10))+'%'],
    ['Outside harmonics',r=>r.confidence>.3?fmt(100*r.frames[0].offGrid)+'%':'Unclear']
  ];
  function path(bins:number[],bars=false) {
    const top=bars ? Math.max(...bins,.00001):1;
    return bins.map((v,i)=>{
      const x=600*(i+.5)/bins.length;
      const y=bars ? 47*v/top : -100*v/60;
      return bars?'M'+x+' '+(50-y)+'v'+2*y:(i?'L':'M')+x+' '+y;
    }).join(' ');
  }
</script>

{#snippet wave(values:number[],label:string,color:string)}
  <svg class="wave" role="img" aria-label={label} viewBox="0 0 600 100" preserveAspectRatio="none">
    <path d="M0 50H600" stroke="#525657" />
    <path d={path(values,true)} stroke={color} stroke-width={values.length>300?1:1.75} />
  </svg>
{/snippet}
{#snippet spectrum(r:Reading,i:number)}
  <div class="plot" style:--ink={ink[i]}>
    <strong>{title[i]}</strong>
    {@render wave(r.wave,title[i]+' waveform',ink[i])}
    <svg role="img" aria-label={title[i]+' spectrum'} viewBox="0 0 600 100" preserveAspectRatio="none">
      <path d="M0 33H600M0 66H600M200 0V100M400 0V100" stroke="#444"/>
      <path d={path(r.frames[phase].spectrum)} stroke={ink[i]} stroke-width="2" fill="none" vector-effect="non-scaling-stroke" />
    </svg>
    {#if !r.frames[phase].present}<small>No clear signal in this part of the window.</small>{/if}
    <div class="scale"><span>20 Hz</span><span>200</span><span>2k</span><span>20k</span></div>
  </div>
{/snippet}

<section aria-label="Reference comparison">
  <div class="inputs">
    <div>
      <strong style="--ink:#89d9ca">A · Reference</strong>
      <input hidden aria-label="Reference recording" bind:this={inputFile} type="file" accept=".wav,.mp3,audio/wav,audio/mpeg" disabled={blocked}
        onchange={e=>load(e.currentTarget)}/>
      <div class="row">
        <button disabled={blocked} onclick={()=>inputFile.click()}>{file?'Replace recording':'Choose a WAV or MP3'}</button>
        {#if reference}
          <button disabled={blocked} onclick={clearRecording}>Clear recording</button>
        {/if}
      </div>
      {#if reference && file}
        <small>{reference.name} · {fmt(file.duration)} s</small>
        <div class="overview">
          {@render wave(reference.overview,'Reference overview',ink[0])}
          <div class="window" style:left={100*from/file.duration+'%'} style:width={100*length/file.duration+'%'}></div>
          <input type="range" min="0" max={maxTime} step=".001" value={from} disabled={blocked}
            aria-label="Scroll reference selection" oninput={e=>trim(+e.currentTarget.value)}/>
        </div>
        <div class="row">
          <label>Start · s<input type="number" min="0" max={maxTime} step=".01" value={fmt(from)} disabled={blocked}
            onchange={e=>trim(readPreciseNumber(e.currentTarget, from))} /></label>
          <label>Length · s<input type="number" min=".04" max={Math.min(12,file.duration)} step=".01" value={fmt(length)}
            disabled={blocked} onchange={e=>trim(from, readPreciseNumber(e.currentTarget, length))} /></label>
        </div>
        <small>Drag the highlighted window or enter seconds. Both sides use the same length, up to 12 seconds.</small>
      {/if}
      <small>The clip and trim stay in this tab until you clear them or refresh the page.</small>
    </div>
    <div>
      <strong style="--ink:#ebbd7a">B · {source.name}</strong>
      <label>Compare with
        <select bind:value={mode} disabled={blocked} onchange={()=>invalidate()}>
          <option value="pitch">Test note</option>
          <option value="notes" disabled={!selection.length}>Selected notes ({selection.length})</option>
          <option value="passage">Source passage</option>
        </select>
      </label>
      {#if mode==='pitch'}
        <div class="row">
          <label>Pitch<select bind:value={key} disabled={blocked} onchange={()=>invalidate()}>
            {#each Array.from({length:128},(_,i)=>i) as k}<option value={k}>{noteName(k)}</option>{/each}
          </select></label>
          <label>Velocity<input type="number" min="1" max="127" step="1" value={velocity} disabled={blocked}
            onchange={e=>{velocity=readInteger(e.currentTarget,velocity);invalidate();}}/></label>
        </div>
      {:else if mode==='passage'}
        <label>Source start · s<input type="number" step=".01" min="0" value={fmt(start)} disabled={blocked}
          onchange={e=>{start=readPreciseNumber(e.currentTarget,start);invalidate();}}/></label>
      {:else}
        <small>Starts at the first selected note. Includes its written playing techniques.</small>
      {/if}
      {#if canModel}
        <label>Audition source
          <select bind:value={route} disabled={blocked} onchange={()=>{invalidate();draft={};evolving=undefined;}}>
            <option value="current">Current blend</option>
            <option value="model">Model only</option>
            <option value="sample">SoundFont only</option>
          </select>
        </label>
      {/if}
      {#if score.space?.enabled}
        <label class="inline"><input type="checkbox" disabled={blocked} bind:checked={room} onchange={()=>invalidate()}/> Include Recording Space</label>
      {/if}
      {#if score.mixEffects}
        <label class="inline"><input type="checkbox" disabled={blocked} bind:checked={master} onchange={()=>invalidate()}/> Include master effects and level</label>
      {/if}
      <small>Uses the piano roll and instrument defaults with inserts. Skips section overrides, ensemble timing and background audio. Output safety stays on.</small>
      {#if route==='model'}<small>Only physical voices play. Sampled partners use a simulated string.</small>{/if}
      {#if route==='sample'}<small>Plays the bank without simulated gestures. Instrument effects still apply.</small>{/if}
      {#if info}
        <div class="summary">
          <strong>B · First attack · {noteName(info.key)} · velocity {fmt(info.velocity)} · {info.technique}</strong>
          {#if info.open!==undefined}<small>{noteName(info.open)} string · fret {info.fret}{info.vibration?' · '+info.vibration:''}</small>{/if}
          <small>Model blend {fmt(info.blend)}%{info.sampledPartner?' plus a sampled partner':''} · {info.stages}</small>
        </div>
      {/if}
    </div>
  </div>
  <div class="row actions">
    <button class="primary" disabled={!file||!engine||blocked} onclick={()=>render()}>Compare audio</button>
    {#if file}<button disabled={blocked||!engine} aria-pressed={active===title[0]} onclick={()=>listen(0)}>Play A</button>{/if}
    {#if before && file}<button disabled={blocked||!engine} aria-pressed={active===title[1]} onclick={()=>listen(1)}>Play B</button>{/if}
    {#if after && file}<button disabled={blocked||!engine} aria-pressed={active===title[2]} onclick={()=>listen(2)}>Play C</button>{/if}
    {#if testing}<button onclick={stop}>{progress?'Cancel':'Stop comparison'}</button>{/if}
    <label class="inline"><input type="checkbox" checked={match} disabled={blocked} onchange={()=>{stop();match=!match;}}/>Match RMS level</label>
  </div>
  <small role="status">{progress || message || (active?'Playing '+active:playing?'Pause the song to compare.':!engine?'Enable audio to render and listen.':
    'Level matching adjusts playback only. Equal average levels can still sound different in loudness.')}</small>

  <details data-inspection bind:open={inspecting} ontoggle={e=>{if(!e.currentTarget.open&&active==='inspection')stop();}}>
    <summary>Signal inspection</summary>
    <small>Capture up to two seconds from the start of the excerpt. Select a note in the piano roll to inspect its written gesture. A recording is optional.</small>
    <div class="row">
      <button disabled={blocked||!engine} onclick={()=>render(false,true)}>Inspect B</button>
      {#if route!=='sample' && modified && before}
        <button disabled={blocked||!engine} onclick={()=>render(true,true)}>Inspect C</button>
      {/if}
      {#if trace}<small>{tracedC?'C · Adjusted':'B · Instrument'} · {fmt(trace.seconds*1000)} ms · {trace.sampleAttacks} SoundFont attacks</small>{/if}
    </div>
    {#if inspecting && trace && info}
      {#if strike}
        <details>
          <summary>String excitation · {strike.modes} modes · {strike.impacts} fret contacts</summary>
          <small>{strike.gesture} · {strike.evolving?'Evolving':'Classic'} · {fmt(strike.position*100)}% along the string · highest mode {fmt(strike.highestHz)} Hz · rise constant {fmt(strike.riseMs)} ms</small>
          <small>First mode displacement {fmt(strike.displacement*1000)} and velocity coordinate {fmt(strike.speed*1000)} in relative units × 1,000. Negative displacement points away from the frets.</small>
          <small>Initial mode shares use squared model coordinates. Loss is the initial amplitude decay rate. Pickup weights can be negative when phase is reversed.</small>
          <div class="modal-list">
            <table aria-label="Initial string modes">
              <thead><tr><th>Mode</th><th>Hz</th><th>Share</th><th>Loss / s</th><th>Pickup</th></tr></thead>
              <tbody>
                {#each strike.partials as mode}
                  <tr><td>{mode.n}</td><td>{fmt(mode.hz)}</td><td>{fmt(mode.energy*100/initialEnergy)}%</td><td>{fmt(mode.loss)}</td><td>{strike.spatial?fmt(mode.weight):'—'}</td></tr>
                {/each}
              </tbody>
            </table>
          </div>
        </details>
      {/if}
      <SignalInspection stages={stageList} pitchHz={440*2**((info.key-69)/12)} onlisten={listenStage} onstop={stop} disabled={blocked||!engine}/>
    {/if}
  </details>

  {#if before && ref}
    <div class="row">
      <label class="inline">Spectrum window<select bind:value={phase}>
        {#each phases as name,i}<option value={i}>{name}</option>{/each}
      </select></label>
      <small>Waveforms use independent peak scales. Spectra show relative power from 0 to −60 dB.</small>
    </div>
    <div class="plots">
      {#each rows as row,i}{@render spectrum(row,i)}{/each}
    </div>
    <div class="harmonics">
      <div class="row">
        <span>Overtones · 1–{partials}</span>
        <label class="inline">Partial<input aria-label="Partial" type="number" min="1" max={partials} value={partial}
          onchange={e=>partial=readInteger(e.currentTarget,partial)} /></label>
      </div>
      <svg role="img" aria-label="Overlaid harmonic levels" viewBox="0 0 600 100" preserveAspectRatio="none">
        <path d="M0 33H600M0 66H600" stroke="#444"/>
        <path d={'M'+600*(partial-.5)/partials+' 0v100'} stroke="#888" stroke-dasharray="3"/>
        {#each rows as row,i}
          {#if row.confidence>.3 && row.frames[phase].present}
            <path d={path(row.frames[phase].harmonics)} stroke={ink[i]} fill="none" stroke-width="1.75" vector-effect="non-scaling-stroke"/>
          {/if}
        {/each}
      </svg>
      <input type="range" aria-label="Inspect partial" min="1" max={partials} bind:value={partial}/>
      <div class="row">
        {#each rows as row,i}
          <strong style:--ink={ink[i]}>{title[i][0]} · {row.confidence<=.3||!row.frames[phase].present?'Unclear':row.hz*partial>=Math.min(20000,row.clip.rate/2)?'Out of range':
            fmt(row.hz*partial)+' Hz · '+fmt(row.frames[phase].harmonics[partial-1])+' dB'}</strong>
        {/each}
      </div>
    </div>
    <small>Pitch confidence measures how regularly the waveform repeats. Other instruments and reflections can hide or mimic a pitch. Unclear pitches are omitted from the overlay.</small>
    <details>
      <summary>Measurements · whole clip</summary>
      <table>
        <thead><tr><th>Measure</th>{#each rows as _,i}<th style:--ink={ink[i]}>{title[i][0]}</th>{/each}</tr></thead>
        <tbody>
          {#each measurements as [name,read]}<tr><th>{name}</th>{#each rows as row}<td>{read(row)}</td>{/each}</tr>{/each}
        </tbody>
      </table>
      <small>¹ Side RMS relative to total RMS. ² Frequency centre of the spectrum. Attack and drop use 5 ms windows. Off-harmonic energy can include other instruments, ambience and noise.</small>
    </details>
  {/if}

  {#if route==='sample'}
    <small>Choose Model only or Current blend to preview adjustments.</small>
  {:else if profile.fields.length}
    <details>
      <summary>Try a change · {profile.id.endsWith(':material')?'String material':profile.id.endsWith(':impact')?'Impact':profile.id.endsWith(':sustained')?'Sustained model':'SoundFont'}</summary>
      {#if advice}
        <div class="row"><small>{advice.text}</small>
          <button disabled={blocked} onclick={()=>adjust({...draft,[advice!.id]:advice!.value})}>Try suggestion</button></div>
      {:else if before}
        <small>{!ref?'Load a recording to receive suggestions.':Math.min(ref.confidence,before.confidence)<.65?'Pitch confidence is too low for a reliable suggestion. Try a single isolated note.':
          Math.abs(ref.hz/before.hz-1)>.055?'The two pitches differ. Compare the same note.':
          Math.abs(ref.frames[0].high-before.frames[0].high)<1?'High-frequency shares already differ by less than 1 dB.':
          'The suggested control is at its limit. This setting alone may not reach the reference.'}</small>
      {/if}
      {#if profile.id.endsWith(':material')}
        <label class="inline"><input type="checkbox" disabled={blocked} checked={evolving??originalVibration}
          onchange={e=>{evolving=e.currentTarget.checked;adjust(draft);}}/> Preview evolving harmonics</label>
        <small>Compare the denser vibration model and bridge coupling. This changes the attack and ringing together.</small>
      {/if}
      <div class="inputs">
        {#each profile.fields as field}
          <label>{field.label} · {fmt(sliders[field.id])}
            <input type="range" aria-label={'Preview '+field.label} disabled={blocked} min="0" max="100" step="1" value={sliders[field.id]}
              oninput={e=>adjust({...draft,[field.id]:+e.currentTarget.value})}/>
            <small>{field.hint}</small>
          </label>
        {/each}
      </div>
      <div class="row">
        <button disabled={blocked||!modified||!before} onclick={()=>render(true,!file)}>Render C</button>
        <button disabled={blocked||!modified} onclick={()=>{evolving=undefined;adjust({});}}>Reset preview</button>
        <button class="primary" disabled={!canApply||blocked||!modified||!after} onclick={apply}>Apply to instrument</button>
      </div>
      {#if before && after}
        <small>C − B · brightness {fmt(after.frames[0].centroid-before.frames[0].centroid)} Hz · above 1 kHz {fmt(after.frames[0].high-before.frames[0].high)} dB · rise {before.attack&&after.attack?fmt(after.attack-before.attack)+' ms':'below measurement resolution'}</small>
      {/if}
      <small>{canApply?'Apply to instrument saves these changes in one undo step and keeps your original blend.':'This model is enabled only for audition. Enable it on the instrument to apply changes.'}</small>
      <div class="row">
        <label class="inline">Preset name<input maxlength="48" bind:value={presetName} placeholder="My colour"/></label>
        <button disabled={blocked||!presetName.trim()} onclick={save}>{saved.some(p=>p.name===presetName.trim())?'Replace preset':'Save preset'}</button>
      </div>
      <small>Only the sliders above are saved in this browser for this model.</small>
      {#each saved as preset,i}
        <div class="row">
          <button disabled={blocked} onclick={()=>adjust(preset.values)}>Load {preset.name}</button>
          <button disabled={blocked} aria-label={'Remove '+preset.name} onclick={()=>writePresets(saved.filter((_,j)=>j!==i))}>×</button>
        </div>
      {/each}
    </details>
  {:else}
    <small>Automation controls this instrument’s tone. Compare without changing the existing curve.</small>
  {/if}
</section>

<style>
  section{min-width:0;padding:12px;background:#222;border:1px solid #393939;display:grid;grid-template-columns:minmax(0,1fr);gap:10px;font-size:13px;font-variant-numeric:tabular-nums}
  strong,thead th{color:var(--ink);font-weight:500;overflow-wrap:anywhere}
  .inputs,.plots{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(224px,100%),1fr));gap:14px}
  .inputs>div,.plot,.harmonics{min-width:0;background:#292929;border:1px solid #414141;padding:10px;display:grid;gap:8px;align-content:start;grid-template-columns:minmax(0,1fr)}
  .plot{border-top:2px solid var(--ink)}
  label{display:grid;gap:5px;font-size:13px;min-width:0}
  .row,.inline{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
  .row>label:not(.inline){flex:1}
  .actions{padding:3px 0}
  .summary{border-left:2px solid #ebbd7a;padding-left:9px;display:grid;gap:4px;--ink:#ebbd7a}
  details{min-width:0}
  .modal-list{max-height:210px;overflow:auto}
  .modal-list th:first-child{text-align:right;width:14%}
  .modal-list thead{position:sticky;top:0;background:#292929}
  button,input,select{min-width:0;max-width:100%;min-height:32px;font-size:13px;overflow-wrap:anywhere}
  button[aria-pressed=true]{background:#354a50;color:#b9f4f3;outline:1px solid #79a8bc}
  input[type=number]{width:100%}
  .inline input[type=number]{width:60px}
  input[type=range]{width:100%;accent-color:#7ec2b8;margin:0;min-height:20px}
  small{color:#c8c8c8;font-size:12px;line-height:1.5;overflow-wrap:anywhere}
  svg{display:block;width:100%;height:100px;background:#1a1b1b}
  svg.wave{height:56px}
  .overview{position:relative}
  .overview input{position:absolute;inset:0;height:100%;opacity:0;cursor:ew-resize}
  .overview:focus-within{outline:2px solid #8ccfca}
  .window{background:#a2e7d52b;outline:1px solid #94ccc0;position:absolute;inset-block:0;min-width:2px;box-sizing:border-box}
  .scale{display:flex;justify-content:space-between;font-size:11px;color:#bcbcbc}
  details{background:#282828;border:1px solid #434343;padding:0 10px 9px}
  details[open]{display:flex;flex-direction:column;gap:10px}
  summary{cursor:pointer;padding-top:10px;color:#ddd}
  details[open]>*{margin-bottom:8px}
  table{width:100%;table-layout:fixed;border-collapse:collapse;font-size:12px;overflow-wrap:anywhere}
  th,td{font-weight:400;text-align:right;padding:6px;border-bottom:1px solid #444}
  th:first-child{width:35%;text-align:left;color:#c9c9c9}
</style>
