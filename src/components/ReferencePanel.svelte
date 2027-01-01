<script lang="ts">
  import { phraseAvailable } from '../core/phrase-performance';
  import { applyGuidance, describeGuidance, learnGuidance, recordedExample, type Learned, type RecordingKind } from '../audio/reference-intelligence';
  import { onDestroy, tick, untrack } from 'svelte';
  import { clamp, patchId, type Patch, type Track, type Project } from '../core/project';
  import { directKit } from '../core/space';
  import { noteName } from '../core/instruments';
  import { isFretted } from '../core/families';
  import { isSustained } from '../core/sustained';
  import { familyOf,isStruck } from '../core/modelling';
  import { stringProbeSeconds, measureLift } from '../audio/string-readout';
  import { matchableStrings } from '../audio/string-choice';
  import { matchReference, applyMatch, clearNoteAdjustments, type MatchOptions, type Example, type MatchResult, type MatchScope } from '../audio/match-reference';
  import PresetResults from './PresetResults.svelte';
  import { findPreset, matchWithPresets, type SearchResult } from '../audio/preset-search';
  import { withPreset, type PresetScope } from '../audio/preset-selection';
  import FingerprintPanel from './FingerprintPanel.svelte';
  import type { Fingerprint } from '../core/fingerprint';
  import MatchLocks from './MatchLocks.svelte';
  import { strategies, searchFields, type MatchStrategy } from '../audio/match-policy';
  import MatchReport from './MatchReport.svelte';
  import { gestureMatch } from '../core/gesture-tone';
  import { ARTICULATIONS } from '../core/articulation';
  import SongReview from './SongReview.svelte';
  import { checkSong, songMeter, songSessions, type SongCheck, type SongSessions } from '../audio/song-context';
  import { matchPhrase, phrasePlayer, renderMatchPhrase, sharedAdjustment } from '../audio/match-phrase';
  import MatchSet from './MatchSet.svelte';
  import { isLocked, type MatchDepth } from '../audio/match-fields';
  import { defaultPriorities, objectiveKeys, type Objective, type Priorities } from '../audio/match-objectives';
  import StringInspection from './StringInspection.svelte';
  import StageTrace from './StageTrace.svelte';
  import SignalInspection from './SignalInspection.svelte';
  import { clipAudio, type SignalTrace } from '../audio/inspect-render';
  import type { InspectionStage } from '../audio/inspection-analysis';
  import type { AuditionPath } from '../audio/reference';
  import { TempoMap } from '../core/tempo';
  import type { AudioEngine } from '../audio/engine';
  import { onRenderGrid } from '../audio/match-wave';
  import { importReferenceFile } from '../storage/audio-project';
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
  let route=$state<AuditionPath>('current');
  const soloStem=$derived(route==='modelStem'||route==='sampleStem');
  const listenOnly=$derived(route==='sample'||soloStem);
  let original=$derived(route==='model' && canModel ? auditionSource(source,'model') : source);
  let profile=$derived(colour(original));
  let canApply=$derived(!listenOnly && colour(source).id===profile.id);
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
  type ReachChoice=MatchScope|'gesture';
  let requestedScope=$state<ReachChoice>();
  let depth=$state<MatchDepth>('quick');
  let strategy=$state<MatchStrategy>('balanced');
  let eventAware=$state(false);
  let reviewFinalists=$state(false);
  let refinement=$state<'original'|'diverse'|'reserved'|'joint'>('original');
  let pairedBudget=$state(false);
  let auditory=$state(true);
  let recordingKind=$state<RecordingKind>('unknown');
  let learned=$state.raw<Learned>();
  let learnedPreview=$state.raw<Reading>();
  let naturalness=$state(40), live=$state(false), guard=$state(false);
  // Auto Performance interprets the full track before a selection is sliced.
  // Keep the original variation seed too, unless the listener opts out.
  let projectTiming=$state(untrack(()=>!!source.autoPerformance?.enabled));
  let takes=$derived((reference?.takes??[]).filter(t=>t.trackId===source.id));
  // A gesture tone reaches other notes too. Keep it available for explicit
  // requests, but never infer permission to share it from a single strike.
  const offerPop=$derived.by(()=>{
    if(depth!=='deep'||mode!=='notes'||selection.length!==1||route!=='current'||
        takes.length||!isFretted(family)||!['balanced','closest','preserve'].includes(strategy))return false;
    try{return songSessions(score,source,excerpt())?.gesture==='pop';}
    catch{return false;}
  });
  const matchScope=$derived(requestedScope==='gesture' && !offerPop ? 'notes' :
    requestedScope ?? 'notes');
  const scope=$derived(mode==='notes' && matchScope!=='gesture'?matchScope:'instrument');
  let multi=$derived(depth==='deep'&&scope==='instrument'&&matchScope!=='gesture');
  let loop=$state(false),loopStart=$state(0),loopEnd=$state<number>();
  const beginMs=$derived(clamp(loopStart,0,length*1000-10));
  const endMs=$derived(clamp(loopEnd??length*1000,beginMs+10,length*1000));
  const objectives:Record<Objective,[string,string]>={
    attack:['Attack texture','The sound of contact during the first 40 ms.'],
    contact:['First contact','Level and treble in the first 10 ms and presence at 10–25 ms. Isolated hits use several onset thresholds.'],
    body:['H2 evolution','Level around the second harmonic at 80–140 and 160–210 ms for resolved single notes.'],
    peaks:['Upper peaks','Narrower bands within 2–5 kHz during early ringing and sustain.'],
    lowPhase:['Low-frequency phase','Waveform below 550 Hz and the angle of the lowest three harmonics at the full-note lag.'],
    energyTiming:['Energy timing','Compare eight 5 ms intervals, the arrival of 10%, 25%, 50% and 75% of each band’s attack energy, and which band arrives first.'],
    contactWave:['Contact waveform','Compare a fixed audible attack with contact at 1%, 5% and 10% of peak and small timing shifts. On direct recordings this also protects an already clear 10% match.'],
    ringTexture:['Ring texture','Compare peak positions, dips, level and how the spectrum changes as a single note rings. Needs 180 ms of audible material.'],
    phaseEvolution:['Phase evolution','Score how H1–H3 change over time. Deep also tests level and phase curves through H6 when the partials are resolved.'],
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
  const controls=$derived(searchFields(original,depth,scope,route==='model',strategy,live));
  // These are the only controls that gestureMatch can store. Keep this
  // search restriction separate from locks the player saved for later.
  const fields=$derived(matchScope==='gesture'
    ? controls.filter(f=>f.id==='tone'||f.id.startsWith('contour.')) : controls);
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
    resetLearning();
    resetPresets();
    depth=next;
    if(depth==='quick'&&matchScope==='combined')requestedScope='notes';
    winner=undefined;
  }
  // Keep the entire shortlist until the comparison is cleared. Every view,
  // audition and commit below uses the same selected snapshot.
  let winner=$state.raw<MatchResult>();
  let presetResult=$state.raw<SearchResult>();
  let presetScope=$state<PresetScope>(untrack(()=>family==='other'?'all':'family'));
  let followPitch=$state(true);
  let includePresets=$state(false);
  let presetBudget=$state(120);
  const canSearch=$derived(multi && route==='current' && !live && (strategy==='balanced'||strategy==='closest'));
  const jointSearch=$derived(canSearch&&includePresets);
  let searching=$state(false);
  let presetMessage=$state('');
  function resetPresets(){
    presetResult=undefined;
    presetMessage='';
  }
  function referencePitch(primary:Reading,selected:number){
    return mode==='pitch'&&followPitch&&!source.instrument.isDrum&&resolvedPitch(primary)&&primary.confidence>=.4
      ?clamp(Math.round(69+12*Math.log2(primary.hz/440)),0,127):selected;
  }
  async function searchLibrary(){
    const audio=engine;
    if(!audio||!reference||blocked||proposed||soloStem||route==='model')return;
    resetPresets();
    const job=begin('Measuring the reference…');
    searching=true;
    try{
      const primary=readRef();
      const test=excerpt();
      test.key=referencePitch(primary,test.key);
      const examples=[{q:test,reference:primary.clip}];
      for(const take of multi?takes:[]){
        if(take.validation)continue;
        examples.push({q:{...test,mode:'notes',selection:[take.noteId],seconds:take.seconds},reference:analysisClip(take.buffer,take.from,take.seconds)});
      }
      const targets=examples.map(({q,reference})=>{
        const audition=auditionProject(score,source,q);
        if(audition.tracks[0].notes.filter(n=>n.velocity>0).length!==1)
          throw Error('Choose a test note or a single written note for each recording.');
        const {key,velocity}=auditionInfo(audition);
        return {key,velocity,reference};
      });
      const result=await findPreset({banks:audio.profileBanks,track:source,scope:presetScope,
        targets,signal:job.signal,progress:text=>{if(!job.signal.aborted)progress=text;},
        render:(candidate,index)=>{
          const q=examples[index].q;
          return renderClip(audio,auditionProject(score,candidate,q),job,()=>{},undefined,true,q.seconds);
        }});
      job.signal.throwIfAborted();
      if(mode==='pitch'&&test.key!==key){
        // Keep Compare and subsequent Deep refinement on the verified pitch.
        // This is a local audition setting, never an edit to a written note.
        key=test.key;
        before=after=undefined;info=undefined;trace=undefined;winner=undefined;
      }
      presetResult=result;
      stop();
    }catch(error){
      if(!job.signal.aborted)presetMessage=error instanceof Error?error.message:'Preset search failed.';
      report(error,job);
    }
  }
  function usePreset(patch:Patch){
    if(blocked||!presetResult||!engine||!engine.presets.some(p=>patchId(p)===patchId(patch)))return;
    const updated=withPreset(source,patch);
    if(updated===source)return;
    invalidate();
    onPerformance({...score,tracks:score.tracks.map(t=>t.id===source.id?updated:t)});
  }
  let candidate=$state(0);
  const candidates=$derived(winner?[{label:winner.diagnostics?.presetSearch?.selected.name??'Best overall',result:winner},...winner.alternatives??[]]:[]);
  const matched=$derived(candidates[candidate]?.result);
  // A marker belongs to this comparison only. Keep the match and its
  // scheduled readings immutable even while dragging or saving a report.
  let liftMarker=$state<number>();
  const lift=$derived(matched?.diagnostics?.recordingLift);
  const measuredLift=$derived(lift&&ref&&liftMarker!==undefined
    ?measureLift(ref.clip,lift.anchor,liftMarker):lift);
  const liftMs=$derived(measuredLift?.markerMs??measuredLift?.anchor.assumedMs??0);
  const clipMs=$derived(ref?1000*ref.clip.left.length/ref.clip.rate:0);
  const reportData=$derived(matched?.diagnostics&&measuredLift&&measuredLift!==lift
    ?{...matched.diagnostics,recordingLift:measuredLift,referenceReleaseDb:measuredLift.db}
    :matched?.diagnostics);
  let interim=$state.raw<MatchResult>();
  let heard=$state.raw<MatchResult>();
  let earlyNode=$state.raw<AudioBufferSourceNode>();
  let earlyError=$state('');
  let playbackRow:HTMLDivElement;
  let proposed=$derived(!!matched?.rows.length);
  let adjustedNotes=$derived.by(()=>{
    if (!selection.length) return 0;
    const ids=new Set(selection);
    return source.notes.filter(n=>!n.protected && ids.has(n.id) &&
      (n.noteColour || n.fingerprint || n.excitation || (n.contour && Object.keys(n.contour).length))).length;
  });
  let rows=$derived([ref,before,after].filter((x):x is Reading=>!!x));
  let advice=$derived(!listenOnly&&ref&&before?suggestion(ref,before,original):undefined);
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
    searching=false;
    stopEarly();
    heard=undefined;
    earlyError='';
    request?.abort();
    request=undefined;
    interim=undefined;
    progress='';
    if(play){ play.onended=null; play.stop(); play.disconnect(); play=undefined; }
    active='';
    testing=false;
  }
  onDestroy(stop);
  function resetLearning(){
    learned=undefined;
    learnedPreview=undefined;
  }
  function invalidate(clearRef=false){
    resetLearning();
    resetPresets();
    stop();
    clearSongChecks();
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
      const buffer=await importReferenceFile(value,engine?.voiceContext.sampleRate??48000);
      if(job.signal.aborted)return;
      if(buffer.duration<.04)throw Error('Choose a recording at least 40 ms long.');
      // A one-second trim can cut off the end of an isolated bass note.
      // Cover key-up on first load, leaving subsequent manual trims alone.
      let requested=1;
      if(mode==='notes' && selection.length===1 && route==='current' && matchableStrings(source)){
        try {
          const note=auditionProject(score,source,{...excerpt(),seconds:12});
          requested=stringProbeSeconds(note,engine?.voiceContext.sampleRate??buffer.sampleRate);
        } catch { /* A missing or silent selection never blocks import. */ }
      }
      // Only replace the previous recording after the new one is ready.
      recordingKind='unknown';
      reference = {
        buffer,
        name: value.name, takes: reference?.takes,
        from: 0,
        length: Math.min(requested, buffer.duration),
        overview: waveform(cut(buffer, 0, buffer.duration), 520)
      };
      invalidate(true);
    }catch(e){report(e,job);}
  }
  function setTakes(next:ReferenceTake[]){
    resetLearning();
    resetPresets();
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
      const buffer=await importReferenceFile(value,engine?.voiceContext.sampleRate??48000);
      if(job.signal.aborted)return;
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
  // Share the last trim per source between Compare, preset screening,
  // Deep, and check-only measurements. Never resample a previous trim.
  const trims=new WeakMap<AudioBuffer,{from:number;seconds:number;clip:ReturnType<typeof cut>}>();
  function analysisClip(buffer:AudioBuffer,start:number,seconds:number){
    const rate=engine?.voiceContext.sampleRate??buffer.sampleRate;
    const cached=trims.get(buffer);
    if(cached && cached.from===start && cached.seconds===seconds && cached.clip.rate===rate)return cached.clip;
    const clip=onRenderGrid(cut(buffer,start,seconds),rate);
    trims.set(buffer,{from:start,seconds,clip});
    return clip;
  }
  function readRef(){
    if(!file)throw Error('Choose a WAV or MP3 first.');
    const clip=analysisClip(file,from,length);
    if(ref?.clip!==clip)ref=analyse(clip);
    return ref;
  }
  function excerpt(): Excerpt {
    return {path:route,mode,key,velocity,start,seconds:length,selection,room,master,projectTiming};
  }

  // Decode the very same offline WAV that Compare audio uses. A match never
  // touches project history or the live instrument while trying candidates.
  async function renderClip(audio:AudioEngine, session:Project, job:AbortController,
    notify:(p:number)=>void, receive?:(data:SignalTrace)=>void, trial=false, seconds=length, seek=0) {
    const blob=await audio.renderWav(session,job.signal,p=>{if(!job.signal.aborted)notify(p);},
      undefined,receive?{seconds,receive}:undefined,trial?seconds:undefined,seek,'matched');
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

  const savedTouch=$derived(source.intelligence?.reference);
  const supportsTouch=$derived(phraseAvailable(score,{...source,intelligence:{
    ...(source.intelligence??{version:1,mode:'natural'}),enabled:true,performance:true}}));
  const canLearn=$derived(supportsTouch&&!!file&&!!engine&&!blocked&&!proposed&&!live&&!master&&!room&&
    route==='current'&&!source.autoPerformance?.enabled&&!source.stringTiming&&!source.instrument.isDrum&&
    (recordingKind==='phrase'&&mode!=='pitch'||recordingKind==='takes'&&multi));
  async function learnTouch(){
    const audio=engine;
    if(!canLearn||!audio)return;
    const job=begin('Checking notes against the recording…');
    resetLearning();
    try{
      const primary=readRef();
      // Re-evaluate against a neutral reference setting on every pass.
      // This prevents a second analysis from fitting a residual on top
      // of the listener's previously accepted reference adjustment.
      const neutral=applyGuidance(score,source.id);
      const track=neutral.tracks.find(t=>t.id===source.id)!;
      const examples=[{q:excerpt(),clip:primary.clip}];
      if(recordingKind==='takes'){
        for(const take of takes.filter(t=>!t.validation)){
          examples.push({q:{...excerpt(),mode:'notes',selection:[take.noteId],seconds:take.seconds},
            clip:analysisClip(take.buffer,take.from,take.seconds)});
        }
      }
      const recorded=[];
      for(const {q,clip} of examples){
        const part=auditionProject(neutral,track,q);
        const initial=await renderClip(audio,part,job,()=>{},undefined,true,q.seconds);
        job.signal.throwIfAborted();
        recorded.push(recordedExample(part,clip,initial));
      }
      const result=learnGuidance(recordingKind,family,recorded);
      if(result.guidance){
        const next=applyGuidance(score,source.id,result.guidance);
        const session=auditionProject(next,next.tracks.find(t=>t.id===source.id)!,excerpt());
        const heard=await renderClip(audio,session,job,()=>{},undefined,true);
        job.signal.throwIfAborted();
        learnedPreview=analyse(heard);
      }
      learned=result;
      stop();
    }catch(error){report(error,job);}
  }
  function keepTouch(remove=false){
    if(blocked||proposed||(!remove&&(!canLearn||!learned?.guidance)))return;
    const next=applyGuidance(score,source.id,remove?undefined:learned?.guidance);
    invalidate();
    onPerformance(next);
  }

  async function findMatch(){
    const audio=engine;
    if(!audio||!file||blocked||listenOnly||!available||noPriorities||proposed)return;
    const job=begin('Measuring A and B…');
    try {
      const target=readRef();
      if(jointSearch){
        resetPresets();
        const pitch=referencePitch(target,key);
        if(pitch!==key){
          key=pitch;
          before=after=undefined;info=undefined;trace=undefined;winner=undefined;
        }
      }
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
        const clip=analysisClip(take.buffer,take.from,take.seconds);
        analyse(clip);
        const previous=await renderClip(audio,part,job,()=>{},undefined,true,take.seconds);
        examples.push({label,session:part,seconds:take.seconds,validation:take.validation,reference:clip,before:previous});
      }
      const options:MatchOptions={
        examples,strategy,naturalness,live,guard,eventAware,refinement,reviewFinalists,auditory,
        maxTrials:jointSearch?presetBudget:depth==='deep'&&eventAware&&!live&&pairedBudget&&session.tracks[0].notes.length===1?300:undefined,
        session,seconds:length,scope,depth,original,modelOnly:route==='model',
        locked:matchScope==='gesture'?[...locked,...controls.filter(f=>!fields.includes(f)).map(f=>f.id)]:locked,
        priorities:depth==='deep'?priorities:undefined,
        reference:target.clip,before:initial.clip,signal:job.signal,
        onImprovement:result=>{if(!job.signal.aborted && result.rows.length)interim=result;},
        render:(trial,index,limit,label,duration)=>{
          progress='Trying '+label+' · '+index+' of up to '+limit;
          // A shared contour would also affect the opposite side of a
          // velocity fade. Audition the exact correction we could save.
          if(matchScope==='gesture'){
            const base=session.tracks[0];
            const local=gestureMatch(base,trial.tracks[0],'pop').track??base;
            trial={...trial,tracks:[local]};
          }
          return renderClip(audio,trial,job,()=>{},undefined,true,duration);
        }
      };
      const result=jointSearch
        ?await matchWithPresets(options,audio.profileBanks,presetScope,msg=>{if(!job.signal.aborted)progress=msg;})
        :await matchReference(options);
      job.signal.throwIfAborted();
      reviewMatch(result);
      if(selection.length && mode!=='passage' && contextPlan)void validateSong(true);
    }catch(e){report(e,job);}
  }
  function reviewMatch(result:MatchResult){
    // Keep an auditioned snapshot reachable on completion and cancellation.
    // Taking the heard preview also retains any later improvement.
    const extra=result===heard?interim:heard;
    if(extra && extra.clip!==result.clip && !result.alternatives?.some(a=>a.result.clip===extra.clip)){
      const label=extra===heard?'Earlier audition':'Later improvement';
      result={...result,alternatives:[...result.alternatives??[],{label,result:extra}]};
    }
    // A verified candidate already contains the rendered audio. Cancelling
    // further trials cannot replace it when a pending decode finishes.
    const reading=result.rows.length ? analyse(result.clip) : undefined;
    stop();
    if(reading){
      after=reading;
      if(tracedC)trace=undefined;
      draft={};evolving=undefined;
    }
    clearSongChecks();
    candidate=0;
    liftMarker=undefined;
    winner=result;
    gestureOnly=matchScope==='gesture';
    void tick().then(()=>{
      if(matched===result)playbackRow?.scrollIntoView({block:'start',inline:'nearest'});
    });
  }
  // Only fully rendered candidates reach this step. Leave the isolated
  // ranking alone: other instruments in a mix can mask a genuine improvement.
  let baseline=$state.raw<SongCheck>();
  let checks=$state.raw(new Map<MatchResult,SongCheck>());
  let gestureChecks=$state.raw(new Map<MatchResult,SongCheck>());
  let gestureOnly=$state(false);
  const sharedCheck=$derived(matched && checks.get(matched));
  const gestureCheck=$derived(matched && gestureChecks.get(matched));
  const checked=$derived(gestureOnly?gestureCheck:sharedCheck);
  const performanceCheck=$derived(depth==='deep' && route==='current' && proposed);
  const contextResult=$derived.by(()=>{
    if(!performanceCheck || !matched)return;
    try{
      const shared=applyMatch(source,matched.patch);
      const plan=songSessions(score,shared,excerpt());
      // An inferred or generic pitch is not a request to change a technique.
      if(mode!=='notes'||scope!=='instrument'||!plan?.gesture)return {plan};
      const kind=plan.gesture;
      const label=ARTICULATIONS.find(a=>a.id===kind)!.label;
      const option=gestureMatch(source,shared,kind);
      return {plan,option,kind,label};
    }
    catch(e){return {error:e instanceof Error?e.message:'Could not prepare this performance.'};}
  });
  const gestureTrack=$derived(contextResult?.option?.track);
  const contextPlan=$derived(gestureOnly && gestureTrack
    ? songSessions(score,gestureTrack,excerpt()) : contextResult?.plan);
  const gestureLabel=$derived(contextResult?.label);
  const reach=$derived(gestureOnly ? gestureLabel+' only' : 'Whole instrument');
  function levels(check?:SongCheck){
    return check && {selected:check.selectedMeter,song:check.songMeter};
  }
  const meter=$derived(performanceCheck && ref ? songMeter(ref.clip) : undefined);
  const measuredReference=$derived(meter && ref && meter(ref.clip));
  const measuredPreview=$derived(meter && matched && meter(matched.clip));
  const contextReport=$derived(checked && baseline ? {
    tick:checked.tick,seek:checked.seek,inferred:checked.inferred,details:checked.details,
    ...(gestureTrack && {reach,wholeInstrument:levels(sharedCheck),gestureOnly:levels(gestureCheck),
      gesture:contextResult?.kind,gestureSettings:gestureTrack.gestureTones?.[contextResult!.kind!]}),
    reference:measuredReference,preview:measuredPreview,
    selected:{before:baseline.selectedMeter,after:checked.selectedMeter},
    song:{before:baseline.songMeter,after:checked.songMeter}
  } : undefined);
  type PhraseReview={
    choice:MatchResult; gesture:boolean; engine:AudioEngine; score:Project;
    complete:boolean; summary:Awaited<ReturnType<typeof renderMatchPhrase>>['summary'];
  };
  let phraseReview=$state.raw<PhraseReview>();
  const reviewed=$derived(phraseReview && phraseReview.choice===matched && phraseReview.gesture===gestureOnly &&
    phraseReview.engine===engine && phraseReview.score===score ? phraseReview : undefined);
  const reviewRequired=$derived(!!matched && sharedAdjustment(matched.patch,gestureOnly));
  const pendingPhrase=$derived(reviewRequired && !reviewed?.complete);
  const riskyPhrase=$derived(reviewed?.summary.reversals.some(r=>r.large));
  const canKeep=$derived(canApply && !blocked && !pendingPhrase && !riskyPhrase && (!gestureOnly || (!!checked && !!gestureTrack)));
  function clearSongChecks(){
    phraseReview=undefined;
    baseline=undefined;
    checks=new Map();
    gestureChecks=new Map();
    gestureOnly=false;
  }
  async function changeReach(local:boolean){
    if(blocked || gestureOnly===local || !gestureTrack)return;
    stop();
    gestureOnly=local;
    await tick();
    if(!checked)await validateSong(false,true);
  }
  function listenSong(kind:'selected'|'phrase',index:number){
    if(!baseline || !checked)return;
    void listen(index,undefined,undefined,{rows:[baseline[kind],checked[kind]],kind});
  }
  async function validateSong(automatic=false,compare=false){
    const audio=engine,plan=contextPlan,choice=matched,measure=meter;
    if(!audio||blocked||!plan||!choice||!measure)return;
    const job=begin('Checking the written performance…');
    try{
      const run=(sessions:SongSessions,label:string)=>checkSong(sessions,length,measure,
        (session,seconds,seek,stage)=>renderClip(audio,session,job,p=>{
          progress=label+' · '+stage+' · '+Math.round(100*p)+'%';
        },undefined,true,seconds,seek),job.signal);
      if(!baseline) {
        const originalPlan=songSessions(score,source,excerpt());
        if(!originalPlan)throw Error('Choose an audible placement in the song.');
        const originalCheck=await run(originalPlan,'B');
        job.signal.throwIfAborted();
        baseline=originalCheck;
      }
      // Limit automatic work to the winner and one distinct runner-up.
      // Other choices use the same cached B, on demand.
      const list=automatic&&!gestureOnly?candidates.slice(0,2):[candidates[candidate]];
      for(const row of list) {
        if(!row.result.rows.length || (gestureOnly?gestureChecks:checks).has(row.result))continue;
        const sessions=row.result===choice?plan:songSessions(score,applyMatch(source,row.result.patch),excerpt());
        if(!sessions)continue;
        const check=await run(sessions,row.label);
        job.signal.throwIfAborted();
        if(gestureOnly)gestureChecks=new Map(gestureChecks).set(row.result,check);
        else checks=new Map(checks).set(row.result,check);
      }
      stop();
      if(!automatic&&!compare)listenSong('phrase',1);
    }catch(e){report(e,job);}
  }
  function selectCandidate(index:number) {
    const next=candidates[index]?.result;
    if(blocked || !next || next===matched) return;
    const reading=analyse(next.clip);
    const replay=active===title[2];
    if(!replay)stop();
    candidate=index;
    gestureOnly=matchScope==='gesture';
    after=reading;
    if(tracedC)trace=undefined;
    message='';
    // listen() shares the current loop position across A, B and C.
    if(replay)void listen(2);
  }
  async function auditionPhrase(){
    const audio=engine,choice=matched,song=score,gesture=gestureOnly;
    if(!audio||!choice||blocked||!reviewRequired)return;
    const job=begin('Rendering the original phrase…');
    try{
      await audio.activate();
      job.signal.throwIfAborted();
      const updated=gesture?gestureTrack:applyMatch(source,choice.patch);
      if(!updated)throw Error('Choose an available correction first.');
      const plan=matchPhrase(song,source,updated,excerpt());
      const pair=await renderMatchPhrase(plan,job.signal,(part,seconds)=>{
        progress=part===plan.original?'Rendering the original phrase…':'Rendering the adjusted phrase…';
        return renderClip(audio,part,job,()=>{},undefined,true,seconds);
      });
      const ctx=audio.voiceContext;
      await audio.activate();
      job.signal.throwIfAborted();
      const current=()=>audio===engine && song===score && choice===matched && gesture===gestureOnly;
      if(!current()){stop();return;}
      const result={engine:audio,choice,gesture,score:song,summary:pair.summary};
      const node=phrasePlayer(ctx,pair);
      play=node;
      // stop() clears onended before stopping playback. A cancelled preview
      // must never unlock a different candidate, bank or reach.
      node.onended=()=>{
        if(play!==node)return;
        if(!job.signal.aborted && current())phraseReview={...result,complete:true};
        stop();
      };
      node.start();
      progress='';
      active='phrase comparison';
    }catch(error){report(error,job);}
  }
  function keepMatch(){
    if(!matched||!proposed||!after||!canKeep)return;
    const updated=gestureOnly?(checked && gestureTrack):applyMatch(source,matched.patch);
    if(!updated)return;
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
    clearSongChecks();
    message='Preview discarded. Your settings are unchanged.';
  }
  function tryLocal(){
    if(blocked || mode!=='notes')return;
    discardMatch();
    requestedScope='notes';
    resetPresets();
    message='Shared changes discarded. Match again to adjust just the selected notes.';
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
      const instrument=!tweak?source:proposed && matched?
        (matchScope==='gesture' ? gestureTrack??original : applyMatch(original,matched.patch)):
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
      await engine.activate();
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
  function makePlayer(ctx:AudioContext,row:Reading,list:Reading[],cycle=false){
    const c=row.clip;
    const first=cycle?Math.round(beginMs*.001*c.rate):0;
    const last=cycle?Math.min(c.left.length,Math.round(endMs*.001*c.rate)):c.left.length;
    const buffer=ctx.createBuffer(2,last-first,c.rate);
    const volume=match?matchTarget(list)/row.rms:Math.min(1,.95/row.peak);
    for(let ch=0;ch<2;ch++){
      const out=buffer.getChannelData(ch),x=ch?c.right:c.left;
      for(let i=0;i<out.length;i++)out[i]=(mono?(c.left[first+i]+c.right[first+i])*.5:x[first+i])*volume*Math.min(1,i/(.002*c.rate),(out.length-i-1)/(.003*c.rate));
    }
    const node=ctx.createBufferSource();
    node.buffer=buffer;
    node.connect(ctx.destination);
    return node;
  }
  function stopEarly(){
    if(!earlyNode)return;
    earlyNode.onended=null;
    earlyNode.stop();
    earlyNode.disconnect();
    earlyNode=undefined;
  }
  // This player is independent of the offline job. Auditioning never
  // cancels the search, and rotating the shortlist cannot change its buffer.
  async function hearEarly(){
    const job=request,result=interim;
    if(!engine||!job||!result)return;
    stopEarly();
    earlyError='';
    try{
      const ctx=engine.voiceContext;
      await engine.activate();
      if(job.signal.aborted)return;
      const row=analyse(result.clip);
      stopEarly();
      const node=makePlayer(ctx,row,[...rows,row]);
      node.onended=()=>{if(earlyNode===node)stopEarly();};
      earlyNode=node;
      node.start();
      heard=result;
    } catch {
      if(!job.signal.aborted)earlyError='Could not play this preview. The search is still running.';
    }
  }
  function cancel(){
    if(interim){
      reviewMatch(interim);
      message='Search stopped. The latest preview is ready to review. Nothing was saved.';
    }else stop();
  }
  let started=0;
  async function listen(index:number,preview?:Reading,takeIndex?:number,context?:{rows:Reading[];kind:string}){
    if(!engine||blocked)return;
    const cycle=loop && !preview && !context && takeIndex===undefined;
    const sync=cycle && !!play?.loop;
    const job=begin('Preparing…');
    try{
      readRef();
      const pair=takeIndex!==undefined?matched?.auditions?.[takeIndex]:undefined;
      const list=pair?[pair.reference,pair.before,pair.after].map(analyse):context?.rows??rows;
      let row=preview??list[index];
      if(index===0 && !preview && !context && file){
        const take=pair && takeIndex ? [...takes.filter(t=>!t.validation),...takes.filter(t=>t.validation)][takeIndex-1] : undefined;
        const buffer=take?.buffer??file;
        if(buffer.sampleRate!==row.clip.rate)
          row={...row,clip:cut(buffer,take?.from??from,take?.seconds??length)};
      }
      const ctx=engine.voiceContext;
      await engine.activate();
      if(job.signal.aborted)return;
      const node=makePlayer(ctx,row,preview?[...rows,preview]:list,cycle);
      node.onended=()=>{if(play===node)stop();};
      play=node;
      node.loop=cycle;
      const offset=sync?(ctx.currentTime-started)%node.buffer!.duration:0;
      started=ctx.currentTime-offset;
      node.start(0,offset);
      progress='';
      active=context?context.kind+index:preview?'Trim preview':pair?'Additional take':title[index];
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
        <small>{reference.name} · {fmt(file.duration)} s · {file.sampleRate} Hz source · {engine?.voiceContext.sampleRate??file.sampleRate} Hz analysis</small>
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
          <label>Pitch<select bind:value={key} disabled={blocked} onchange={()=>{followPitch=false;invalidate();}}>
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
            <option value="sampleStem">Sample in current blend</option>
            <option value="modelStem">Model in current blend</option>
            <option value="model">{isFretted(family)?'Evolving only (100%)':'Model only'}</option>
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
      {#if soloStem}<small>Listen to one layer at its current level. The gesture and generator stay the same. A missing layer is silent.</small>{/if}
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
  {#if file}
    <details class="finder">
      <summary>Find a SoundFont preset</summary>
      <div class="matching">
        <small>Use an isolated strike. Schreger screens the loaded libraries, then checks the strongest sounds through the selected audition path. No changes until you choose a preset.</small>
        <div class="row">
          {#if !source.instrument.isDrum}
            <label>Search in
              <select aria-label="Preset search scope" disabled={blocked} bind:value={presetScope} onchange={resetPresets}>
                <option value="family">Current instrument family</option>
                <option value="all">All melodic presets</option>
              </select>
            </label>
          {/if}
          <button disabled={blocked||!engine||proposed||soloStem||route==='model'} class="primary" onclick={searchLibrary}>Find best preset</button>
        </div>
        {#if mode==='pitch'&&!source.instrument.isDrum}
          <label class="inline"><input type="checkbox" disabled={blocked} bind:checked={followPitch} onchange={resetPresets}/>Use detected pitch when clear</label>
        {/if}
        {#if route==='model'}<small>Choose Current blend or SoundFont only to compare samples.</small>{/if}
        {#if multi}<small>Includes training takes. Check-only recordings stay separate.</small>{/if}
        <small>Uses the whole track's instrument. Existing controls, fingering and manual gestures stay in place. Bank-specific alternate layers restrict the search to compatible libraries.</small>
        {#if searching}<div class="row"><small aria-live="polite">{progress}</small><button onclick={stop}>Cancel search</button></div>{/if}
        {#if presetMessage}<small role="alert">{presetMessage}</small>{/if}
        {#if presetResult}
          {#key presetResult}
            <PresetResults report={presetResult} current={source.instrument} disabled={blocked||proposed}
              onUse={usePreset} onListen={row=>listen(1,analyse(row.clip))} onReference={()=>listen(0)}/>
          {/key}
        {/if}
      </div>
    </details>
  {/if}
  {#if file||savedTouch}
    <details class="finder" data-reference-style>
      <summary>Learn touch from a recording{savedTouch?' · saved':''}</summary>
      <div class="matching">
        {#if savedTouch}
          <small>Saved for this part · {describeGuidance(savedTouch)}</small>
          <button disabled={blocked||proposed} onclick={()=>keepTouch(true)}>Remove saved touch</button>
        {/if}
        {#if file}
          <label>What’s in the recording?
            <select disabled={blocked||proposed} bind:value={recordingKind} onchange={resetLearning}>
              <option value="unknown">Unsure</option>
              <option value="phrase">One instrument · solo phrase</option>
              <option value="takes">One instrument · separate notes</option>
              <option value="mixed">Mixed recording</option>
            </select>
          </label>
          {#if recordingKind==='unknown'||recordingKind==='mixed'}
            <small>Use a solo recording to learn touch. Schreger cannot separate players from a mix.</small>
          {:else if !supportsTouch}
            <small>Existing performance, layering or tone settings take priority. Try a separate plain part to hear an interpretation.</small>
          {:else if live||master||room||route!=='current'||source.autoPerformance?.enabled||source.stringTiming||source.instrument.isDrum}
            <small>Needs a pitched solo instrument on Current blend. Use direct audio without room or master processing, saved string timing or legacy Auto Performance.</small>
          {:else}
            {#if recordingKind==='phrase'}
              <small>Choose Selected notes or Source passage. Match a solo line with at least three non-overlapping notes of 200 ms or longer. Trim to the first attack. The notes must follow the written timing.</small>
            {:else}
              <small>Choose Deep and Whole instrument. Add at least two training takes to one primary strike. Separate files teach attack only. Check-only takes stay independent.</small>
            {/if}
            <div class="row">
              <button disabled={!canLearn} onclick={learnTouch}>Analyse touch</button>
              {#if learnedPreview&&learned?.guidance}
                <button disabled={!canLearn} onclick={()=>listen(2,learnedPreview)}>Hear interpretation</button>
                <button disabled={!canLearn} onclick={()=>keepTouch()}>Use touch on this part</button>
              {/if}
            </div>
            {#if learned}<small role="status">{learned.message}</small>{/if}
            <small>Saving enables automatic performance on this part. Only relative settings transfer. Recording effects can also change these measurements. The written notes and recording stay intact.</small>
          {/if}
        {/if}
      </div>
    </details>
  {/if}
  <FingerprintPanel track={source} reference={ref?.clip} before={before?.clip} pitch={info?.key??key}
    disabled={blocked||proposed} getBaseline={()=>renderFingerprint()} onPreview={previewFingerprint}
    selected={selectedProfiles[0]?.fingerprint} removable={selectedProfiles.some(n=>!n.protected)}
    onRemoveLocal={removeLocalProfiles} onChange={applyFingerprint}/>
  <div class="matching">
    <div class="row">
      <button class="match-button" disabled={!file||!engine||blocked||proposed||listenOnly||!available||noPriorities}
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
          <select value={matchScope} disabled={blocked||proposed} onchange={e=>{
            requestedScope=e.currentTarget.value as ReachChoice;
            resetPresets();winner=undefined;
          }}>
            {#if offerPop}<option value="gesture">Pop only</option>{/if}
            <option value="notes">Selected notes only</option>
            <option value="instrument">Whole instrument</option>
            {#if depth!=='quick'}<option value="combined">Notes + shared controls</option>{/if}
          </select>
        </label>
      {/if}
    </div>
    {#if mode!=='notes' && depth==='deep' && !listenOnly}
      <small>Test pitches and passages use shared settings. Choose a written note and Selected notes only to keep a match local.</small>
    {/if}
    {#if depth==='deep'&&!listenOnly}
      {#if canSearch}
        <label class="inline"><input type="checkbox" disabled={blocked||proposed} bind:checked={includePresets} onchange={()=>winner=undefined}/>Search SoundFont presets with Deep</label>
        {#if jointSearch}
          <div class="row">
            <label>Shared trial limit
              <select aria-label="Preset search budget" disabled={blocked||proposed} bind:value={presetBudget} onchange={()=>winner=undefined}>
                <option value={24}>24 · Short</option>
                <option value={120}>120 · Standard</option>
                <option value={300}>300 · Extended</option>
              </select>
            </label>
            {#if !source.instrument.isDrum}
              <label>Libraries
                <select aria-label="Deep preset scope" bind:value={presetScope} disabled={blocked||proposed} onchange={()=>{resetPresets();winner=undefined;}}>
                  <option value="family">Current instrument family</option>
                  <option value="all">All melodic presets</option>
                </select>
              </label>
            {/if}
          </div>
          {#if mode==='pitch'&&!source.instrument.isDrum}
            <label class="inline"><input type="checkbox" disabled={blocked||proposed} bind:checked={followPitch} onchange={resetPresets}/>Follow detected pitch in Deep</label>
          {/if}
          <small>Use one isolated strike per recording. Deep compares the current sound and up to two alternatives using the same locks. Screening and verification are extra. A positive Waveform priority protects signed correlation and its magnitude. Keep changes applies the sound and controls together.</small>
        {/if}
      {:else}
        <small>To compare presets in Deep, use Whole instrument, Current blend and Balanced or Closest match with a direct recording.</small>
      {/if}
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
        <label class="inline"><input type="checkbox" bind:checked={auditory} disabled={blocked||proposed||live} onchange={()=>winner=undefined}/>Compare auditory bands on isolated notes</label>
        <small>Listen for changes from first contact through sustain. This adds a short-window comparison when Spectral balance and Band evolution are active. Direct recordings only.</small>
        <label class="inline"><input type="checkbox" bind:checked={eventAware} disabled={blocked||proposed} onchange={()=>winner=undefined}/>Separate the quiet lead-in from the strike · experimental</label>
        {#if eventAware}
          <p>For isolated notes, check the attack across several thresholds and compare individual harmonics and the gap between ringing peaks. With enough unlocked controls, Deep also refines several candidates.</p>
          <label>Offline refinement
            <select bind:value={refinement} disabled={blocked||proposed||live} onchange={()=>winner=undefined}>
              <option value="original">RC43 · Original</option>
              <option value="diverse">RC44 · Preserve an attack</option>
              <option value="reserved">RC44 · Reserve ring trials</option>
              <option value="joint">RC44 · Joint returns</option>
            </select>
          </label>
          {#if live}
            <small>Offline refinement is unavailable in live recording mode.</small>
          {:else}
            <small>
              {refinement==='original'?'Use the earlier branch selection and order.':
               refinement==='diverse'?'If two starts share the same attack, try a distinct candidate that retained both attack measurements.':
               refinement==='reserved'?'Preserve a distinct attack and fit harmonic motion and upper resonances before contact.':
               'Reserve ring trials, then fit unlocked contact and release reflections with the pulse. All locks stay in effect.'}
            </small>
            {#if refinement==='reserved'||refinement==='joint'}
              <label class="inline"><input type="checkbox" disabled={blocked||proposed} bind:checked={reviewFinalists} onchange={()=>winner=undefined}/>Review protected finalists</label>
              <small>Allow a smaller gain after the search if both errors fall and every training take keeps its waveform and attack scores. Keep the previous choice for comparison.</small>
            {/if}
            {#if !jointSearch}
            <label class="inline"><input type="checkbox" disabled={blocked||proposed} bind:checked={pairedBudget} onchange={()=>winner=undefined}/>Limit single-note searches to 300 trials</label>
            <small>For a guided match, up to 150 trials explore the sound. The remaining trials are shared between the available branches.</small>
            {/if}
          {/if}
        {/if}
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
    {#if listenOnly}
      <small>Use Current blend or the full model to match the instrument.</small>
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
      <small>{matchScope==='gesture'?'Deep fits Shaping and Tone for Pops on this preset. Compare with the whole instrument before saving.':
        scope==='notes'?'Only audible selected notes in the window can change. Chords and very close attacks are measured together.':
        scope==='combined'?'Per-note adjustments stay on the selection. Shared settings affect the whole instrument, including unselected notes.':
        'This previews shared knobs for the whole instrument.'}
        {modified && !proposed?' Matching starts from B and replaces a manual preview only if it improves the result.':''}</small>
    {/if}
    {#if mode==='notes' && route==='current' && depth==='deep' && isFretted(family) && !proposed && !offerPop}
      <small>To compare a gesture correction, select notes with one technique and match the Whole instrument on the current preset. Review both options before keeping changes.</small>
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
    {#if interim}
      <button onclick={()=>earlyNode ? stopEarly() : hearEarly()} aria-pressed={!!earlyNode}>{earlyNode?'Stop preview':'Preview best so far'}</button>
      <button onclick={()=>{const choice=heard??interim;if(choice)reviewMatch(choice);}}>{heard?'Stop and review heard preview':'Stop and review best'}</button>
      {#if earlyError}<small role="alert">{earlyError}</small>{/if}
    {/if}
    {#if testing}<button onclick={cancel}>{progress?'Cancel':'Stop comparison'}</button>{/if}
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
  <small role="status">{progress || message || (active?'Playing '+({phrase0:'original phrase',phrase1:'adjusted phrase',selected0:'original selection',selected1:'adjusted selection'}[active]??active):playing?'Pause the song to compare.':!engine?'Enable audio to render and listen.':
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
      {#if gestureTrack}
        <div class="row reach" role="group" aria-label="Apply and compare">
          <button disabled={blocked} aria-pressed={gestureOnly} onclick={()=>changeReach(true)}>{gestureLabel} only</button>
          <button disabled={blocked} aria-pressed={!gestureOnly} onclick={()=>changeReach(false)}>Whole instrument</button>
        </div>
        <small>Compare both options with C · Selected notes and In song. Play C and the search scores describe the {matchScope==='gesture'?'Pop-only':'whole-instrument'} preview.</small>
        <small>{gestureLabel} only follows written and automatic gestures on this preset. It keeps only Shaping and Tone changes. Other controls and protected notes stay as written.</small>
      {:else if contextResult?.option?.reason}
        <small>{contextResult.option.reason}</small>
      {/if}
      {#if contextPlan}
        <SongReview plan={contextPlan} original={baseline} adjusted={checked} reference={measuredReference} preview={measuredPreview}
          alternative={gestureOnly?sharedCheck:gestureCheck} alternativeLabel={gestureOnly?'Whole instrument':gestureLabel+' only'}
          reach={gestureTrack?reach:undefined}
          disabled={blocked||!engine} {active} oncheck={()=>validateSong()} onplay={listenSong}/>
      {:else if performanceCheck}
        <small>{contextResult?.error??'To hear this match in song, select an audible note placed on this track or use a test pitch that occurs in the song.'}</small>
      {/if}
      {#if reviewRequired && proposed && canApply}
        <div data-phrase-review>
          <button onclick={auditionPhrase} disabled={blocked||!engine||(gestureOnly&&!gestureTrack)}>Compare phrase</button>
          <small>{reviewed?.complete?'Phrase reviewed.':'Listen to both takes before keeping a shared change.'}
            Five adjacent pitches play twice, original then adjusted, with one stereo gain per take.
            This check uses the instrument’s current blend and omits private note edits.</small>
          {#if reviewed}
            <small>Velocity {reviewed.summary.velocity} · Gain {fmt(reviewed.summary.gains[0])}× → {fmt(reviewed.summary.gains[1])}×</small>
            {#each reviewed.summary.reversals.filter(item=>item.large) as reversal}
              <small role="status">Level order reversed between {noteName(reversal.from)} and {noteName(reversal.to)}
                during {reversal.stage==='early'?'early ringing':reversal.stage} ({fmt(reversal.before)} → {fmt(reversal.after)} dB).</small>
            {/each}
            {#if riskyPhrase}
              <small role="alert">This shared change reverses neighbouring levels. The original dynamics are protected.</small>
              {#if mode==='notes'}
                <button disabled={blocked} onclick={tryLocal}>Use selected notes only</button>
              {:else}
                <small>Discard this preview and select written notes to tune them individually.</small>
              {/if}
            {/if}
            <details>
              <summary>Phrase levels · adjusted minus original</summary>
              {#each reviewed.summary.rows as row}
                <small>{noteName(row.key)} · Attack {fmt(row.attack[1]-row.attack[0])} dB · Early ring {fmt(row.early[1]-row.early[0])} dB · Sustain {fmt(row.sustain[1]-row.sustain[0])} dB</small>
              {/each}
              <small>Attack uses 0–40 ms, early ringing uses 40–80 ms and sustain uses 80–180 ms. Reversals with at least 3 dB of contrast change are flagged.</small>
            </details>
          {/if}
        </div>
      {/if}
      {#if reportData}
        <MatchReport result={matched} data={reportData} {objectives} {info} {displayThreshold} settings={{route,room,master,mode,from,length,projectTiming,performanceCheck:contextReport,sharedPhrase:reviewed?.summary,candidate:candidates[candidate].label,quality:original.articulation?.physical?.quality,
            sampleRate:before.clip.rate,instrument:source.instrument.name,takes:multi?takes.map(({noteId,from,seconds,validation})=>({noteId,from,seconds,validation})):[]}}
          disabled={blocked||!engine} onlisten={(i,j)=>listen(j,undefined,i)} checksPending={multi&&takes.filter(t=>t.validation).length>reportData.examples.filter(e=>e.validation).length}/>
      {/if}
      {#if matched.diagnostics?.stringTests?.length}
        <details class="string-levels">
          <summary>String comparison · first note before level matching</summary>
          {#each matched.diagnostics.stringTests as {name,windows:w}}
            <small><strong>{name}</strong> · {w.attack===undefined?'No measurable attack':'Attack '+fmt(w.attack)+' dBFS'}
              {#if w.upper!==undefined} · {fmt(w.upper)}% above 1 kHz in the first 100 ms{/if}
              {#if w.release!==undefined} · Release {fmt(w.release)} dBFS{/if}
              {#if w.releaseVsGate!==undefined} · {fmt(w.releaseVsGate)} dB relative to the held note{/if}</small>
          {/each}
          {#if measuredLift}
            <div class="lift">
              <div role="status">
                <small><strong>Recording</strong> · {measuredLift.db===undefined?'Release unavailable':'Release '+fmt(measuredLift.db)+' dB relative to the held note'}
                  · {liftMarker===undefined?'Assumed key lift':'Your key lift'} at {fmt(liftMs)} ms</small>
                {#if measuredLift.confidence==='uncertain'}
                  <small class="farther">Low confidence. The recording may end at a different time or decay differently. Check the key lift.</small>
                {:else if measuredLift.confidence==='unavailable'}
                  <small class="farther">Check the lift and trim. Both sides need 200 ms of clear sound.</small>
                {:else if liftMarker===undefined}
                  <small>Estimate only. A close attack match can still miss the key lift.</small>
                {/if}
                {#if measuredLift.db!==undefined}
                  {#if measuredLift.sensitive}
                    <small class="farther">Timing sensitive. Moving the lift by 5 ms changes this reading by more than 3 dB.</small>
                  {/if}
                  <small>5 ms earlier · {measuredLift.earlierDb===undefined?'unavailable':fmt(measuredLift.earlierDb)+' dB'}
                    · 5 ms later · {measuredLift.laterDb===undefined?'unavailable':fmt(measuredLift.laterDb)+' dB'}</small>
                {/if}
              </div>
              <details>
                <summary>Mark key lift{liftMarker!==undefined?' · custom':''}</summary>
                <small>Drag the line or enter milliseconds from the start of A’s trim. Only the recording readout and saved report change.</small>
                <div class="overview">
                  {@render wave(ref.wave,'Recording key lift',ink[0])}
                  {#if liftMs>=0 && liftMs<=clipMs}
                    <div class="lift-line" style:left={100*liftMs/clipMs+'%'}></div>
                  {/if}
                  <input type="range" min="0" max={clipMs} step=".1" value={liftMs} disabled={blocked}
                    aria-label="Move key lift" aria-valuetext={fmt(liftMs)+' ms'} oninput={e=>liftMarker=e.currentTarget.valueAsNumber}/>
                </div>
                <div class="row">
                  <label class="inline">Key lift · ms<input type="number" min="0" max={clipMs} step=".01"
                    value={fmt(liftMs)} disabled={blocked}
                    onchange={e=>{liftMarker=e.currentTarget.value===''?undefined:e.currentTarget.valueAsNumber;}}/></label>
                  <button disabled={blocked||liftMarker===undefined} onclick={()=>liftMarker=undefined}>Reset to estimate</button>
                </div>
              </details>
            </div>
          {/if}
          <small>Attack uses the first 40 ms. Release compares 200 ms after key-up with the previous 200 ms.
            Short, quiet or overlapping windows can leave gaps. These readings do not change the ranking.</small>
        </details>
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
          {#if gestureOnly}<small>Keeping {reach} saves a separate correction. To reuse or clear it, open Harmonic shaping → Reuse tone.</small>
          {:else if matched.patch.preset || matched.patch.stringChoice || matched.patch.instrument || matched.patch.prints?.shared}<small>Shared settings affect the whole instrument, including unselected notes.</small>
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
          <button class="primary" disabled={!canKeep} onclick={keepMatch}>{gestureOnly?'Keep '+reach:matchScope==='gesture'?'Keep whole instrument':'Keep changes'}</button>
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
      {#if !listenOnly && (modified||proposed) && before}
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

  {#if listenOnly}
    <small>Choose the full model or Current blend to preview adjustments.</small>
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
  .finder>summary{cursor:pointer;padding:9px 10px;background:#283330;color:#a7e4d3;font-weight:500}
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
  .reach button[aria-pressed=true]{background:#324641;border-color:#587d74;color:#b5eddf}
  .priority-grid span{display:flex;justify-content:space-between;align-items:baseline;gap:6px;overflow-wrap:anywhere}
  .priority-grid b,.closer{color:#a6e3d6;font-weight:500}
  .priority-grid small{color:#b4bfbe}
  .farther{color:#ebbd7a}
  [data-match-scores] th,[data-match-scores] td{padding:6px 2px}
  [data-match-scores] summary{color:#d1cbfc}
  @media (pointer:coarse){.priority-grid input[type=range]{min-height:36px}}
  .string-levels small{display:block}
  .lift{display:grid;min-width:0;gap:8px;grid-template-columns:minmax(0,1fr)}
  .lift-line{position:absolute;inset-block:0;width:2px;transform:translateX(-1px);background:#ffd287}
  .lift .row input{width:9em}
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
