<script lang="ts">
  import { onDestroy, tick, untrack } from 'svelte';
  import { MEDIA, clamp, type Track, type Project } from '../core/project';
  import { directKit } from '../core/space';
  import { noteName } from '../core/instruments';
  import { isFretted } from '../core/families';
  import { isSustained } from '../core/sustained';
  import { familyOf,isStruck } from '../core/modelling';
  import { matchReference, applyMatch, clearNoteAdjustments, type Example, type MatchResult, type MatchScope } from '../audio/match-reference';
  import FingerprintPanel from './FingerprintPanel.svelte';
  import type { Fingerprint } from '../core/fingerprint';
  import MatchLocks from './MatchLocks.svelte';
  import { strategies, searchFields, type MatchStrategy } from '../audio/match-policy';
  import MatchReport from './MatchReport.svelte';
  import MatchSet from './MatchSet.svelte';
  import { isLocked, type MatchDepth } from '../audio/match-fields';
  import { defaultPriorities, objectiveKeys, type Objective, type Priorities } from '../audio/match-objectives';
  import StringInspection from './StringInspection.svelte';
  import StageTrace from './StageTrace.svelte';
  import SignalInspection from './SignalInspection.svelte';
  import { clipAudio, type SignalTrace } from '../audio/inspect-render';
  import type { InspectionStage } from '../audio/inspection-analysis';
  import type { TestSource } from '../audio/velocity-test';
  import { TempoMap } from '../core/tempo';
  import type { AudioEngine } from '../audio/engine';
  import { importAudioFiles } from '../storage/audio-project';
  import { formatNumber as fmt, readInteger, readPreciseNumber } from '../ui/numbers';
  import HarmonicComparison from './HarmonicComparison.svelte';
  import { cut, waveform, analyse, matchTarget, colour, applyColour, suggestion, phases, resolvedPitch,
    auditionProject, auditionInfo, auditionSource, previewVibration, type Excerpt, type Colour, type Reading, type ReferenceTake, type ReferenceRecording } from '../audio/reference';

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
  let phase=$state(0);
  let ref=$state.raw<Reading>(),before=$state.raw<Reading>(),after=$state.raw<Reading>();
  let matchScope=$state<MatchScope>('notes');
  let scope=$derived(mode==='notes'?matchScope:'instrument');
  let depth=$state<MatchDepth>('quick');
  let strategy=$state<MatchStrategy>('balanced');
  let naturalness=$state(40), live=$state(false), guard=$state(false), projectTiming=$state(false);
  let takes=$derived((reference?.takes??[]).filter(t=>t.trackId===source.id));
  let multi=$derived(depth==='deep'&&scope==='instrument');
  let loop=$state(false),loopStart=$state(0),loopEnd=$state<number>();
  const beginMs=$derived(clamp(loopStart,0,length*1000-10));
  const endMs=$derived(clamp(loopEnd??length*1000,beginMs+10,length*1000));
  const objectives:Record<Objective,[string,string]>={
    attack:['Attack texture','The sound of contact during the first 40 ms.'],
    contact:['First contact','Level and treble in the first 10 ms and presence at 10–25 ms. Isolated hits use several onset thresholds.'],
    body:['H2 evolution','Level around the second harmonic at 80–140 and 160–210 ms for resolved single notes.'],
    peaks:['Upper peaks','Narrower bands within 2–5 kHz during early ringing and sustain.'],
    lowPhase:['Low-frequency phase','Waveform below 550 Hz and the angle of the lowest three harmonics at the full-note lag.'],
    energyTiming:['Energy timing','When each band delivers 10%, 25%, 50% and 75% of its attack energy, and whether mids or treble arrive first.'],
    contactWave:['Contact waveform','Compare audible vibration, treble and contact at 1%, 5% and 10% of peak. On direct recordings this also protects an already clear 10% match.'],
    ringTexture:['Ring texture','Compare peak positions, dips, level and how the spectrum changes as a single note rings. Needs 180 ms of audible material.'],
    phaseEvolution:['Phase evolution','How the phases of H1, H2 and H3 change as the note rings. Needs multiple resolved windows.'],
    ring:['Early ringing','How the sound opens up between 40 and 80 ms, including the change from the attack.'],
    timing:['Onset timing','The onset difference after accounting for the renderer’s confirmed output padding on isolated strikes.'],
    fundamental:['Fundamental','The strength of the base pitch.'],
    harmonics:['Harmonic strength','How loudly individual overtones ring.'],
    decay:['Harmonic decay','How quickly the overtones fade.'],
    noise:['Mechanical noise','Broad noise between the harmonic peaks.'],
    brightness:['Sustained brightness','Energy at 2–4, 4–10 and 10–16 kHz after the attack.'],
    waveform:['Waveform','The aligned signal shape, allowing either polarity.'],
    envelope:['Loudness envelope','How the level rises and falls over time.'],
    balance:['Spectral balance','Whole-note band power, centroid and roll-off.'],
    temporal:['Band evolution','Band levels and decay from impact through release, including 5–20 kHz when measurable.']
  };
  // Display threshold in normalized error units. Scoring uses full precision.
  const displayThreshold=.002;
  let priorities=$state.raw<Priorities>({...defaultPriorities});
  let customPriorities=$derived(objectiveKeys.some(k=>priorities[k]!==defaultPriorities[k]));
  let noPriorities=$derived(depth==='deep'&&!objectiveKeys.some(k=>priorities[k]>0));
  function setPriorities(next:Priorities) {
    priorities=next;
    winner=undefined;
  }
  let fields=$derived(searchFields(original,depth,scope,route==='model',strategy,live));
  let locked=$state.raw<string[]>([]);
  let lockKey=$derived('schreger.reference.locks.1.'+source.id+'.'+profile.id);
  let available=$derived(fields.filter(f=>!isLocked(f,locked)).length);
  $effect(()=>{
    const key=lockKey;
    try {
      const list=JSON.parse(sessionStorage.getItem(key)??'[]');
      locked=Array.isArray(list) ? list.filter(i=>typeof i==='string') : [];
    } catch { locked=[]; }
  });
  function saveLocks(next:string[]){
    locked=next;
    winner=undefined;
    try { sessionStorage.setItem(lockKey,JSON.stringify(next)); }
    catch { message='Locks will last until this panel closes.'; }
  }
  function changeDepth(next:MatchDepth){
    depth=next;
    if(depth==='quick'&&matchScope==='combined')matchScope='notes';
    winner=undefined;
  }
  // Keep the entire shortlist until the comparison is cleared. Every view,
  // audition and commit below uses the same selected snapshot.
  let winner=$state.raw<MatchResult>();
  let candidate=$state(0);
  const candidates=$derived(winner?[{label:'Best overall',result:winner},...winner.alternatives??[]]:[]);
  const matched=$derived(candidates[candidate]?.result);
  let interim=$state.raw<MatchResult>();
  let playbackRow:HTMLDivElement;
  let proposed=$derived(!!matched?.rows.length);
  let adjustedNotes=$derived.by(()=>{
    if (!selection.length) return 0;
    const ids=new Set(selection);
    return source.notes.filter(n=>!n.protected && ids.has(n.id) &&
      (n.noteColour || n.fingerprint || n.excitation || (n.contour && Object.keys(n.contour).length))).length;
  });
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
  let mono=$state(false);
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
    interim=undefined;
    progress='';
    if(play){ play.onended=null; play.stop(); play.disconnect(); play=undefined; }
    active='';
    testing=false;
  }
  onDestroy(stop);
  function invalidate(clearRef=false){
    stop();
    if(clearRef) ref=undefined;
    before=after=undefined;info=undefined;trace=undefined;winner=undefined;
    message='';
  }
  $effect(()=>{
    void score; void source; void selection;
    untrack(()=>{
      invalidate();draft={};evolving=undefined;
      if(!canModel)route='current';
      if(mode==='notes' && !selection.length)mode='pitch';
    });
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
    stop(); draft=value; after=undefined; winner=undefined; message='';
    if(tracedC)trace=undefined;
  }
  function apply() {
    if(!canApply||!modified||blocked||!after||proposed)return;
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
        name: value.name, takes: reference?.takes,
        from: 0,
        length: Math.min(1, buffer.duration),
        overview: waveform(cut(buffer, 0, buffer.duration), 520)
      };
      invalidate(true);
    }catch(e){report(e,job);}
  }
  function setTakes(next:ReferenceTake[]){
    if(!reference)return;
    stop();
    reference={...reference,takes:[...(reference.takes??[]).filter(t=>t.trackId!==source.id),...next]};
    winner=undefined;
  }
  async function addTake(input:HTMLInputElement,noteId:string,validation:boolean){
    const value=input.files?.[0];
    input.value='';
    if(!reference||!value||blocked||proposed||takes.length>=9)return;
    const job=begin('Reading additional recording…');
    try{
      const [audio]=await importAudioFiles({...score,audioTracks:[]},[value],0);
      if(job.signal.aborted)return;
      const buffer=audio[MEDIA]!.buffer;
      if(buffer.duration<.04||buffer.duration>30)throw Error('Choose a short recording between 40 ms and 30 seconds.');
      setTakes([...takes,{trackId:source.id,noteId,name:value.name,buffer,from:0,seconds:Math.min(12,buffer.duration),validation}]);
    }catch(e){report(e,job);}
  }
  function hearTake(take:ReferenceTake){
    try{void listen(0,analyse(cut(take.buffer,take.from,take.seconds)));}
    catch(e){message=e instanceof Error?e.message:'Check the trim.';}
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
  function excerpt(): Excerpt {
    return {path:route,mode,key,velocity,start,seconds:length,selection,room,master,projectTiming};
  }

  // Decode the very same offline WAV that Compare audio uses. A match never
  // touches project history or the live instrument while trying candidates.
  async function renderClip(audio:AudioEngine, session:Project, job:AbortController,
    notify:(p:number)=>void, receive?:(data:SignalTrace)=>void, trial=false, seconds=length) {
    const blob=await audio.renderWav(session,job.signal,p=>{if(!job.signal.aborted)notify(p);},
      undefined,receive?{seconds,receive}:undefined,trial?seconds:undefined);
    job.signal.throwIfAborted();
    const generated=await audio.voiceContext.decodeAudioData(await blob.arrayBuffer());
    job.signal.throwIfAborted();
    return cut(generated,0,seconds);
  }

  // The saved track can include a profile or per-note overrides. Measure
  // the source before those corrections to avoid learning them twice.
  async function renderFingerprint(fingerprint?:Fingerprint) {
    if (!engine||!before||blocked||proposed) throw Error('Compare audio again before working on the fingerprint.');
    if (!fingerprint && !source.fingerprint && !source.notes.some(n=>n.fingerprint)) return before.clip;
    const job=begin(fingerprint?'Rendering fingerprint…':'Measuring the instrument without its fingerprint…');
    try {
      const excerptProject=auditionProject(score,source,excerpt());
      const t=excerptProject.tracks[0];
      const dry={...t,fingerprint,notes:t.notes.map(n=>n.fingerprint ? {...n,fingerprint:undefined}:n)};
      return await renderClip(engine,{...excerptProject,tracks:[dry]},job,()=>{});
    } finally {
      if(request===job) stop();
    }
  }
  async function previewFingerprint(fp:Fingerprint) {
    const original=before;
    const clip=await renderFingerprint(fp);
    if(before!==original||!before||!engine||blocked) return;
    await listen(2,analyse(clip));
  }
  function applyFingerprint(fp?:Fingerprint) {
    if(blocked||proposed) return;
    stop();
    const t={...source};
    if(fp) t.fingerprint=fp;
    else delete t.fingerprint;
    onPerformance({...score,tracks:score.tracks.map(other=>other.id===source.id?t:other)});
  }
  let selectedProfiles=$derived.by(()=>{
    const ids=new Set(selection);
    return source.notes.filter(n=>ids.has(n.id)&&n.fingerprint);
  });
  function removeLocalProfiles() {
    if(blocked||proposed) return;
    stop();
    const selected=new Set(selectedProfiles.filter(n=>!n.protected).map(n=>n.id));
    if(!selected.size) return;
    const notes=source.notes.map(n=>{
      if(!selected.has(n.id))return n;
      const clean={...n};
      delete clean.fingerprint;
      return clean;
    });
    onPerformance({...score,tracks:score.tracks.map(t=>t.id===source.id?{...source,notes}:t)});
  }

  async function findMatch(){
    const audio=engine;
    if(!audio||!file||blocked||route==='sample'||!available||noPriorities||proposed)return;
    const job=begin('Measuring A and B…');
    try {
      const target=readRef();
      const session=auditionProject(score,source,excerpt());
      const details=auditionInfo(session);
      const initial=before??analyse(await renderClip(audio,session,job,()=>{}));
      job.signal.throwIfAborted();
      before=initial;info=details;
      const examples:Example[]=[];
      for(const take of multi?takes:[]){
        const note=source.notes.find(n=>n.id===take.noteId);
        if(!note?.velocity)throw Error('Remove the missing or silent take before matching.');
        const part=auditionProject(score,source,{...excerpt(),mode:'notes',selection:[note.id],seconds:take.seconds});
        const hit=auditionInfo(part);
        const label=noteName(note.key)+' · '+hit.technique+' · '+hit.writtenVelocity+' → '+hit.velocity+' · '+take.name;
        progress='Preparing '+label;
        const clip=cut(take.buffer,take.from,take.seconds);
        analyse(clip);
        const previous=await renderClip(audio,part,job,()=>{},undefined,true,take.seconds);
        examples.push({label,session:part,seconds:take.seconds,validation:take.validation,reference:clip,before:previous});
      }
      const result=await matchReference({
        examples,strategy,naturalness,live,guard,
        session,seconds:length,scope,depth,locked,original,modelOnly:route==='model',
        priorities:depth==='deep'?priorities:undefined,
        reference:target.clip,before:initial.clip,signal:job.signal,
        onImprovement:result=>{interim=result;},
        render:(trial,index,limit,label,duration)=>{
          progress='Trying '+label+' · '+index+' of up to '+limit;
          return renderClip(audio,trial,job,()=>{},undefined,true,duration);
        }
      });
      job.signal.throwIfAborted();
      reviewMatch(result);
    }catch(e){report(e,job);}
  }
  function reviewMatch(result:MatchResult){
    // A verified candidate already contains the rendered audio. Cancelling
    // further trials cannot replace it when a pending decode finishes.
    const reading=result.rows.length ? analyse(result.clip) : undefined;
    stop();
    if(reading){
      after=reading;
      if(tracedC)trace=undefined;
      draft={};evolving=undefined;
    }
    candidate=0;
    winner=result;
    void tick().then(()=>{
      if(matched===result)playbackRow?.scrollIntoView({block:'start',inline:'nearest'});
    });
  }
  function selectCandidate(index:number) {
    const next=candidates[index]?.result;
    if(blocked || !next || next===matched) return;
    const reading=analyse(next.clip);
    const replay=active===title[2];
    if(!replay)stop();
    candidate=index;
    after=reading;
    if(tracedC)trace=undefined;
    message='';
    // listen() shares the current loop position across A, B and C.
    if(replay)void listen(2);
  }
  function keepMatch(){
    if(!matched||!proposed||!after||!canApply||blocked)return;
    const updated=applyMatch(source,matched.patch);
    stop();
    onPerformance({...score,tracks:score.tracks.map(t=>t.id===source.id?updated:t)});
  }
  function discardMatch(){
    stop();
    if(proposed){
      after=undefined;
      if(tracedC)trace=undefined;
    }
    winner=undefined;
    message='Preview discarded. Your settings are unchanged.';
  }
  function clearAdjustments(){
    if(blocked||!adjustedNotes||proposed)return;
    stop();
    onPerformance({...score,tracks:score.tracks.map(t=>t.id===source.id?clearNoteAdjustments(t,selection):t)});
  }

  let inspectionPanel:HTMLDetailsElement;
  async function inspectMatch(){
    inspecting=true;
    await render(proposed,true);
    await tick();
    if(trace)inspectionPanel?.scrollIntoView({block:'start'});
  }
  async function render(tweak=false,inspect=false){
    if(!engine||blocked||(!file&&!inspect))return;
    const job=begin('Analysing…');
    try{
      if(file)readRef();
      const instrument=!tweak?source:proposed && matched?applyMatch(original,matched.patch):
        previewVibration(applyColour(original,sliders),evolving);
      const session=auditionProject(score,instrument,excerpt());
      const details=auditionInfo(session);
      let capture:SignalTrace|undefined;
      const clip=await renderClip(engine,session,job,p=>progress='Rendering '+Math.round(p*100)+'%',
        inspect?data=>{capture=data;}:undefined);
      job.signal.throwIfAborted();
      const result=analyse(clip);
      if(tweak)after=result;else {before=result;if(!inspect&&!proposed)after=undefined;}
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
  let started=0;
  async function listen(index:number,preview?:Reading,takeIndex?:number){
    if(!engine||blocked)return;
    const cycle=loop && !preview && takeIndex===undefined;
    const sync=cycle && !!play?.loop;
    const job=begin('Preparing…');
    try{
      readRef();
      const pair=takeIndex!==undefined?matched?.auditions?.[takeIndex]:undefined;
      const list=pair?[pair.reference,pair.before,pair.after].map(analyse):rows;
      const row=preview??list[index];
      const ctx=engine.voiceContext;
      await ctx.resume();
      if(job.signal.aborted)return;
      const c=row.clip;
      const first=cycle?Math.round(beginMs*.001*c.rate):0;
      const last=cycle?Math.min(c.left.length,Math.round(endMs*.001*c.rate)):c.left.length;
      const buffer=ctx.createBuffer(2,last-first,c.rate);
      const volume=match?matchTarget(preview?[...rows,preview]:list)/row.rms:Math.min(1,.95/row.peak);
      for(let ch=0;ch<2;ch++){
        const out=buffer.getChannelData(ch),x=ch?c.right:c.left;
        for(let i=0;i<out.length;i++)out[i]=(mono?(c.left[first+i]+c.right[first+i])*.5:x[first+i])*volume*Math.min(1,i/(.002*c.rate),(out.length-i-1)/(.003*c.rate));
      }
      const node=ctx.createBufferSource();
      node.buffer=buffer;
      node.connect(ctx.destination);
      node.onended=()=>{if(play===node)stop();};
      play=node;
      node.loop=cycle;
      const offset=sync?(ctx.currentTime-started)%buffer.duration:0;
      started=ctx.currentTime-offset;
      node.start(0,offset);
      progress='';
      active=preview?'Trim preview':pair?'Additional take':title[index];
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
    ['Outside harmonics',r=>resolvedPitch(r)?fmt(100*r.frames[0].offGrid)+'%':'Unclear']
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

{#snippet fitted(name:string,fp:Fingerprint)}
  <p>{name} · {fmt(fp.blend)}% blend</p>
  <small>{fp.modes.map(m=>fmt(m.hz)+' Hz ('+(m.db>0?'+':'')+fmt(m.db)+' dB)').join(' · ')}</small>
{/snippet}

{#snippet scores(initial:Priorities, adjusted:Priorities)}
  <details data-match-scores>
    <summary>Deep match scores · before and after</summary>
    <small>Mean training errors on a scale of 0 to 100. Lower is closer. Weights here are your priorities. See the score breakdown for weights applied to each recording.</small>
    <table aria-label="Deep matching differences from the reference">
      <thead><tr><th>Quality</th><th>Weight</th><th>Before</th><th>After</th></tr></thead>
      <tbody>
        {#each objectiveKeys as k}
          <tr>
            <th scope="row">{objectives[k][0]}</th>
            <td>{priorities[k]}</td>
            <td>{fmt(100*initial[k])}</td>
            <td class={{closer:initial[k]-adjusted[k]>=displayThreshold,farther:adjusted[k]-initial[k]>=displayThreshold}}>{fmt(100*adjusted[k])}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  </details>
{/snippet}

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
      {#if mode!=='pitch'||multi}
        <label class="inline"><input type="checkbox" disabled={blocked||proposed} bind:checked={projectTiming} onchange={()=>invalidate()}/>Use source ticks for variation</label>
        <small>Keep the original performance seed when trimming written notes. Phrase context can still affect playback.</small>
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
      {#if score.space?.enabled && directKit(source)}
        <small>Direct kit bypasses Recording Space. Choose Room under Sound → Drum mic to include stage placement.</small>
      {:else if score.space?.enabled}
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
          <small>Written {info.writtenVelocity} → effective {info.velocity}{info.performanceSeed!==undefined?' · Variation seed '+info.performanceSeed:''}</small>
          {#if info.open!==undefined}<small>{noteName(info.open)} string · fret {info.fret}{info.vibration?' · '+info.vibration:''}</small>{/if}
          <small>Model blend {fmt(info.blend)}%{info.sampledPartner?' plus a sampled partner':''} · {info.stages}</small>
        </div>
      {/if}
    </div>
  </div>
  <FingerprintPanel track={source} reference={ref?.clip} before={before?.clip} pitch={info?.key??key}
    disabled={blocked||proposed} getBaseline={()=>renderFingerprint()} onPreview={previewFingerprint}
    selected={selectedProfiles[0]?.fingerprint} removable={selectedProfiles.some(n=>!n.protected)}
    onRemoveLocal={removeLocalProfiles} onChange={applyFingerprint}/>
  <div class="matching">
    <div class="row">
      <button class="match-button" disabled={!file||!engine||blocked||proposed||route==='sample'||!available||noPriorities}
        onclick={findMatch}>Match reference</button>
      <label class="inline">Matching depth
        <select value={depth} disabled={blocked||proposed} onchange={e=>changeDepth(e.currentTarget.value as MatchDepth)}>
          <option value="quick">Quick</option>
          <option value="detailed">Detailed</option>
          <option value="deep">Deep</option>
        </select>
      </label>
      {#if mode==='notes'}
        <label class="inline">Apply changes to
          <select bind:value={matchScope} disabled={blocked||proposed} onchange={()=>winner=undefined}>
            <option value="notes">Selected notes only</option>
            <option value="instrument">Whole instrument</option>
            {#if depth!=='quick'}<option value="combined">Notes + shared controls</option>{/if}
          </select>
        </label>
      {/if}
    </div>
    {#if depth==='deep'&&route!=='sample'}
      <details data-match-options>
        <summary>Search options · {strategies[strategy]}</summary>
        <div class="priority-grid">
          <label>Matching strategy
            <select bind:value={strategy} disabled={blocked||proposed} onchange={()=>winner=undefined}>
              {#each Object.entries(strategies) as [id,name]}<option value={id}>{name}</option>{/each}
            </select>
          </label>
          <label><span>Naturalness <b>{naturalness}%</b></span>
            <input type="range" min="0" max="100" step="1" disabled={blocked||proposed} bind:value={naturalness} oninput={()=>winner=undefined}/>
          </label>
        </div>
        <small>
          {strategy==='physical'?'Fits physical controls and excitation while keeping the sample blend and effects fixed.':
           strategy==='performance'?'Fits playing technique within your chosen scope. Choose Selected notes only for local edits.':
           strategy==='effects'?'Fits sends, inserts, enabled EQ and dynamics. Choose a scope with shared controls.':
           strategy==='preserve'?'Triples the preference for small changes to the current instrument.':
           strategy==='closest'?'Uses a wider refinement pass with one fifth of the usual penalty.':
           'Fits the instrument before corrective effects and checks their interaction.'}
          Set Naturalness to zero to disable penalties for movement, extremes and sharp resonance changes.
        </small>
        <label class="inline"><input type="checkbox" bind:checked={guard} disabled={blocked||proposed} onchange={()=>winner=undefined}/>Protect spectral balance</label>
        <small>Allow at most 0.2 points of extra spectral error on each training take.</small>
        <label class="inline"><input type="checkbox" bind:checked={live} disabled={blocked||proposed} onchange={()=>winner=undefined}/>Focus on the instrument in a live recording</label>
        <small>Reduce uncertain pitch, phase, treble and noise weights. Keep ambience, sends and added noise fixed. This cannot separate other performers.</small>
      </details>
      {#if multi&&file}
        <MatchSet track={source} {takes} disabled={blocked||proposed} add={addTake} change={setTakes} listen={hearTake}/>
      {:else if !multi}
        <small>Choose Whole instrument to train or check against more reference notes.{takes.length?' Additional takes are inactive.':''}</small>
      {/if}
    {/if}
    {#if route==='sample'}
      <small>Use Current blend or Model only to match the instrument.</small>
    {:else if !fields.length}
      <small>No knobs are available in this scope. Automated controls stay fixed. Try a different depth or scope.</small>
    {:else}
      <small>
        {#if depth==='quick'}
          Quick tries the main tone controls. Align the first attack in A and B for the best result.
        {:else}
          {depth==='deep'?'Deep compares onset timing, attack, early ringing, overtones and the evolving spectrum and waveform.':'Detailed explores more controls on the active sound source.'}
          {#if scope==='notes'}
            Choose Notes + shared controls to include {depth==='deep'?'instrument effects and enabled EQ or dynamics':'shared knobs'}.
          {:else if depth==='deep'}
            Master and Recording Space stay fixed.
          {/if}
          Longer searches can take several minutes. You can preview the best result early.
        {/if}
      </small>
      {#if depth==='deep'}
        {#if fields.some(f=>f.panel==='Fingerprint')}
        <small>Deep can refine excitation and fit up to ten resonance bands. Lock Fingerprint to keep its current settings.
          {scope==='notes'?'Each selected note can carry a private fingerprint.':'The fingerprint is shared by the instrument. Existing note fingerprints take precedence.'}</small>
        {/if}
        {#if fields.some(f=>f.id==='contour.phase1')}
          <small>On isolated notes, Deep can also adjust the phase and decay of audible harmonics. Lock Shaping to keep these settings fixed.</small>
        {/if}
        <details data-match-priorities>
          <summary>Matching priorities · {noPriorities?'All off':customPriorities?'Custom':'Balanced'}</summary>
          <div class="row">
            <button disabled={blocked||proposed||!customPriorities} onclick={()=>setPriorities({...defaultPriorities})}>Reset priorities</button>
            <small>Raise a weight to focus on that quality. Zero removes its weight. All start at 50.</small>
          </div>
          <div class="priority-grid">
            {#each objectiveKeys as k}
              <label>
                <span>{objectives[k][0]}<b>{priorities[k]}</b></span>
                <input type="range" min="0" max="100" step="1" value={priorities[k]} aria-label={objectives[k][0]+' priority'}
                  disabled={blocked||proposed} oninput={e=>setPriorities({...priorities,[k]:+e.currentTarget.value})}/>
                <small>{objectives[k][1]}</small>
              </label>
            {/each}
          </div>
        </details>
        {#if noPriorities}<small>Raise at least one matching priority above zero to run Deep.</small>{/if}
      {/if}
      <MatchLocks {fields} {scope} {locked} disabled={blocked||proposed} onchange={saveLocks}/>
      {#if !available}<small>Unlock a knob or panel to match.</small>{/if}
      {#if !canApply}<small>Preview only. Enable the physical model on the instrument to keep a match.</small>{/if}
      <small>{scope==='notes'?'Only audible selected notes in the window can change. Chords and very close attacks are measured together.':
        scope==='combined'?'Per-note adjustments stay on the selection. Shared settings affect the whole instrument, including unselected notes.':
        'This previews shared knobs for the whole instrument.'}
        {modified && !proposed?' Matching starts from B and replaces a manual preview only if it improves the result.':''}</small>
    {/if}
    {#if adjustedNotes && !proposed}
      <div class="row">
        <small>{adjustedNotes} selected {adjustedNotes===1?'note has':'notes have'} saved tone adjustments.</small>
        <button disabled={blocked} onclick={clearAdjustments}>Clear note adjustments</button>
      </div>
    {/if}
  </div>

  <div class="row actions" bind:this={playbackRow}>
    <button class="primary" disabled={!file||!engine||blocked} onclick={()=>render()}>Compare audio</button>
    {#if file}<button disabled={blocked||!engine} aria-pressed={active===title[0]} onclick={()=>listen(0)}>Play A</button>{/if}
    {#if before && file}<button disabled={blocked||!engine} aria-pressed={active===title[1]} onclick={()=>listen(1)}>Play B</button>{/if}
    {#if after && file}<button disabled={blocked||!engine} aria-pressed={active===title[2]} onclick={()=>listen(2)}>Play C</button>{/if}
    {#if interim}<button onclick={()=>interim && reviewMatch(interim)}>Preview best so far</button>{/if}
    {#if testing}<button onclick={stop}>{progress?'Cancel':'Stop comparison'}</button>{/if}
    {#if file}
      <label class="inline"><input type="checkbox" disabled={blocked} bind:checked={loop} onchange={stop}/>Loop comparison</label>
      {#if loop}
        <label>From · ms<input type="number" step="1" min="0" max={length*1000-10} value={fmt(beginMs)} disabled={blocked}
          onchange={e=>{stop();loopStart=readPreciseNumber(e.currentTarget,beginMs);}}/></label>
        <label>To · ms<input type="number" step="1" min={beginMs+10} max={length*1000} value={fmt(endMs)} disabled={blocked}
          onchange={e=>{stop();loopEnd=readPreciseNumber(e.currentTarget,endMs);}}/></label>
      {/if}
    {/if}
    <label class="inline"><input type="checkbox" checked={mono} disabled={blocked} onchange={()=>{stop();mono=!mono;}}/>Mono audition</label>
    <label class="inline"><input type="checkbox" checked={match} disabled={blocked} onchange={()=>{stop();match=!match;}}/>Match RMS level</label>
  </div>
  <small role="status">{progress || message || (active?'Playing '+active:playing?'Pause the song to compare.':!engine?'Enable audio to render and listen.':
    proposed?'A · Reference    B · Original    C · Adjusted':
    'Level matching adjusts playback only. Equal average levels can still sound different in loudness.')}</small>

  {#if matched && before && ref}
    <div class="results" role="region" aria-label="Reference match results">
      {#if candidates.length>1}
        <div class="candidates" data-match-candidates>
          <label>Match candidate
            <select value={candidate} disabled={blocked} onchange={e=>selectCandidate(+e.currentTarget.value)}>
              {#each candidates as choice,i}
                <option value={i}>{choice.label} · {fmt(100*choice.result.error)} points</option>
              {/each}
            </select>
          </label>
          <small>Play C to hear the selected match. Switch while looping C to compare at the same position. Keep changes applies this match only.</small>
        </div>
      {/if}
      {#if matched.diagnostics}
        <MatchReport result={matched} data={matched.diagnostics} {objectives} {info} {displayThreshold} settings={{route,room,master,mode,from,length,projectTiming,candidate:candidates[candidate].label,quality:original.articulation?.physical?.quality,
            sampleRate:before.clip.rate,instrument:source.instrument.name,takes:multi?takes.map(({noteId,from,seconds,validation})=>({noteId,from,seconds,validation})):[]}}
          disabled={blocked||!engine} onlisten={(i,j)=>listen(j,undefined,i)} checksPending={multi&&takes.filter(t=>t.validation).length>matched.diagnostics.examples.filter(e=>e.validation).length}/>
      {/if}
      {#if matched.diagnostics && matched.groups===1}
        <button disabled={blocked||!engine} onclick={inspectMatch}>Trace {proposed?'C':'B'} through signal stages</button>
      {/if}
      {#if proposed}
        <strong>C · Adjusted preview</strong>
        <small>Measured difference from {multi&&takes.length?'training takes':'A'} fell by {fmt(100*(1-(matched.diagnostics?matched.diagnostics.after/matched.diagnostics.before:matched.error/matched.initialError)))}% across {matched.trials} {matched.trials===1?'trial':'trials'}.
          {depth==='deep'?'Deep used your matching priorities.':'This compares tone, attack and decay at matched levels.'} Listen before keeping it.</small>
        {#if depth==='deep'}
          <div class="alignment">
            <span>Waveform correlation · {fmt(matched.waveBefore.correlation)} → {fmt(matched.waveAfter.correlation)}</span>
            <span>Envelope error · {fmt(matched.waveBefore.envelopeError)} → {fmt(matched.waveAfter.envelopeError)}</span>
            <span>Lag · {fmt(matched.waveBefore.lagMs)} → {fmt(matched.waveAfter.lagMs)} ms</span>
          </div>
          <small>Correlation closer to ±1 means a similar shape. Negative values mean opposite polarity. Lower envelope error is better.
            Alignment measures up to 8 ms of lag without moving notes.</small>
          {#if matched.initialComponents && matched.components}
            {@render scores(matched.initialComponents,matched.components)}
          {/if}
        {/if}
        {#if scope==='notes'}
          <small>{matched.rows.length} of {selection.length} selected notes would change · {matched.groups} {matched.groups===1?'window':'windows'}.
            Adjustments follow the instrument knobs. Protected notes stay unchanged.</small>
        {:else}
          {#if matched.patch.instrument || matched.patch.prints?.shared}<small>Shared settings affect the whole instrument, including unselected notes.</small>
          {:else}<small>Only selected notes would change.</small>{/if}
        {/if}
        {#if ref.confidence>.65 && before.confidence>.65 && Math.abs(ref.hz/before.hz-1)>.055}
          <small>The detected pitches differ. Check the trim and selected notes. Matching never rewrites pitch.</small>
        {/if}
        {#if matched.patch.prints}
          <details data-fit>
            <summary>Proposed resonance bands</summary>
            {#if matched.patch.prints.shared}
              {@render fitted('Whole instrument',matched.patch.prints.shared)}
            {/if}
            {#each [...(matched.patch.prints.local??[])] as [id,fp]}
              {@render fitted(noteName(source.notes.find(n=>n.id===id)?.key??fp.keys[0]),fp)}
            {/each}
          </details>
        {/if}
        <div class="changes">
          {#each matched.rows as row}
            <div class="change">
              <strong>{row.name}{row.start===undefined?'':' · '+fmt(row.start)+' s'}</strong>
              <div>
                {#each row.changes as change}
                  <div class="value"><span>{depth==='quick'?'':change.panel+' · '}{change.label}</span><span>{fmt(change.from)} → {fmt(change.to)}{depth==='quick'?'':change.unit??''}</span></div>
                {/each}
              </div>
            </div>
          {/each}
        </div>
        <div class="row">
          <button class="primary" disabled={!canApply||blocked} onclick={keepMatch}>Keep changes</button>
          <button disabled={blocked} onclick={discardMatch}>Discard changes</button>
        </div>
        <small>{canApply?'Nothing is saved until you keep it. Undo restores the previous settings in one step.':
          'This model is enabled only for audition. Enable it on the instrument to keep a match.'}</small>
      {:else}
        <small>{matched.initialError<.005?'A and B already measure very close.':'No tested settings brought B closer to A. Try a tighter trim or a more isolated recording.'}
          Your instrument is unchanged.</small>
        {#if depth==='deep' && matched.initialComponents && matched.components}
          {@render scores(matched.initialComponents,matched.components)}
        {/if}
      {/if}
    </div>
  {/if}

  <details data-inspection bind:this={inspectionPanel} bind:open={inspecting} ontoggle={e=>{if(!e.currentTarget.open&&active==='inspection')stop();}}>
    <summary>Signal inspection</summary>
    <small>Capture up to two seconds from the start of the excerpt. Select a note in the piano roll to inspect its written gesture. A recording is optional.</small>
    <div class="row">
      <button disabled={blocked||!engine} onclick={()=>render(false,true)}>Inspect B</button>
      {#if route!=='sample' && (modified||proposed) && before}
        <button disabled={blocked||!engine} onclick={()=>render(true,true)}>Inspect C</button>
      {/if}
      {#if trace}<small>{tracedC?'C · Adjusted':'B · Instrument'} · {fmt(trace.seconds*1000)} ms · {trace.sampleAttacks} SoundFont attacks</small>{/if}
    </div>
    {#if inspecting && trace && info}
      {#if ref}<StageTrace {trace} reference={ref.clip} pitchHz={440*2**((info.key-69)/12)} />{/if}
      {#if trace.attacks.length}
        <StringInspection attacks={trace.attacks} />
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
    <HarmonicComparison {rows} {phase} {ink} strike={trace?.attacks.length===1?trace.attacks[0]:undefined} {tracedC}/>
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
  {:else if proposed}
    <small>Keep or discard the match to continue adjusting knobs manually.</small>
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
  .inputs>div,.plot{min-width:0;background:#292929;border:1px solid #414141;padding:10px;display:grid;gap:8px;align-content:start;grid-template-columns:minmax(0,1fr)}
  .plot{border-top:2px solid var(--ink)}
  label{display:grid;gap:5px;font-size:13px;min-width:0}
  .row,.inline{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
  .row>label:not(.inline){flex:1}
  .matching,.results{min-width:0;display:grid;grid-template-columns:minmax(0,1fr);gap:8px;padding:10px;background:#282c2c;border-left:2px solid #89d9ca}
  .alignment{display:flex;flex-wrap:wrap;gap:6px 16px;color:#d1cbfc;font-size:12px}
  .matching select{max-width:100%;min-width:0}
  .match-button{background:#324641;color:#b5eddf;border-color:#587d74}
  .match-button:enabled:hover{background:#405b53}
  [data-match-options]{display:block;padding:7px 10px;background:#222727;line-height:1.5;overflow-wrap:anywhere}
  [data-match-options] summary{color:#bfdfd9;cursor:pointer}
  [data-match-options] .inline{margin-top:7px}
  details[data-match-priorities]{background:#222727;border-color:#414a48;padding:0 10px 7px;line-height:1.4}
  [data-match-priorities] summary{color:#bfdfd9;padding-top:7px}
  .priority-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(204px,100%),1fr));gap:10px 18px}
  .priority-grid label{align-content:start;border-top:1px solid #414a48;padding-top:7px;gap:2px}
  .priority-grid span{display:flex;justify-content:space-between;align-items:baseline;gap:6px;overflow-wrap:anywhere}
  .priority-grid b,.closer{color:#a6e3d6;font-weight:500}
  .priority-grid small{color:#b4bfbe}
  .farther{color:#ebbd7a}
  [data-match-scores] th,[data-match-scores] td{padding:6px 2px}
  [data-match-scores] summary{color:#d1cbfc}
  @media (pointer:coarse){.priority-grid input[type=range]{min-height:36px}}
  .results{background:#2c2932;--ink:#d1cbfc;border-color:#bcb7fc}
  .candidates{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(224px,100%),1fr));align-items:center;gap:8px 14px;padding-bottom:8px;border-bottom:1px solid #484550}
  .candidates select{width:100%}
  .changes{max-height:210px;overflow:auto;overscroll-behavior:contain}
  .change{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(150px,100%),1fr));gap:5px 12px;border-top:1px solid #484550;padding:7px 4px;line-height:1.55}
  .value{display:flex;justify-content:space-between;flex-wrap:wrap;gap:2px 8px}
  .value span:last-child{white-space:nowrap;color:#e4e0ff}
  .actions{padding:3px 0;scroll-margin-top:12px}
  .summary{border-left:2px solid #ebbd7a;padding-left:9px;display:grid;gap:4px;--ink:#ebbd7a}
  details{min-width:0}
  button,input,select{min-width:0;max-width:100%;min-height:32px;font-size:13px;overflow-wrap:anywhere}
  button[aria-pressed=true]{background:#354a50;color:#b9f4f3;outline:1px solid #79a8bc}
  input[type=number]{width:100%}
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
