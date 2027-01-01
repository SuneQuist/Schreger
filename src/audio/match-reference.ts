import { auditoryMeter } from './auditory-match';
import { familyOf } from '../core/modelling';
import { stringTimes, stringReadout, referenceLift } from './string-readout';
import { chooseStrings, matchableStrings, stringChoice, stringNames, stringWindows, type StringChoice } from './string-choice';
import { upperBalance, improvesUpper } from './upper-balance';
import { protectsApproach } from './contact-guard';
import { bodyFit, safeBody } from './body-fit';
import { auditionInfo } from './reference';
import { trebleDecayFit, improvesDecay } from './treble-decay';
import { withPreset } from './preset-selection';
import { contactPlan, shelfMove, contactLoss, balancePenalty, preferAligned } from './preset-attack';
import { presetPhasePlans } from './preset-phase';
import type { PresetSummary } from './deep-presets';
import { patchId, type Patch } from '../core/project';
import { attackReading, betterFinalist, keepAttack, sameAttack, sharePhase, stageLimits } from './refinement';
import { jointReturns } from './joint-return';
import { upperPlans } from './upper-fit';
import { branchCosts, earlyMoves, pathMoves } from './strike-branches';
import { returnPlans } from './return-fit';
import { evolutionPlan, type EvolutionPlan } from './evolution-fit';
import { modeProposals } from './mode-fit';
import { strikeDecision, mainStrike, developmentKeys, developmentMoves, followTowards, attackSimilarity } from './attack-fit';
import { masterDelayFrames } from './stage-trace';
import { bridgePlans } from './bridge-fit';
import { harmonicPlans } from './harmonic-fit';
import { contactSteps,contactVector,contactMoves,type Direction } from './strike-search';
import { type MotionReport } from './attack-motion';
import { fineEdges } from './rc37-phase';
import { detailMoves, hasDetailEvidence } from './detail-fit';
import { jointProposals, JOINT_LIMIT, type RingErrors } from './rc37-joint';
import { effectiveWeights, isInsert, regularization, searchFields, type MatchStrategy } from './match-policy';
import { spectrumEdges } from './match-spectrum';
import { motionField, motionHints, sharedMotion, type MotionHints } from './harmonic-motion';
import { readExcitation, type ExcitationKey, type Fingerprint } from '../core/fingerprint';
import { captureTargets, printPatch, type Prints } from './match-character';
import { describeObjectives, compareObjectives, defaultPriorities, motionKeys, objectiveKeys, type Priorities } from './match-objectives';
import { riseGap, riseKeys, risePlans } from './rise-fit';
import { textureFit, textureBalance, textureSafe } from './texture-fit';
import { contactPolish, contactRecovery, preservesContact } from './contact-fit';
import { sustainFit } from './sustain-fit';
import { trebleFit } from './treble-fit';
import { readContour } from '../core/contour';
import { clamp, type Note, type Project, type Track } from '../core/project';
import { TempoMap } from '../core/tempo';
import { noteName } from '../core/instruments';
import { analyse, colour, type Clip, type Colour } from './reference';
import { compareMatch, describeMatch, type MatchWindow } from './match-distance';

import { matchFields, adjustField, isLocked, type MatchDepth, type MatchScope, type MatchField } from './match-fields';
import { compareWave, matchBandwidth, onRenderGrid, type WaveComparison } from './match-wave';
export type { MatchScope } from './match-fields';
type Target = { print?: Fingerprint; note?: Note; start: number; window: number; base: Colour; initial: Colour };
type Segment = MatchWindow & { drum?:boolean; release?:number; notes: Note[] };
type Change = { label: string; panel:string; unit?:string; from: number; to: number };
export type MatchRow = { name: string; start?: number; changes: Change[] };
export type MatchPatch = {
  stringChoice?: {from:StringChoice;to:StringChoice;blend:number};
  preset?:{from:string;to:Patch};
  profile: string;
  instrument?: Colour;
  prints?: Prints;
  // Keys are original piano-roll IDs, never indexes into the trimmed excerpt.
  notes: Map<string, Colour>;
};
export type Example = {label:string;session:Project;reference:Clip;before:Clip;seconds:number;validation?:boolean};
type ReadingScore=ReturnType<ReturnType<typeof scorer>['measure']>;
type Entry={label:string;validation:boolean;before:Omit<ReadingScore,'phases'>;after:Omit<ReadingScore,'phases'>;
  phaseBefore?:ReadingScore['phases'];phaseAfter?:ReadingScore['phases']};
function entry(label:string,validation:boolean,a:ReadingScore,b:ReadingScore):Entry{
  const {phases:phaseBefore,...before}=a, {phases:phaseAfter,...after}=b;
  return {label,validation,before,after,phaseBefore,phaseAfter};
}
type Cost=ReturnType<typeof regularization>;
export type MatchDiagnostics={
  referenceReleaseDb?:number;
  recordingLift?:ReturnType<typeof referenceLift>;
  stringTests?:{name:string;raw:number;windows:ReturnType<typeof stringWindows>}[];
  presetSearch?:PresetSummary;
  finalReview?:{selected:string;originalRaw:number;originalPenalized:number};
  branches?:{label:string;seedTrial:number;start:number;end:number;initial:number;final:number;selectedTrial:number;
    seedFixed?:number;seedStrike?:number;fixed?:number;strike?:number;penalized?:number;
    protectedSeed?:boolean;allocation?:Record<string,number>;}[];
  onsetTrades:number;onsetFrontier:number;onsetReasons:Record<string,number>;tradeOff:boolean;
  onsetRejected:number;coordinated:number;renders:number;algorithm:string;strategy:MatchStrategy;live:boolean;naturalness:number;scope:MatchScope;
  before:number;after:number;initialCost:Cost;cost:Cost;examples:Entry[];priorities:Priorities;
  edges:readonly number[];seed:number;locked:readonly string[];profile:string;guard:boolean;
  attemptedLimits:Record<string,number>;settings:{start:number;id?:string;from:Colour;to:Colour}[];
};
export type MatchResult = {
  alternatives?:{label:string;result:MatchResult}[];
  diagnostics?:MatchDiagnostics;
  auditions?:{reference:Clip;before:Clip;after:Clip}[];
  patch: MatchPatch;
  rows: MatchRow[];
  initialComponents?: Priorities;
  components?: Priorities;
  initialError: number;
  waveBefore: WaveComparison;
  waveAfter: WaveComparison;
  initialTone: number;
  tone: number;
  error: number;
  trials: number;
  groups: number;
  clip: Clip;
};

// The audition is already trimmed and tempo-rebased by auditionProject.
// Attacks in a chord (or closer than a useful analysis window) share a decision.
// Bound spectral analysis on dense passages without dropping later notes.
export function matchSegments(session: Project, seconds: number): Segment[] {
  const tempo = new TempoMap(session);
  const notes = session.tracks[0].notes.filter(n => n.velocity > 0).sort((a,b) => a.start-b.start);
  const groups: Segment[] = [];
  for (const note of notes) {
    const start = tempo.secondsAt(note.start);
    if (start >= seconds) break;
    const prev = groups.at(-1);
    if (prev && (start-prev.start < .03 || seconds-start < .03)) {
      prev.notes.push(note);
    } else {
      if (prev) prev.end = start;
      groups.push({start, end:seconds, notes:[note]});
    }
  }
  if (!groups.length) throw Error('There are no audible notes inside this window.');
  const windows:Segment[]=groups.length<=24 ? groups : Array.from({length:24}, (_,i) => {
    const span = groups.slice(Math.floor(i*groups.length/24), Math.floor((i+1)*groups.length/24));
    return {start:span[0].start, end:span.at(-1)!.end, notes:span.flatMap(s=>s.notes)};
  });
  for (const w of windows) {
    if(session.tracks[0].instrument.isDrum)w.drum=true;
    const end=w.notes.reduce((tick,n)=>Math.max(tick,n.start+n.duration),0);
    const release=tempo.secondsAt(end);
    if(release>w.start&&release<w.end)w.release=release;
  }
  return windows;
}

function targets(session: Project, fields: MatchField[], scope: MatchScope, segments: Segment[], audible: boolean[]): Target[] {
  const profile = colour(session.tracks[0]);
  const tempo = new TempoMap(session);
  const local = fields.filter(f=>scope!=='instrument' && f.note);
  const shared = fields.filter(f=>scope==='instrument' || !f.note);
  const result:Target[] = [];
  if (shared.length) {
    const base=Object.fromEntries(shared.map(f=>[f.id,f.value]));
    result.push({start:0,window:0,base,initial:base});
  }
  if (!local.length) return result;
  for (const [window,segment] of segments.entries()) {
    if (!audible[window]) continue;
    for (const note of segment.notes) {
      if (note.protected) continue;
      const dormant=note.noteColour && note.noteColour.profile!==profile.id;
      const base:Colour={}, initial:Colour={};
      for (const f of local) {
        if (dormant && !/^(contour|excitation|fingerprint)\./.test(f.id)) continue;
        base[f.id]=f.noteBase?.(note) ?? f.value;
        const delta=f.id.startsWith('excitation.') ? note.excitation?.[f.id.slice(11) as ExcitationKey] :
          f.id.startsWith('contour.') ? note.contour?.[f.id.slice(8)] : note.noteColour?.offsets[f.id];
        initial[f.id]=clamp(base[f.id]+(delta??0),f.min,f.max);
      }
      if (Object.keys(base).length) result.push({note,start:tempo.secondsAt(note.start),window,base,initial});
    }
  }
  if (!result.some(t=>t.note)) throw Error('No matching attacks. Check the trim, protected notes and existing adjustments for other models.');
  return result;
}

// Each field lives in exactly one place, either a shared value or offsets on
// the selected notes. Omit unchanged shared keys so locks survive commit.
function patchFor(profile:string, items:Target[], values:Colour[]):MatchPatch {
  const patch:MatchPatch={profile,notes:new Map()};
  items.forEach(({note,initial,base},i)=>{
    const fp=printPatch(items[i],values[i]);
    if (fp) {
      const prints=patch.prints??={};
      if (note) (prints.local??=new Map()).set(note.id,fp);
      else prints.shared=fp;
    }
    const offsets = {...note?.noteColour?.offsets};
    for (const [k,v] of Object.entries(note?.excitation??{})) offsets['excitation.'+k]=v;
    for (const [k,v] of Object.entries(note?.contour??{})) offsets['contour.'+k]=v;
    let changed = false;
    for (const [id,value] of Object.entries(values[i])) {
      if (value === initial[id] || id.startsWith('fingerprint.')) continue;
      if (!note) {
        (patch.instrument ??= {})[id]=value;
        continue;
      }
      changed=true;
      if (value === base[id]) delete offsets[id];
      else offsets[id]=Number((value-base[id]).toFixed(6));
    }
    if (changed && note) patch.notes.set(note.id,offsets);
  });
  return patch;
}

export function applyMatch(track:Track, patch:MatchPatch):Track {
  if(patch.preset){
    if(patchId(track.instrument)!==patch.preset.from)throw Error('The original preset has changed. Match it again.');
    track=withPreset(track,patch.preset.to);
  }
  if (colour(track).id !== patch.profile) throw Error('The instrument has changed. Match it again.');
  if(patch.stringChoice){
    const c=patch.stringChoice;
    if(!matchableStrings(track)||stringChoice(track)!==c.from||track.articulation?.blend!==c.blend)
      throw Error('The playing technique or blend changed. Match these strings again.');
    return chooseStrings(track,c.to);
  }
  if (patch.instrument) {
    for (const field of matchFields(track,'deep','instrument')) {
      const value=patch.instrument[field.id];
      if (Number.isFinite(value)) track=field.set(track,clamp(value,field.min,field.max));
    }
  }
  if (patch.prints?.shared) track={...track,fingerprint:patch.prints.shared};
  if (!patch.notes.size && !patch.prints?.local?.size) return track;
  return {...track,notes:track.notes.map(n=>{
    const edits=patch.notes.get(n.id);
    if(n.protected) return n;
    const fp=patch.prints?.local?.get(n.id);
    if (!edits) return fp?{...n,fingerprint:fp}:n;
    const offsets:Colour={}, contour:Colour={}, excitation:Colour={};
    for (const [id,v] of Object.entries(edits)) {
      if (id.startsWith('contour.')) contour[id.slice(8)]=v;
      else if (id.startsWith('excitation.')) excitation[id.slice(11)]=v;
      else offsets[id]=v;
    }
    const next={...n};
    if(fp) next.fingerprint=fp;
    if(Object.keys(excitation).length) next.excitation=readExcitation(excitation,true);
    else delete next.excitation;
    if (Object.keys(contour).length) next.contour=readContour(contour,true);
    else delete next.contour;
    // A note copied from a different family retains its dormant model edits.
    if (!n.noteColour || n.noteColour.profile===patch.profile) {
      if (Object.keys(offsets).length) next.noteColour={profile:patch.profile,offsets};
      else delete next.noteColour;
    }
    return next;
  })};
}

function report(fields:MatchField[], items:Target[], values:Colour[]):MatchRow[] {
  return items.flatMap(({note,initial,start},i)=>{
    const changes=fields.filter(f=>initial[f.id] !== values[i][f.id])
      .map(f=>({label:f.label,panel:f.panel,unit:f.unit,from:initial[f.id],to:values[i][f.id]}));
    return changes.length ? [{name:note ? noteName(note.key) : 'Whole instrument', start:note ? start : undefined,changes}] : [];
  });
}

export interface MatchOptions {
  // Internal branch of the optional instrument-wide preset comparison.
  // Freeze each original training window across every SoundFont audition.
  presetPass?:{anchors:Clip[];claim?:()=>boolean;stop?:()=>boolean;observe:(candidate:MatchResult)=>boolean|void};
  session: Project;
  // Retain automation guards from outside the audition window.
  original?: Track;
  seconds: number;
  scope: MatchScope;
  priorities?: Partial<Priorities>;
  depth?: MatchDepth;
  examples?: Example[];
  strategy?: MatchStrategy;
  naturalness?:number;
  live?:boolean;
  guard?:boolean;
  modelOnly?: boolean;
  locked?: readonly string[];
  reference: Clip;
  before: Clip;
  signal: AbortSignal;
  eventAware?:boolean;
  auditory?:boolean;
  // Opt in independently of the event meter. No mode opens a field.
  reviewFinalists?:boolean;
  refinement?:'original'|'diverse'|'reserved'|'joint';
  // Optional cap for reproducible paired searches. Baseline, verification
  // and held-out examples are separate from optimization trials.
  maxTrials?:number;
  onAccepted?:(trial:number,branch:string)=>void;
  onTrial?:(record:{trial:number;name:string;decision:string;raw:number;previous:number;
    stage?:string;reliable?:boolean;penalty:number;penalized:number;whole?:number;parent:number;branch:string;components?:Priorities;
    gates?:number[];onsets?:(number|null)[];centroid?:number;above?:number;fixed?:number|null;main:number|null;fields:[string,number][]})=>void;
  onImprovement?: (result: MatchResult) => void;
  render: (trial: Project, index: number, limit: number, label: string, seconds?:number) => Promise<Clip>;
}

function portion(clip:Clip,{start,end}:MatchWindow):Clip {
  const i=Math.round(start*clip.rate), j=Math.round(end*clip.rate);
  return {rate:clip.rate,bandLimit:clip.bandLimit,left:clip.left.subarray(i,j),right:clip.right.subarray(i,j)};
}

// Each recording has its own pitch reliability, alignment and spectral
// windows. Validation recordings never enter the search or residual fitting.
function scorer(example:Example,deep:boolean,priorities:Priorities,live:boolean,independent=false,eventAware=false,anchor=example.before,auditory=false) {
  const {reference:originalReference,before,seconds,session}=example;
  // Establish one grid *before* extracting events and freezing the active
  // objectives. This also covers direct callers and each extra/held take.
  const reference=onRenderGrid(originalReference,before.rate);
  if(reference!==originalReference)example={...example,reference};
  const baselineClip=matchBandwidth(anchor,reference);
  const segments=matchSegments(session,seconds);
  const target=describeMatch(reference,segments), initial=describeMatch(baselineClip,segments);
  const audible=target.features.map((f,i)=>f.rms > target.loudest*.001 && initial.features[i].rms > initial.loudest*.001);
  if (!audible.some(Boolean)) throw Error('Align the reference with the first audible note before matching.');
  const ref=deep?describeObjectives(reference,segments,eventAware):undefined;
  const confidence=ref ? analyse(reference).confidence : 0;
  const weights=effectiveWeights(priorities,live,confidence);
  // A fixed bank of short windows complements the long spectral meter.
  // Never bring a disabled priority back via the supplementary measurement.
  const part=segments[0];
  const auditoryWeight=Math.min(weights.balance,weights.temporal)*.0024;
  const early=deep&&auditory&&!live&&auditoryWeight>0&&segments.length===1&&part.notes.length===1
    ?auditoryMeter(reference,familyOf(session.tracks[0]),part.start,part.release??part.end):undefined;
  // Freeze evidence and processing latency at the baseline. Validation
  // takes have independent masks and never contribute to the proposals.
  let required:MotionReport['errors']|undefined;
  let requiredRing:MotionReport['ringing'];
  let fixedWindow:MotionReport['windows']['audible']=null;
  const delay=masterDelayFrames(before.rate,session.mixEffects?.processing);
  function measure(input:Clip) {
    const clip=input===anchor?baselineClip:matchBandwidth(input,reference);
    const features=input===anchor?initial:describeMatch(clip,segments);
    const tone=compareMatch(target,features);
    const wave=deep ? compareWave(reference,clip) : undefined;
    const perWave=wave && independent ? segments.map(s=>compareWave(portion(reference,s),portion(clip,s))) : undefined;
    const description=deep ? describeObjectives(clip,segments,eventAware) : undefined;
    const compare=()=>ref && description && compareObjectives(ref,description,weights,wave,perWave,delay,required,requiredRing,fixedWindow);
    let measured=compare();
    if(input===anchor && measured && !required){
      required=measured.motion?.errors;
      requiredRing=measured.motion?.ringing;
      let changed=false;
      for(const k of motionKeys)if(weights[k] && required?.[k]==null) {
        weights[k]=0;
        changed=true;
      }
      if(changed)measured=compare();
    }
    if(input===anchor&&measured?.motion)fixedWindow=measured.motion.windows.audible;
    const scored=!deep || objectiveKeys.some(k=>weights[k]>0);
    const classic=measured?.error??tone.error;
    const auditoryError=early?.(clip);
    const error=auditoryError===undefined?classic:(1-auditoryWeight)*classic+auditoryWeight*auditoryError;
    return {scored,error,classic,auditoryError,auditoryWeight:early?auditoryWeight:0,
      perWindow:early?[error]:measured?.perWindow??tone.perWindow,
      motion:measured?.motion,latencyMs:measured?.latencyMs,correctedMs:measured?.correctedMs,
      components:measured?.components,phases:measured?.phases, wave,tone:tone.error, confidence,weights,
      silent:features.loudest<=1e-6, spectrum:description?.spectrum.features, target:ref?.spectrum.features,
      resolved:ref?.features.map(f=>f.pitches.length>0)};
  }
  const origin=measure(anchor);
  return {example,originalReference,segments,audible,measure,origin,baseline:before===anchor?origin:measure(before)};
}

export { scorer as presetMeter, entry as presetEntry };
function average(values:number[]){return values.reduce((n,v)=>n+v,0)/(values.length||1);}
function residual(scores:ReadingScore[],index?:number):RingErrors {
  const windows=scores.filter(s=>s.scored).flatMap(s=>s.phases?.perWindow??[]).filter((_,i)=>index===undefined||index===i);
  function error(name:string) {
    const readings=windows.flatMap(w=>{
      const row=w.rows.find(r=>r.name===name);
      return row?.complete && row.highReliable && row.high.delta!=null ? [row.high.delta] : [];
    });
    return readings.length?average(readings):null;
  }
  return {attack:error('attack'),early:error('early'),sustain:error('sustain')};
}


function coarse(f:MatchField) {
  if(f.id==="contour.h2Body"||f.id==="contour.h2Late")return .095;
  if(f.id==='contour.h2Time')return .075;
  if(f.id==='contour.impactTrim'||f.id==='contour.impactAir')return .075;
  if(f.id==='contour.attackPresence')return .15;
  if(f.id==='contour.modeRatio'||f.id==='contour.lateRatio')return 1/(f.max-f.min);
  if(f.id==='contour.lowPulseTime')return .08;
  if(f.id==='contour.ringRatio')return .002;
  if(f.id==='contour.ringSpread')return .32;
  if(f.id==='contour.peakRatio'||f.id==='contour.ridgeRatio')return .002;
  if (f.stage==='mix') return f.panel==='EQ' ? .09 : .12;
  if (f.stage==='shaping' || f.stage==='effects') return .16;
  return f.id==='model.blend' ? .28 : .23;
}

// Each trial renders the full phrase. Test both directions across attacks,
// then verify the combined choice so tails and insert dynamics are included.
export async function matchReference(options: MatchOptions): Promise<MatchResult> {
  const {session,seconds,scope,depth='quick',reference:sourceReference,before,signal,render,locked=[],modelOnly=false} = options;
  signal.throwIfAborted();
  const reference=onRenderGrid(sourceReference,before.rate);
  const track=session.tracks[0], source=options.original??track, profile=colour(track);
  const deep=depth==='deep';
  const eventAware=deep&&!!options.eventAware;
  const {strategy='balanced',live=false,guard=false,examples=[]}=options;
  const naturalness=deep?clamp(options.naturalness??0,0,100):0;
  if(examples.length && (!deep || scope!=='instrument')) throw Error('Choose Deep and Whole instrument for additional references.');
  if(examples.some(e=>e.session.tracks[0].id!==track.id||colour(e.session.tracks[0]).id!==profile.id))
    throw Error('Use notes from the same instrument for all references.');
  const allowed=searchFields(source,depth,scope,modelOnly,strategy,live);
  if (!allowed.length) throw Error('No controls available. Any automated settings are left unchanged.');
  const fields=allowed.filter(f=>!isLocked(f,locked));
  if (!fields.length) throw Error('Unlock a knob or panel before matching.');
  const priorities=effectiveWeights(options.priorities??defaultPriorities,false,1);
  if(deep && !objectiveKeys.some(k=>priorities[k]>0)) throw Error('Raise at least one matching priority.');
  const main=scorer({label:'Main reference',reference,before,session,seconds},deep,priorities,live,scope!=='instrument'&&track.notes.length>1,eventAware,options.presetPass?.anchors[0],options.auditory);
  const {segments,audible}=main;
  const training=[main,...examples.filter(e=>!e.validation).map((e,i)=>scorer(e,true,priorities,live,false,eventAware,options.presetPass?.anchors[i+1],options.auditory))];
  const detailOnly=deep&&objectiveKeys.every(k=>!priorities[k]||k==='contact'||k==='body'||k==='peaks'||motionKeys.some(m=>m===k));
  if(detailOnly&&!training.some(t=>t.baseline.phases?.perWindow.some((w,i)=>
    t.audible[i]&&(hasDetailEvidence(w,t.baseline.weights)||motionKeys.some(k=>t.baseline.weights[k]>0))))) {
    if(motionKeys.some(k=>priorities[k]))
      throw Error('The selected priorities have no measurable intervals. Use isolated attacks, with at least 40 ms for energy timing and several cycles of a pitched note for phase evolution.');
    if(priorities.body&&!priorities.contact&&!priorities.peaks)
      throw Error('H2 evolution needs an isolated pitched note with four cycles of the fundamental in the 80–140 or 160–210 ms interval. Choose a longer note or another priority.');
    if(priorities.peaks&&!priorities.contact&&!priorities.body)
      throw Error('Upper peaks requires a complete 40–80 or 80–180 ms interval with energy in the 2–5 kHz band. Choose a longer note or another priority.');
    throw Error('The selected priorities have no measurable intervals in the training takes. Try a longer isolated note or add another priority.');
  }
  const validation=examples.filter(t=>t.validation).map(t=>scorer(t,true,priorities,live,false,eventAware,undefined,options.auditory));

  const items=targets(session,fields,scope,segments,audible);
  const independent=scope!=='instrument' && segments.length>1;
  const improves=(a:number,b:number)=>a < b - (depth==='quick'? Math.max(.0005,b*.005) : Math.max(.00008,b*.0008));
  const attempts:Record<string,number>={};
  // A no-op on one rendered voice says little about a different voice.
  // Reuse only the *same* starting point with the *same* one-axis proposal.
  const probed=new WeakMap<object,Map<string,Set<number>>>();
  function aggregate(values:Colour[],trial:Track,clips:Clip[],scores:ReadingScore[]) {
    // Keep unavailable takes in the audition and report at their original
    // indices. They cannot dilute a measured training error or penalty.
    const active=scores.filter(n=>n.scored);
    const raw=average(active.map(n=>n.error));
    const components=scores[0].components && {...scores[0].components};
    if(components)for(const k of objectiveKeys)components[k]=average(active.map(n=>n.components![k]));
    const cost=regularization(trial,fields,items.map(t=>t.initial),values,naturalness,strategy);
    return {values,clips,clip:clips[0],scores,raw,cost,error:raw+cost.total,components,
      wave:scores[0].wave,perWindow:scores[0].perWindow,tone:scores[0].tone};
  }
  const baseline=aggregate(items.map(t=>t.initial),track,training.map(t=>t.example.before),training.map(t=>t.baseline));
  const waveBefore=baseline.wave??compareWave(reference,before);
  let best=baseline;
  let trials=0,coordinated=0,renders=0,onsetRejected=0,onsetTrades=0;
  const onsetReasons:Record<string,number>={};
  const first=matchFields(source,'quick',scope,modelOnly).filter(f=>fields.some(g=>g.id===f.id));
  const excitation=fields.filter(f=>f.panel==='Excitation');
  const resonance=fields.filter(f=>f.panel==='Fingerprint');
  const motion=fields.filter(f=>motionField.test(f.id));
  const remaining=fields.filter(f=>!motionField.test(f.id)&&!excitation.includes(f)&&!resonance.includes(f)&&!first.some(q=>q.id===f.id));
  const inserts=deep ? remaining.filter(isInsert) : [];
  // Ratios, centres and phase paths have no independent effect on a
  // flat or unresolved voice. Fit those dimensions as measured groups.
  const grouped=/^contour\.(lateRing|trebleQuick|touchReturn|freeReturn|arc|turn|gap|bridge|strike(Lift|Time|Width)|recovery|tip|wood|wire|pick|(?:air|mid)(Second|Return))/;
  const guided=deep&&!live&&segments.length===1&&!!baseline.scores[0].motion?.fixed&&
    fields.filter(f=>grouped.test(f.id)).length>=20&&priorities.energyTiming>0&&priorities.contactWave>0;
  const others=remaining.filter(f=>!riseKeys.some(k=>f.id==='contour.'+k)&&!inserts.includes(f)&&(!grouped.test(f.id)||fields.length===1));
  const detail=others.filter(f=>/^contour\.(h2Body|h2Late|h2Time|impactTrim|impactAir|attackPresence|ridgeGain|ridgeRatio|peakGain|peakRatio|ringFocus|ringRatio|ringSpread)$/.test(f.id));
  const modes=others.filter(f=>/^contour\.(modeRatio|lateRatio|lateTune|ringMotion|(main|partner)(Tune|Level|Decay|Late))$/.test(f.id));
  const development=others.filter(f=>developmentKeys.some(k=>f.id==='contour.'+k));
  const following=resonance.filter(f=>f.id.startsWith('fingerprint.follow'));
  const trims=deep ? others.filter(f=>/^contour\.(sampleAttack|sampleSustain|modelAttack|modelSustain|ring|air)$/.test(f.id)) : [];
  const steps=profile.fields.length===1 ? [.38,.16,.06,.02] : [.32,.12,.04];
  const refine=depth==='quick'?0:guided?6:Math.min(fields.length,deep?(strategy==="closest"?16:10):6);
  const extra=excitation.length+resonance.length;
  const multi=eventAware&&guided&&!!baseline.scores[0].motion?.a.strike&&segments[0].notes.length===1;
  const refinement=multi ? options.refinement??'original' : 'original';
  const reserved=refinement==='reserved'||refinement==='joint';
  const budget=Number.isFinite(options.maxTrials)?Math.max(1,Math.floor(options.maxTrials!)):Infinity;
  // Leave room for three independent final refinements in capped studies.
  // Never truncate the ordinary interactive exploration.
  const single=deep&&!live&&!modelOnly&&scope==='instrument'&&['balanced','closest'].includes(strategy)&&
    training.every(t=>t.segments.length===1&&!t.segments[0].drum&&t.segments[0].notes.length===1);
  const canRise=single&&priorities.contactWave>0&&priorities.timing>0&&!track.contour?.sampleRise&&!track.contour?.sampleGrip&&
    fields.some(f=>f.id==='contour.sampleRise')&&training.some(t=>{
      const g=riseGap(t.baseline.motion);
      return g&&g.duration-g.current>=.8;
    });
  const canTrim=single&&priorities.brightness>0&&fields.some(f=>f.id==='contour.ring'||f.id==='contour.air');
  const canRecover=canRise&&budget>=8&&fields.some(f=>f.id==='contour.sampleGrip');
  const lateFields=fields.filter(f=>
    (priorities.phaseEvolution&&/^contour\.turn(Body|End)[1-6]$/.test(f.id))||
    (priorities.harmonics&&/^contour\.arc(Body|End)[1-6]$/.test(f.id)));
  const hybrid=()=>{
    try{
      const {blend}=auditionInfo(training[0].example.session);
      return blend>0&&blend<100;
    }catch{return false;}
  };
  // A joint branch can lend its eighth render to an earlier finalist.
  // Keep the remaining three exploration and four finishing slots useful
  // for a hybrid voice, including its partial fit and residual trim.
  const shortHybrid=single&&budget===7&&!!options.presetPass?.claim&&training.length===1&&hybrid();
  const canSustain=single&&priorities.waveform>0&&(budget>=8||shortHybrid)&&lateFields.length>0;
  // Retain three early joint probes in short branches, and keep every
  // new native audition inside the existing cap.
  const reserve=Math.min(budget>=20?6:budget>=8?5:shortHybrid&&canSustain?4:budget>=6?3:budget>=4?1:0,
    (canRise?3:0)+(canTrim?2:0)+(canSustain?1:0));
  const canPolish=single&&budget>=8&&priorities.waveform>0&&priorities.contactWave>0&&priorities.timing>0&&
    fields.some(f=>(canRecover&&f.id==='contour.sampleSettle')||
      (priorities.noise>0&&(f.id==='contour.bridgeMotion'||(canRecover&&f.id==='contour.sampleLeak'))));
  // Short isolated searches can lose a measured bridge or attack probe
  // if we shorten exploration. Only use their unspent renders.
  const canDecay=single&&budget>=6&&priorities.brightness>0&&priorities.temporal>0&&
    fields.some(f=>f.id==='contour.trebleQuick')&&
    !source.notes.some(n=>Object.keys(n.contour??{}).some(k=>/^(trebleQuick|presence|brilliance|sheen|airBand)/.test(k)));
  const canBody=canSustain&&budget>=8&&training.length===1&&priorities.harmonics>0&&priorities.phaseEvolution>0&&
    priorities.peaks>0&&priorities.contactWave>0&&priorities.timing>0&&priorities.brightness>0&&
    !source.notes.some(n=>Object.keys(n.contour??{}).some(k=>/^(peak|ridge|turn|arc|sampleAttack)/.test(k)))&&hybrid();
  const upperStage='Upper resonance evolution';
  const canUpper=canBody&&priorities.temporal>0&&
    !source.notes.some(n=>Object.keys(n.contour??{}).some(k=>/^(ringFocus|ringRatio|lateRing|gap)/.test(k)));
  const bodyStage='Body and resonance';
  const lastSlot=budget>=20&&!options.presetPass?.claim?Number(canPolish)+Number(canDecay)+Number(canBody)+Number(canUpper):0;
  const decayStage='Treble evolution';
  const exploreBudget=budget-reserve-lastSlot;
  const textureStage='Contact and string texture';
  let ceiling=multi&&budget>=90?exploreBudget-Math.min(150,Math.floor(budget*.5)):exploreBudget;
  const estimate=(steps.length*first.length+remaining.length+trims.length+4*refine+(deep?5:0)+motion.length+2*Math.min(6,motion.length)+
    (extra ? extra+15+Math.min(8,extra)*2 : 0))*(independent?3:2)+(deep?2*JOINT_LIMIT:0)+(detail.length?12:0)+(development.length?9:0)+(modes.length?14:0)+(deep?140:0)+following.length*3;
  const limit=Math.min(budget,estimate+(multi?180:0));
  const same=(a:Colour[], b:Colour[], id:string)=>a.every((v,i)=>v[id]===b[i][id]);
  const result=(choice=best):MatchResult=>({
    patch:patchFor(profile.id,items,choice.values), rows:report(fields,items,choice.values),
    initialComponents:baseline.components,components:choice.components,
    initialError:baseline.error, error:choice.error, trials, groups:segments.length,
    initialTone:baseline.tone,tone:choice.tone,waveBefore,waveAfter:choice.wave??(choice.clip===before?waveBefore:compareWave(reference,choice.clip)),
    auditions:deep?training.map((t,i)=>({reference:i?t.originalReference:sourceReference,before:t.example.before,after:choice.clips[i]})):undefined,
    diagnostics:deep?{onsetRejected,onsetTrades,onsetFrontier:0,onsetReasons:{...onsetReasons},tradeOff:false,coordinated,renders,algorithm:'Schreger Deep · '+(eventAware?'sustained strike · '+refinement:'classic')+(training.some(t=>t.baseline.auditoryWeight)?' · auditory bands':''),strategy,live,scope,naturalness,guard,priorities,
      before:baseline.raw,after:choice.raw,initialCost:baseline.cost,cost:choice.cost,profile:profile.id,
      edges:spectrumEdges,seed:session.seed,locked:[...locked],attemptedLimits:{...attempts},
      settings:items.map((item,i)=>({start:item.start,id:item.note?.id,from:{...item.initial},to:{...choice.values[i]}})),
      examples:training.map((t,i)=>entry(t.example.label,false,t.baseline,choice.scores[i]))}:undefined,
    clip:choice.clip
  });
  type Candidate=typeof best;
  let leader:Candidate|undefined;
  let finishing=false;
  const protectedContacts:Candidate[]=[];
  const trialId=new WeakMap<Candidate,number>();
  const branches:NonNullable<MatchDiagnostics['branches']>=[];
  let branch='Explore';
  const readAttack=(c:Candidate)=>attackReading(c.scores[0].motion);
  const baselineAttack=readAttack(baseline);
  let protectedSeed:Candidate|undefined;
  let allocation:Record<string,number>|undefined;
  let stageName='';
  const pool=new Map<string,{metric:number;candidate:Candidate}[]>();
  function remember(candidate:Candidate){
    if(!multi||branch!=='Explore'||!candidate.components||candidate.error>=baseline.error||candidate.raw>=baseline.raw)return;
    // Retain this candidate independently of the five-entry weighted pool.
    // Only candidates passing the complete onset and balance guards get here.
    if(refinement!=='original'&&keepAttack(baselineAttack,readAttack(candidate))&&
      (!protectedSeed||candidate.raw<protectedSeed.raw))protectedSeed=candidate;
    for(const [label,metric] of Object.entries(branchCosts(candidate.error,candidate.components,main.baseline.weights))){
      const list=pool.get(label)??[];
      // Keep a few distinct candidates, one for each local minimum. A very
      // similar neighbouring move should not crowd out a different solution.
      const near=list.findIndex(x=>Math.abs(x.metric-metric)<.00015);
      if(near>=0&&list[near].metric<=metric)continue;
      if(near>=0)list.splice(near,1);
      list.push({metric,candidate});
      list.sort((a,b)=>a.metric-b.metric);
      pool.set(label,list.slice(0,5));
    }
  }
  function accepted(){
    options.onAccepted?.(trialId.get(best)??0,branch);
    if(branch==='Explore')options.onImprovement?.(result());
  }
  const physical=new Set(deep?searchFields(source,depth,scope,modelOnly,'physical',live).map(f=>f.id):[]);
  const shortlist=new Map<string,{metric:number;match:MatchResult}>();
  // Freeze each shortlisted patch before a subsequent fingerprint fit can
  // change its search coordinates. Retain at most one leader per category.
  function retain(c:Candidate,trial:Track){
    if(!deep || fields.length<2 || !improves(c.raw,baseline.raw) || !improves(c.error,baseline.error))return;
    const p=c.components!, b=baseline.components!;
    let snapshot:MatchResult|undefined;
    function enter(label:string,metric:number){
      if(metric<(shortlist.get(label)?.metric??Infinity))
        shortlist.set(label,{metric,match:snapshot??=result(c)});
    }
    const changed=fields.filter(f=>items.some((t,i)=>t.initial[f.id]!==c.values[i][f.id]));
    if(changed.length && changed.every(f=>physical.has(f.id)))enter('Physical only',c.error);
    if(priorities.energyTiming || priorities.contactWave || priorities.lowPhase){
      const texture=(v:Priorities)=>.45*v.contactWave+.35*v.energyTiming+.2*v.lowPhase;
      if(texture(p)<texture(b)-.001)
        enter('Attack development',.25*c.error+.75*texture(p));
      if(priorities.lowPhase && p.lowPhase<b.lowPhase-.001)
        enter('Low-frequency phase',.25*c.error+.75*p.lowPhase);
    }
    if(priorities.ringTexture&&p.ringTexture<b.ringTexture-.001)
      enter('Ring texture',.4*c.error+.6*p.ringTexture);
    if(p.waveform<b.waveform && priorities.waveform)enter('Waveform',.25*c.error+.75*p.waveform);
    if(p.attack+p.ring<b.attack+b.ring)enter('Attack and ring',.45*c.error+.25*p.attack+.3*p.ring);
    if(p.harmonics+p.decay<b.harmonics+b.decay)enter('Harmonics',.4*c.error+.35*p.harmonics+.25*p.decay);
    const risk=regularization(trial,fields,items.map(t=>t.initial),c.values,100,'balanced');
    enter('Naturalness',c.raw+4*risk.total);
    enter('Preserve character',c.raw+.35*p.balance+.15*p.fundamental+.0006*changed.length);
  }
  // Keep a small, distinct Pareto set separate from the protected search.
  // Lower costs are better on all four axes. Save patches at evaluation
  // time, before any subsequent fingerprint fit changes their coordinates.
  const trades:{axes:number[];match:MatchResult}[]=[];
  const dominates=(a:number[],b:number[])=>a.every((x,i)=>x<=b[i]);
  function axes(match:MatchResult){
    const rows=match.diagnostics!.examples.filter(e=>!e.validation&&e.before.weights.contactWave>0);
    const read=(fn:(r:MotionReport)=>number|null|undefined)=>average(rows.map(row=>{
      const r=row.after.motion;
      return r?fn(r)??1:1;
    }));
    return [match.error,read(r=>-(mainStrike(r)??-1)),
      read(r=>-(r.fixed?.full??-r.polarity)*r.polarity),read(r=>r.attackProfile?.slices)];
  }
  function retainTrade(c:Candidate){
    if(!improves(c.raw,baseline.raw)||!improves(c.error,baseline.error))return;
    const match=result(c),values=axes(match);
    if(trades.some(t=>dominates(t.axes,values)))return;
    for(let i=trades.length-1;i>=0;i--)if(dominates(values,trades[i].axes))trades.splice(i,1);
    match.diagnostics!.tradeOff=true;
    trades.push({axes:values,match});
    // Limit memory even on a long instrument search with many takes.
    if(trades.length>4){
      const leaders=values.map((_,k)=>trades.reduce((a,b)=>a.axes[k]<=b.axes[k]?a:b));
      const drop=trades.filter(t=>!leaders.includes(t)).reduce((a,b)=>a.match.error>b.match.error?a:b);
      trades.splice(trades.indexOf(drop),1);
    }
  }
  // The trace is for the main training example, before any guard can
  // reject it. Secondary examples still contribute to the final ranking.
  function trialTotals(trial:Track,values:Colour[],raw:number){
    const penalty=regularization(trial,fields,items.map(t=>t.initial),values,naturalness,strategy).total;
    return {penalty,penalized:raw+penalty};
  }
  async function evaluateTrial(values:Colour[],name:string,origin:Candidate,changed:MatchField[],observe?:(clip:Clip,s:ReadingScore)=>void,choice?:StringChoice){
    signal.throwIfAborted();
    if(!finishing&&options.presetPass?.stop?.())return;
    if(trials>=ceiling)return;
    const patch=patchFor(profile.id,items,values);
    if(choice!==undefined)patch.stringChoice={from:stringChoice(track),to:choice,blend:track.articulation!.blend};
    const trial=applyMatch(track,patch);
    const clips:Clip[]=[],scores:ReadingScore[]=[];
    let trade=false;
    trials++;
    if(allocation)allocation[stageName||name]=(allocation[stageName||name]??0)+1;
    for(const {id,min,max} of changed)if(values.some((v,i)=>v[id]!==origin.values[i][id] && (v[id]===min||v[id]===max)))
      attempts[id]=(attempts[id]??0)+1;
    for(const job of training){
      const {session:part,seconds:duration,label}=job.example;
      const t=job===main?trial:applyMatch(part.tracks[0],patch);
      renders++;
      const clip=await render({...part,tracks:[t]},trials,limit,job===main?name:name+' · '+label,duration);
      signal.throwIfAborted();
      const value=job.measure(clip);
      if(value.silent||!Number.isFinite(value.error))return;
      if(job===main){
        observe?.(clip,value);
        options.onTrial?.({trial:trials,name,branch,parent:trialId.get(origin)??0,components:value.components,whole:value.wave?.correlation,
          ...trialTotals(trial,values,value.error),stage:stageName||name,reliable:attackReading(value.motion)?.reliable,decision:deep&&!live&&job.baseline.weights.contactWave>0?
          strikeDecision(job.origin.motion,value.motion):'unguarded',raw:value.error,previous:best.raw,
          fields:changed.map(f=>[f.id,values.find(row=>f.id in row)?.[f.id]??f.value]),
          gates:value.motion?.b.gates.map(g=>g.onsetMs),onsets:value.motion?.onsets.map(g=>g.correlation),
          centroid:value.spectrum?.[0]?.centroidHz,above:value.spectrum?.[0]?.shares.slice(4).reduce((a,b)=>a+b,0),
          main:mainStrike(value.motion),fixed:value.motion?.fixed?.full});
      }
      // This guard is per training take, and runs before ranking or
      // retaining alternatives. Check-only recordings never veto a fit.
      if(deep&&!live&&job.baseline.weights.contactWave>0){
        const decision=strikeDecision(job.origin.motion,value.motion);
        if(decision==='trade')trade=true;
        else if(decision!=='protected'){
          onsetReasons[decision]=(onsetReasons[decision]??0)+1;
          onsetRejected++;
          return;
        }
      }
      clips.push(clip);
      scores.push(value);
    }
    const candidate=aggregate(values,trial,clips,scores);
    // A regularizer alone cannot justify a worse fit. Optional guard
    // bounds each training take relative to its own starting spectrum.
    if(deep && guard && scores.some((v,i)=>v.components!.balance>training[i].origin.components!.balance+.002))return;
    // A residual shelf is only a fine adjustment. Do not trade a
    // large fraction of a close match for a better spectral centroid.
    if(finishing&&changed.every(f=>f.id==='contour.air'||f.id==='contour.ring')&&
       candidate.raw>origin.raw*1.05)return;
    if(protectedContacts.some(anchor=>scores.some((score,i)=>score.scored&&training[i].baseline.weights.contactWave>0&&
      !preservesContact(anchor.scores[i].motion,score.motion))))return;
    if((name===bodyStage||name===upperStage)&&(candidate.raw>=origin.raw||scores.some((score,i)=>{
      const parent=origin.scores[i],a=parent.motion,b=score.motion;
      return !score.scored||!a?.fixed||!b?.fixed||a.fixed.full==null||b.fixed.full==null||
        score.wave!.correlation<parent.wave!.correlation+(name===bodyStage?.0001:0)||
        !protectsApproach(training[i].example.reference,origin.clips[i],clips[i],a,b)||
        a.onsets.some((o,j)=>o.correlation!=null&&(b.onsets[j]?.correlation??-2)<o.correlation-.012)||
        score.components!.harmonics>parent.components!.harmonics+.003||
        score.components!.envelope>parent.components!.envelope+.005||
        !(name===bodyStage?safeBody:improvesUpper)(training[i].example.reference,origin.clips[i],clips[i]);
    })))return;
    if(name===decayStage&&scores.some((score,i)=>{
      const parent=origin.scores[i],a=parent.motion,b=score.motion;
      return score.scored&&(!improvesDecay(training[i].example.reference,origin.clips[i],clips[i])||
        score.wave!.correlation<parent.wave!.correlation-.004||
        (a?.fixed?.full!=null&&(b?.fixed?.full==null||b.fixed.full<a.fixed.full-.003))||
        a?.onsets.some((o,j)=>o.correlation!=null&&(b?.onsets[j]?.correlation??-2)<o.correlation-.012));
    }))return;
    if(name===textureStage&&scores.some((score,i)=>{
      const parent=origin.scores[i];
      return score.scored&&(!textureSafe(parent.motion,score.motion)||
        score.wave!.correlation<parent.wave!.correlation-.0001||
        (priorities.noise>0&&score.components!.noise>parent.components!.noise+.002));
    }))return;
    if(finishing&&changed.every(f=>lateFields.some(h=>h.id===f.id))){
      const signed=(c:Candidate)=>average(c.scores.filter(s=>s.scored).map(s=>s.wave!.correlation));
      if(signed(candidate)<=signed(origin))return;
    }
    // Discrete routing choices are independent of every continuous search
    // coordinate. Never let a later knob trial inherit an unsaved bypass.
    if(choice!==undefined){
      if(trade){onsetTrades++;return;}
      trialId.set(candidate,trials);
      return candidate;
    }
    if(trade){
      onsetTrades++;
      retainTrade(candidate);
      return;
    }
    if(options.presetPass?.observe(result(candidate)))leader=candidate;
    trialId.set(candidate,trials);
    remember(candidate);
    retain(candidate,trial);
    return candidate;
  }
  const coordinatedFields=fields.filter(f=>/^contour\.(strike|fast|ring|air|transition|slow|sampleAttack|sampleSustain|modelAttack|modelSustain)$/.test(f.id));
  async function fitRing(scale:number) {
    if(!deep || best.raw<.0005 || coordinatedFields.length<2)return;
    // Locked times still determine the envelope against which gains are fitted.
    const context=items.map(({note})=>Object.fromEntries(allowed.filter(f=>f.id.startsWith('contour.')).map(f=>
      [f.id,(note&&f.noteBase?f.noteBase(note):f.value)+(note?.contour?.[f.id.slice(8)]??0)])));
    const origin=best;
    const errors=items.map(t=>residual(origin.scores,t.note?t.window:undefined));
    const proposals=jointProposals(origin.values,coordinatedFields,errors,scale,context);
    for(const trial of proposals){
      if(trials<ceiling)coordinated++;
      const c=await evaluateTrial(trial.values,trial.label,origin,coordinatedFields);
      if(!c||c.raw>=best.raw||!improves(c.error,best.error))continue;
      const changed=coordinatedFields.filter(f=>!same(origin.values,c.values,f.id));
      for(const f of changed)gains.set(f,(gains.get(f)??0)+(best.error-c.error)/changed.length);
      best=c;
      accepted();
    }
  }
  const gains=new Map<MatchField,number>();
  // Only training windows can suggest a move. Every alternative is
  // re-rendered with the same locks, guard and regularizer as a single knob.
  async function fitModes(){
    if(!modes.length||!priorities.ringTexture||best.raw<.0005)return;
    for(const group of ['split','late'] as const){
      const start=best;
      const hints=start.scores.flatMap((score,i)=>{
        const job=training[i],seg=job.segments[0];
        if(!score.scored||!score.weights.ringTexture||!job.audible[0]||seg.notes.length!==1)return [];
        return [modeProposals(score.motion,seg.notes[0].key)[group]];
      });
      const seen=new Set<string>();
      for(let index=0;index<Math.max(0,...hints.map(h=>h.length));index++){
        const moves=hints.map(h=>h[index]);
        if(!moves.length||moves.some(m=>!m))continue;
        const axis=group==='split'?'modeRatio':'lateRatio';
        if(!moves.every(m=>m[axis]===moves[0][axis]))continue;
        const values=start.values.map((row,i)=>{
          const copy={...row};
          if(items[i].note && items[i].window!==0)return copy;
          // A locked ratio might point at another partial entirely.
          if(row['contour.'+axis]===undefined)return copy;
          if(moves.some(m=>m.lateRatio!==undefined) &&
             (row['contour.lateRatio']===undefined||!moves.every(m=>m.lateRatio===moves[0].lateRatio)))return copy;
          for(const f of modes){
            const key=f.id.slice(8);
            if(row[f.id]===undefined || moves.some(m=>m[key]===undefined))continue;
            const target=average(moves.map(m=>m[key]));
            copy[f.id]=adjustField(f,row[f.id],(target-row[f.id])/(f.max-f.min));
          }
          return copy;
        });
        const changed=modes.filter(f=>!same(values,start.values,f.id));
        if(!changed.some(f=>!f.id.endsWith('Ratio')))continue;
        const signature=JSON.stringify(values);
        if(seen.has(signature))continue;
        seen.add(signature);
        if(trials<ceiling)coordinated++;
        const trial=await evaluateTrial(values,group==='late'?'Late resonance':'String modes',start,changed);
        if(!trial||trial.raw>=best.raw||!improves(trial.error,best.error))continue;
        for(const f of changed)gains.set(f,(gains.get(f)??0)+(best.error-trial.error)/changed.length);
        best=trial;
        accepted();
      }
    }
  }
  // Re-estimate residuals after other stages move. Every proposal uses
  // only editable fields, and is evaluated on the complete rendered mix.
  async function fitMeasured(stage:'bridge'|'path'|'contact'|'reflection'|'front'|'partials'|'coherent',planned=false){
    if(!deep||best.raw<.0005||!fields.some(f=>grouped.test(f.id)))return;
    if(stage==='bridge'||stage==='coherent'?!priorities.ringTexture&&!priorities.noise:
       (stage==='path'||stage==='partials')?!priorities.harmonics&&!priorities.phaseEvolution:
       !priorities.contactWave&&!priorities.energyTiming)return;
    const start=best,first=start.scores[0],r=first.motion,seg=segments[0];
    if(!first.scored||!r||!audible[0]||segments.length!==1||seg.drum||seg.notes.length!==1)return;
    const key=seg.notes[0].key;
    const seen=new Set<string>();
    const local=(clip:Clip)=>eventAware?portion(clip,{...seg,end:Math.min(seg.end,seg.release??seg.end)}):clip;
    const currentValues:Colour={};
    for(const row of start.values)for(const [id,v] of Object.entries(row))if(id.startsWith('contour.'))currentValues[id.slice(8)]=v;
    const open=new Set(Object.keys(currentValues));
    const run=async(move:Colour,scale=1,observe?:(clip:Clip,s:ReadingScore)=>void,label:string=stage)=>{
      if(trials>=ceiling)return;
      const values=start.values.map(row=>{
        const next={...row};
        for(const f of fields){
          if(!f.id.startsWith('contour.')||row[f.id]===undefined)continue;
          const id=f.id.slice(8);
          if(move[id]===undefined)continue;
          if(stage==='bridge'){
            // Never activate a notch or coupler at an unrelated locked centre.
            const ratio='contour.'+(id.startsWith('gap')?'gapRatio':'bridgeRatio');
            if(row[ratio]===undefined)continue;
          }
          const delta=stage==='bridge'?move[id]-row[f.id]:scale*move[id];
          if(delta)next[f.id]=adjustField(f,row[f.id],delta/(f.max-f.min));
        }
        return next;
      });
      const changed=fields.filter(f=>!same(values,start.values,f.id));
      const signature=JSON.stringify(values);
      if(!changed.length||seen.has(signature))return;
      seen.add(signature);
      if(changed.length>1 && trials<ceiling)coordinated++;
      const trial=await evaluateTrial(values,'Measured · '+label,start,changed,observe);
      if(!trial||trial.raw>=best.raw||!improves(trial.error,best.error))return;
      for(const f of changed)gains.set(f,(gains.get(f)??0)+(best.error-trial.error)/changed.length);
      best=trial;
      accepted();
    };
    if(stage==='coherent'){
      if(!live)for(const plan of upperPlans(local(reference),local(start.clip),r,key,currentValues,open))await run(plan);
      return;
    }
    if(stage==='front'){
      if(priorities.energyTiming)for(const plan of earlyMoves(r))await run(plan);
      return;
    }
    if(stage==='partials'){
      for(const plan of pathMoves(r,!!priorities.harmonics,!!priorities.phaseEvolution))await run(plan);
      return;
    }
    if(stage==='reflection'){
      if(live||!priorities.contactWave)return;
      for(const plan of returnPlans(reference,start.clip,r,key,open)){
        for(const scale of [.5,1,1.35])await run(plan,scale);
        for(const prefix of ['touch','free'])await run(Object.fromEntries(Object.entries(plan).filter(([id])=>id.startsWith(prefix))));
      }
      return;
    }
    if(stage!=='contact'){
      if(planned&&stage==='path'&&priorities.phaseEvolution){
        for(const plan of sharePhase(r,open))await run(plan,1,undefined,'shared phase');
      }
      const plans=stage==='bridge'?bridgePlans(r,key):harmonicPlans(r,key);
      for(const plan of plans)await run(plan);
      if(stage==='path'&&plans.length){
        for(const group of [/[1-2]$/,/3$/,/4$/,/5$/,/6$/]){
          await run(Object.fromEntries(Object.entries(plans[0]).filter(([k])=>group.test(k))));
        }
      }
      return;
    }
    const joint=planned&&refinement==='joint'&&[...open].some(id=>/^(touch|free)Return/.test(id));
    if(live||!r.fixed||(!joint&&!fields.some(f=>grouped.test(f.id)&&f.id.slice(8) in contactSteps)))return;
    const target=local(reference);
    const vector=(clip:Clip,s:ReadingScore)=>s.motion&&contactVector(target,local(clip),r,s.motion,first.weights);
    const anchor=vector(start.clip,first);
    if(!anchor)return;
    const directions:Direction[]=[];
    // Keep the first subset identical with or without return fitting. Probe
    // both timing and gain before using the available reflection columns.
    const primary=['midPulse','strikeLift','midAngle','midFront','airPulse','airAngle','midSecond','tip','modelAttack','sampleAttack','wireTurn','recovery'];
    const rank=(id:string)=>{const j=primary.indexOf(id.slice(8));return j<0?primary.length:j;};
    const subset=planned?[...fields].sort((a,b)=>rank(a.id)-rank(b.id)):fields;
    const count=ceiling-trials;
    const probeEnd=planned&&Number.isFinite(count)?trials+Math.floor(count*(joint?.48:.73)):ceiling;
    for(const f of subset){
      if(trials>=probeEnd)break;
      if(!f.id.startsWith('contour.'))continue;
      const id=f.id.slice(8),step=contactSteps[id];
      const current=start.values.find(v=>f.id in v)?.[f.id];
      if(!step||current===undefined)continue;
      const delta=adjustField(f,current,(current+step<=f.max?step:-step)/(f.max-f.min))-current;
      // Even rejected probes can inform a new joint direction. Every
      // proposal is re-rendered from the protected anchor and rechecked.
      await run({[id]:delta},1,(clip,s)=>{
        const v=vector(clip,s);
        if(v)directions.push({id,delta,vector:v});
      });
    }
    if(joint&&trials<ceiling){
      const plans=jointReturns(target,local(start.clip),r,key,currentValues,open,first.weights,directions);
      const oldStage=stageName;
      stageName='returns';
      const stop=Number.isFinite(count)?Math.min(ceiling,trials+Math.ceil(count*.38)):ceiling;
      for(const proposal of plans){
        if(trials>=stop)break;
        await run(proposal,1,undefined,'joint returns');
      }
      stageName=oldStage;
    }
    for(const move of contactMoves(anchor,directions)){
      for(const scale of [.5,1,1.5])await run(move,scale);
    }
  }

  async function fitEvolution(stage:'upper'|'attack'|'harmonics',refit=false){
    if(!deep||best.raw<.0005||!fields.some(f=>f.id.startsWith('contour.')))return;
    if(stage==='upper'?!priorities.brightness&&!priorities.temporal:
       stage==='attack'?!priorities.attack&&!priorities.energyTiming:
       !priorities.harmonics&&!priorities.phaseEvolution)return;
    const start=best;
    const plans=start.scores.flatMap((s,i)=>{
      const job=training[i],seg=job.segments[0];
      if(!s.scored||!s.motion||!job.audible[0]||job.segments.length!==1||seg.drum||seg.notes.length!==1)return [];
      return [evolutionPlan(job.example.reference,start.clips[i],seg.notes[0].key,s.motion,Object.assign({},...start.values))];
    });
    if(!plans.length)return;
    function shared(key:keyof EvolutionPlan){
      const out:Colour={};
      for(const id of Object.keys(plans[0][key])){
        const steps=plans.map(p=>p[key][id]);
        if(steps.every(Number.isFinite))out[id]=average(steps);
      }
      return out;
    }
    const hints=shared(stage), moves:Colour[]=[];
    const scale=(source:Colour,k:number,re=/./)=>Object.fromEntries(
      Object.entries(source).filter(([id])=>re.test(id)).map(([id,v])=>[id,k*v]));
    if(stage==='upper'){
      for(const k of (refit?[.4,.8]:[.6,1,1.4]))moves.push(scale(hints,k));
      if(!refit)for(const part of [/Early$/,/Body$/,/Late$/])moves.push(scale(hints,.85,part));
    }else if(stage==='attack'){
      const accent=scale(hints,1,/^strike|^recovery/);
      const full=scale(hints,1,/^strike|^recovery|Second|Return/);
      moves.push(accent,full,{...full,...scale(full,1.4,/Lift|^recovery$|Second/)});
      const half=scale(hints,.55);
      moves.push(half,hints);
      if(!refit)moves.push(scale(hints,1,/Hold|Rise|Fall|Onset|Comp/),scale(hints,.85,/^mid/),scale(hints,.85,/^air/));
      for(const sign of [-1,1]){
        const rotated:Colour={...half};
        if(hints.lowPunch)rotated.lowAngle=sign*5*hints.lowPunch;
        if(hints.midPulse)rotated.midAngle=sign*6*hints.midPulse;
        if(hints.airPulse)rotated.airAngle=sign*4*hints.airPulse;
        moves.push(rotated);
      }
    }else{
      const angles=shared('angles'),all={...hints,...angles};
      moves.push(scale(hints,.55),hints,scale(all,.4),scale(angles,.55));
      const strongest=Object.keys(hints).filter(k=>k.startsWith('bloom'))
        .sort((a,b)=>Math.abs(hints[b])-Math.abs(hints[a])).slice(0,3);
      for(const id of strongest)moves.push(scale(all,.8,new RegExp(id.slice(-1)+'$')));
    }
    const seen=new Set<string>();
    for(const move of moves){
      const values=start.values.map(row=>{
        const next={...row};
        for(const f of fields){
          if(!f.id.startsWith('contour.')||row[f.id]===undefined)continue;
          const delta=move[f.id.slice(8)];
          if(delta)next[f.id]=adjustField(f,row[f.id],delta/(f.max-f.min));
        }
        return next;
      });
      const changed=fields.filter(f=>!same(values,start.values,f.id));
      if(changed.length<2)continue;
      const signature=JSON.stringify(values);
      if(seen.has(signature))continue;
      seen.add(signature);
      if(trials<ceiling)coordinated++;
      const trial=await evaluateTrial(values,'Evolution · '+stage,start,changed);
      if(!trial||trial.raw>=best.raw||!improves(trial.error,best.error))continue;
      for(const f of changed)gains.set(f,(gains.get(f)??0)+(best.error-trial.error)/changed.length);
      best=trial;
      accepted();
    }
  }
  async function fitDevelopment(){
    if(!development.length||best.raw<.0005)return;
    const origin=best, seen=new Set<string>();
    const hints=items.map(t=>developmentMoves(origin.scores.flatMap((s,i)=>{
      const seg=training[i].segments[0];
      return s.scored && s.motion && training[i].audible[0] && seg.notes.length===1 && (!t.note||t.window===0)
        ? [{report:s.motion,key:seg.notes[0].key}] : [];
    })));
    for(const group of ['shape','phase','both'])for(const scale of [.65,1,1.5]){
      const changed=new Set<MatchField>();
      const values=origin.values.map((row,i)=>{
        const next={...row};
        for(const f of development){
          const key=f.id.slice(8), hint=hints[i][key];
          if(row[f.id]===undefined)continue;
          if(key==='contactShape'){
            // Compare a later envelope and a brief release pulse with
            // the original attack. Only combine unlocked controls.
            if(!development.some(g=>['contour.lowStart','contour.midFront','contour.airFront'].includes(g.id)
              && hints[i][g.id.slice(8)]!==undefined))continue;
            next[f.id]=100;
            if(next[f.id]!==row[f.id])changed.add(f);
            continue;
          }
          if(hint===undefined)continue;
          if(group!=='both' && key.startsWith('low')!==(group==='phase'))continue;
          next[f.id]=adjustField(f,row[f.id],hint*scale/(f.max-f.min));
          if(next[f.id]!==row[f.id])changed.add(f);
        }
        return next;
      });
      if(!changed.size)continue;
      const signature=JSON.stringify(values);
      if(seen.has(signature))continue;
      seen.add(signature);
      if(trials<ceiling)coordinated++;
      const trial=await evaluateTrial(values,'Attack development · '+group,origin,[...changed]);
      if(!trial||trial.raw>=best.raw||!improves(trial.error,best.error))continue;
      for(const f of changed)gains.set(f,(gains.get(f)??0)+(best.error-trial.error)/changed.size);
      best=trial;
      accepted();
    }
  }

  async function fitFollowing(){
    for(const field of following){
      if(best.raw<.0005)return;
      const index=Number(field.id.slice('fingerprint.follow'.length));
      const origin=best;
      const hints=items.map(t=>{
        const mode=t.print?.modes[index];
        if(!mode||!t.print?.blend)return;
        const proposals=origin.scores.flatMap((s,i)=>(s.phases?.perWindow??[]).flatMap((w,j)=>{
          const job=training[i],seg=job.segments[j],peer=job.example.session.tracks[0].articulation?.physical?.companion;
          if(!s.scored||(t.note&&j!==t.window)||!job.audible[j]||seg.drum||seg.notes.length!==1)return [];
          const row=w.rows.find(r=>r.name==='sustain'&&r.complete&&r.resolved);
          if(!row?.peakHz.a)return [];
          const courses=peer?.enabled && peer.volume ? [0,peer.interval] : [0];
          return courses.flatMap(interval=>{
            const move=followTowards(mode,seg.notes[0].key,interval,row.peakHz.a!);
            return move?[move]:[];
          });
        }));
        if(!proposals.length)return;
        const target=proposals.map(p=>p.follow);
        if(Math.max(...target)-Math.min(...target)>6)return;
        return {follow:average(target),width:average(proposals.map(p=>p.width))};
      });
      for(const side of [0,-1,1]){
        const rows=origin.values.map((row,i)=>{
          const h=hints[i], current=row[field.id];
          if(!h||current===undefined)return row;
          const delta=h.follow+side*h.width-current;
          return {...row,[field.id]:adjustField(field,current,delta/(field.max-field.min))};
        });
        if(same(rows,origin.values,field.id))continue;
        if(trials<ceiling)coordinated++;
        const trial=await evaluateTrial(rows,field.label+' · measured peak',origin,[field]);
        if(!trial||trial.raw>=best.raw||!improves(trial.error,best.error))continue;
        gains.set(field,(gains.get(field)??0)+best.error-trial.error);
        best=trial;
        accepted();
      }
    }
  }

  // Evaluate the linked gains together before coordinate descent. In
  // particular a body dip and recovery can preserve loudness even when
  // neither adjustment would be accepted in isolation.
  async function fitDetail() {
    if(!deep || !detail.length || best.raw<.0005)return;
    const available=new Map(detail.map(f=>[f.id.slice(8),f]));
    for(const group of ['body','attack','peaks','resonance'] as const) {
      const initial=best;
      const hints=items.map(t=>{
        const proposals=initial.scores.flatMap((score,i)=>
          (score.phases?.perWindow??[]).flatMap((window,j)=>{
            const seg=training[i].segments[j];
            if(!score.scored || t.note && t.window!==j || seg.notes.length!==1 || !training[i].audible[j])return [];
            if(group==='resonance'){
              const next:Colour={};
              const rows=score.motion?.ringing;
              if(rows?.length && score.weights.ringTexture>0){
                const deficit=average(rows.map(r=>r.a.flatnessDb-r.b.flatnessDb));
                const movement=average(rows.map(r=>r.b.overlap-r.a.overlap));
                next.ringSpread=clamp(5*deficit+100*movement,-65,65);
              }
              const sustain=window.rows.find(r=>r.name==='sustain'&&r.complete&&r.resolved);
              if(sustain?.peakHz.a && score.weights.peaks>0){
                const hz=sustain.peakHz.a;
                const band=sustain.fine[fineEdges.findIndex((e,i)=>i>0&&hz<=e)-1];
                const ratio=hz/(440*2**((seg.notes[0].key-69)/12));
                if(band?.delta!=null && Math.abs(band.delta)>.5 && ratio>=1&&ratio<=160){
                  next.ringRatio=ratio;
                  next.ringFocus=-band.delta;
                }
              }
              return [next];
            }
            return [detailMoves(window,seg.notes[0].key)[group]];
          }));
        const means:Record<string,number>={};
        for(const key of available.keys()){
          const values=proposals.flatMap(v=>v[key]===undefined?[]:[v[key]]);
          if(!values.length)continue;
          if(key.endsWith('Ratio')){
            // Do not assign a pitch-relative peak to incompatible pitches.
            if(Math.max(...values)>1.05*Math.min(...values))continue;
          }
          means[key]=average(values);
        }
        return means;
      });
      const seen=new Set<string>();
      for(const scale of [.5,1,1.4]){
        const changed=new Set<MatchField>();
        const values=initial.values.map((row,i)=>{
          const copy={...row};
          for(const [key,f] of available){
            const hint=hints[i][key];
            if(hint===undefined||row[f.id]===undefined)continue;
            const ratio=key.endsWith('Ratio');
            if(ratio && !available.has(key==='ringRatio'?'ringFocus':key.replace('Ratio','Gain')))continue;
            if(key==='ringFocus'&&!available.has('ringRatio'))continue;
            if(key.endsWith('Gain') && hints[i][key.replace('Gain','Ratio')]===undefined)continue;
            const delta=ratio ? hint-row[f.id] : scale*hint;
            const next=adjustField(f,row[f.id],delta/(f.max-f.min));
            if(next!==row[f.id]){copy[f.id]=next;changed.add(f);}
          }
          return copy;
        });
        if(!changed.size)continue;
        const id=JSON.stringify(values);
        if(seen.has(id))continue;
        seen.add(id);
        if(trials<ceiling)coordinated++;
        const trial=await evaluateTrial(values,'Note detail · '+group,initial,[...changed]);
        if(!trial||trial.raw>=best.raw||!improves(trial.error,best.error))continue;
        for(const f of changed)gains.set(f,(gains.get(f)??0)+(best.error-trial.error)/changed.size);
        best=trial;
        accepted();
      }
    }
  }

  async function probe(field:MatchField,step:number,activateBand=false,hints?:MotionHints[],pair?:{field:MatchField;step:number}) {
    signal.throwIfAborted();
    if (best.raw < (deep ? .0005 : .005)) return;
    const {id}=field,current=best;
    const equal=(a:Colour[],b:Colour[])=>same(a,b,id)&&(!pair||same(a,b,pair.field.id));
    const candidates=[current];
    const evaluate=async(values:Colour[])=>{
      if (candidates.some(c=>equal(c.values,values))) return;
      if(options.auditory&&deep&&!live&&!pair&&!activateBand&&scope==='instrument'&&values.length===1){
        const tested=probed.get(current)??new Map<string,Set<number>>();
        const tried=tested.get(id)??new Set<number>();
        if(tried.has(values[0][id]))return;
        tried.add(values[0][id]);
        tested.set(id,tried);
        probed.set(current,tested);
      }
      const trial=await evaluateTrial(values,field.label,current,pair?[field,pair.field]:[field]);
      if(trial && (independent || trial.raw<current.raw))candidates.push(trial);
    };
    for (const sign of [-1,1]) {
      await evaluate(current.values.map((v,i)=>{
        if (v[id]===undefined) return v;
        const size=hints ? (hints[i].get(id)?.step??0)*step/(field.max-field.min) : step;
        if(!size) return v;
        const next={...v,[id]:adjustField(field,v[id],sign*size)};
        if(pair) {
          const key=pair.field.id;
          if(v[key]===undefined || next[id]===v[id]) return v;
          next[key]=adjustField(pair.field,v[key],-sign*pair.step);
          if(next[key]===v[key])return v;
        }
        if (activateBand && !v['fingerprint.blend'] && next[id]!==v[id]) next['fingerprint.blend']=55;
        return next;
      }));
    }
    let winner;
    if (independent && field.note) {
      const winners=segments.map((_,w)=>candidates.reduce((a,b)=>improves(b.perWindow[w],a.perWindow[w])?b:a));
      const merged=items.map((item,i)=>winners[item.window].values[i]);
      await evaluate(merged);
      winner=candidates.find(c=>equal(c.values,merged))??current;
    } else winner=candidates.reduce((a,b)=>a.error<=b.error?a:b);
    if (winner.raw<best.raw && improves(winner.error,best.error)) {
      gains.set(field,(gains.get(field)??0)+best.error-winner.error);
      best=winner;
      accepted();
    }
  }

  const attempted=new Set<string>();
  const probePreset=async(proposal:Colour,label:string,origin=baseline,toneDelta=0)=>{
    if(trials>=ceiling)return;
    const values=origin.values.map(row=>{
      const next={...row};
      for(const f of fields){
        if(row[f.id]===undefined)continue;
        const delta=f.id==='tone'?toneDelta:f.id.startsWith('contour.')?proposal[f.id.slice(8)]:0;
        if(delta)next[f.id]=adjustField(f,row[f.id],delta/(f.max-f.min));
      }
      return next;
    });
    const changed=fields.filter(f=>!same(values,origin.values,f.id));
    const signature=JSON.stringify(values);
    if(!changed.length||attempted.has(signature))return;
    attempted.add(signature);
    if(changed.length>1)coordinated++;
    const trial=await evaluateTrial(values,label,origin,changed);
    if(!finishing&&trial&&trial.raw<best.raw&&improves(trial.error,best.error)){
      best=trial;
      accepted();
    }
    return trial;
  };
  if(options.presetPass){
    if(options.presetPass.observe(result()))leader=best;
    // An absolute-polarity objective alone can prefer an inverted sample.
    // Probe signed corrections before the ordinary single-field schedule.
    const start=best;
    if(deep && !live && start.raw>.0005){
      const pairs=training.flatMap((job,i)=>{
        const seg=job.segments[0];
        if(!job.baseline.scored||job.segments.length!==1||seg.drum||seg.notes.length!==1)return [];
        return [{target:job.example.reference,played:start.clips[i],key:seg.notes[0].key,
          motion:job.baseline.motion,delay:masterDelayFrames(job.example.before.rate,job.example.session.mixEffects?.processing)}];
      });
      const open=new Set(fields.map(f=>f.id));
      const plans=priorities.waveform?presetPhasePlans(pairs,open):[];
      // Allocate the first few trials to joint proposals. A short branch
      // must still test both the attack and brightness of its own sample.
      const tone=!!priorities.brightness&&['strike','ring','air'].some(k=>open.has('contour.'+k));
      const shelf=tone?shelfMove(start.scores):{};
      const contact=!!priorities.contactWave&&pairs.some(p=>contactLoss(p.motion)!=null)&&
        ['lowPunch','lowAngle','woodTurn','tip','impactTrim','freeReturn4'].some(k=>open.has('contour.'+k));
      if(pairs.length&&(contact||Object.keys(shelf).length)){
        const seeds=[plans[0]??{}];
        // Physical onset and strongest alignment need not coincide.
        if(plans.length&&contact&&budget>=4){
          const sync=presetPhasePlans(pairs.map(p=>({...p,synchronous:true})),open)[0]??{};
          if(budget>=8&&pairs.length===1&&options.presetPass.anchors[0]===before&&
              preferAligned(pairs[0],{...sync,...shelf},{...plans[0],...shelf},fields))seeds.push(sync);
          else seeds.unshift(sync);
        }
        for(const phase of seeds){
          if(trials>=ceiling)break;
          const seed={...phase,...shelf};
          const attack=contact?contactPlan(pairs,seed,fields,signal):{};
          if(!Object.keys(attack).length&&!Object.keys(shelf).length)continue;
          // A short rotation close to the pick can move the detected
          // crossing. Also verify the broader correction on its own.
          const broad={...seed,...attack};
          for(const k of ['tip','woodTip','woodTurn','wireTip','wireTurn','impactTrim','freeReturn0'])delete broad[k];
          if(budget>=4&&contact)await probePreset(broad,'Preset low attack and balance');
          const trial=await probePreset({...seed,...attack},'Preset contact and balance');
          // Split a large tilt between the sampler's cutoff and the
          // high shelf. Back off the air band as the cutoff opens.
          if(budget>=6&&tone&&open.has('tone')&&Math.abs(shelf.ring??0)>2&&trials<ceiling){
            const split={...broad,air:(shelf.air??0)-.34*shelf.ring};
            await probePreset(split,'Preset tone and attack',start,3*shelf.ring);
          }
          if(trial&&tone&&budget>=5&&trials<ceiling&&trial.raw<start.raw){
            const move=shelfMove(trial.scores,true);
            if(Object.keys(move).length)await probePreset(move,'Preset brightness correction',trial);
          }
        }
      }
      for(const proposal of plans){
        if(trials>=ceiling)break;
        await probePreset(proposal,'Preset harmonic alignment');
      }
    }
  }

  // Compare clean alternatives from the unchanged instrument with the same
  // recording, attack guards, budget and raw objective as the other trials.
  // Leave held-out examples out of fitting. In a multi-preset search the
  // independent preset screening and its reserved budget remain unchanged.
  let stringBest:MatchResult|undefined;
  const stringTests:NonNullable<MatchDiagnostics['stringTests']>=[];
  let recordingLift:MatchDiagnostics['recordingLift'];
  if(deep && !modelOnly && !options.presetPass && scope==='instrument' &&
    !locked.length && fields.some(f=>f.id==='model.blend') &&
    matchableStrings(source) && training.every(t=>matchableStrings(t.example.session.tracks[0]) &&
      t.baseline.scored && t.audible[0] && (
        // Pitch confidence alone underrates bright electric attacks. A
        // resolved onset can anchor a direct reference independently.
        t.baseline.confidence>=.45 || (!live && t.baseline.motion?.a.strike &&
          !t.baseline.motion.a.strike.fallback && t.baseline.motion.a.strike.confidence>=.75))) &&
    training.every(t=>stringChoice(t.example.session.tracks[0])===stringChoice(track)&&
      t.example.session.tracks[0].articulation?.blend===track.articulation?.blend)){
    const times=stringTimes(session,before.rate);
    let aligned=main.baseline.wave,alignedClip=before;
    let alignedName:string=stringNames[stringChoice(track)];
    const windows=(clip:Clip)=>stringReadout(clip,times);
    const from=stringChoice(track),blend=track.articulation!.blend;
    stringTests.push({name:stringNames[from],raw:main.baseline.error,windows:windows(before)});
    for(const to of [0,2,1] as const){
      if(from===to||trials>=ceiling)continue;
      const label=stringNames[to];
      const c=await evaluateTrial(baseline.values,label,baseline,[],(clip,score)=>{
        if(score.wave&&Math.abs(score.wave.correlation)>Math.abs(aligned?.correlation??0)){
          aligned=score.wave;alignedClip=clip;alignedName=label;
        }
        stringTests.push({name:label,raw:score.error,windows:windows(clip)});
      },to);
      if(!c||!improves(c.raw,baseline.raw)||!improves(c.error,baseline.error))continue;
      const option=result(c);
      option.patch={profile:profile.id,notes:new Map(),stringChoice:{from,to,blend}};
      option.rows=[{name:'Physical strings · '+stringNames[from]+' → '+label,changes:[]}];
      shortlist.set(label,{metric:c.error,match:option});
      if(!stringBest||improves(c.error,stringBest.error))stringBest=option;
    }
    // One timing estimate for every route. This diagnostic never changes
    // the frozen score, the shortlist, or a candidate's eligibility.
    if(!live)recordingLift=referenceLift(reference,times,aligned,alignedClip,alignedName);
  }

  for (const step of steps) for (const field of first) await probe(field,step);
  await fitModes();
  if(eventAware){
    await fitMeasured('front');
    await fitMeasured('partials');
  }
  await fitMeasured('bridge');
  await fitMeasured('path');
  await fitEvolution('upper');
  await fitEvolution('attack');
  await fitMeasured('contact');
  await fitEvolution('harmonics');
  await fitDevelopment();
  await fitRing(1);
  await fitDetail();
  for (const field of others) {
    if(guided&&field.id.startsWith('contour.')&&field.id.slice(8) in contactSteps)continue;
    if(field.unit===' ×' || field.id==='contour.h2Time') {
      const keys=field.id==='contour.modeRatio'?['mainLevel','mainTune','partnerLevel','partnerTune','mainDecay','partnerDecay']:
        field.id==='contour.lateRatio'?['lateTune','mainLate','partnerLate']:field.id==='contour.ringRatio'?['ringFocus']:field.id==='contour.h2Time'?['h2Body','h2Late']:[field.id.slice(8).replace('Ratio','Gain')];
      if(!keys.some(k=>track.contour?.[k]||track.notes.some(n=>n.contour?.[k])||best.values.some(v=>v['contour.'+k])))continue;
    }
    // Time constants have no audible effect on a flat contour.
    if (/^contour\.(fast|slow|transition)$/.test(field.id)) {
      const depends=field.id==='contour.fast'?['strike']:['ring','air'];
      if (!track.notes.some(n=>n.contour) && !track.contour &&
        !best.values.some(v=>depends.some(k=>v['contour.'+k]))) continue;
    }
    if((field.id==='contour.ringSpread'||field.id==='contour.ringMotion')&&!priorities.ringTexture)continue;
    await probe(field,coarse(field));
  }
  // A coarse boost may overshoot an already good overall balance. Test
  // a sub-dB change even when no coarse layer adjustment has survived.
  for(const field of trims) if(!gains.has(field)) await probe(field,.035);
  // Limit fine passes to controls with a verified effect on this recording.
  const ranked=[...gains.keys()].sort((a,b)=>gains.get(b)!-gains.get(a)!).slice(0,refine);
  for (const scale of [.36,.12]) for (const field of ranked) await probe(field,coarse(field)*scale);
  // Fit the residual after the dry search. Repeated passes always begin
  // with the saved profile and never stack a second bank on top of it.
  if(extra && best.error>=.0005) {
    // Fingerprint capture can change the common coordinates. Only fork
    // from measurements made after the last capture.
    pool.clear();
    const active=(id:string)=>best.values.some(v=>v[id]>0);
    const blend=excitation.find(f=>f.id==='excitation.blend');
    if(blend) {
      await probe(blend,.33);
      if(!active(blend.id)) await probe(blend,.11);
    }
    if(blend?active(blend.id):track.excitation?.blend||track.notes.some(n=>n.excitation?.blend)) {
      for(const field of excitation) if(field!==blend) await probe(field,.23);
    }
    if(resonance.length) {
      const usable=(job:typeof main)=>job.baseline.scored?job.audible:job.audible.map(()=>false);
      captureTargets(track,items,best.values,resonance,segments,usable(main),reference,best.clip,portion,
        training.slice(1).map((t,i)=>({reference:t.example.reference,rendered:best.clips[i+1],segments:t.segments,audible:usable(t)})));
      await fitFollowing();
      const mix=resonance.find(f=>f.id==='fingerprint.blend');
      if(mix) {
        await probe(mix,.55);
        await probe(mix,.45);
      }
      const heard=items.some((item,i)=>item.print && (best.values[i]['fingerprint.blend']??item.print.blend)>0);
      // When the whole measured curve hurts, try one peak at a time from
      // a flat response. Never zero an existing profile or bypass a mix lock.
      const isolate=!heard && !!mix && !track.fingerprint && !items.some(t=>t.note?.fingerprint)
        && items.some(t=>t.print?.modes.length);
      if (isolate) for (const [i,t] of items.entries()) {
        if (!t.print) continue;
        t.print={...t.print,modes:t.print.modes.map(m=>({...m,db:0}))};
        for(const field of resonance) if(field!==mix && field.id in t.initial)
          t.initial[field.id]=best.values[i][field.id]=0;
      }
      if(heard || isolate) for(const field of resonance) if(field!==mix)
        await probe(field,.145,isolate);
    }
    // A changed contact or resonance can expose a better treble balance.
    for(const field of fields) if(['contour.ring','contour.air','contour.strike','contour.transition'].includes(field.id))
      await probe(field,.095);
    const focus=[...gains.keys()].filter(f=>excitation.includes(f)||resonance.includes(f))
      .sort((a,b)=>gains.get(b)!-gains.get(a)!).slice(0,8);
    for(const step of [.10,.035]) for(const field of focus) await probe(field,step);
  }
  if(extra)pool.clear();
  if(motion.length && best.error>=.0005) {
    // All proposals use the same residual. Only rotate a harmonic if both
    // recordings contain it and a single note can account for the attack.
    const windows=segments.map((s,i):MotionHints=>{
      if(!main.baseline.scored || !audible[i] || s.notes.length!==1 || s.drum || ((s.release??s.end)-s.start)*440*2**((s.notes[0].key-69)/12)<4) return new Map();
      return motionHints(portion(reference,s),portion(best.clip,s),s.notes[0].key);
    });
    const combined=sharedMotion(windows);
    const hints=items.map(t=>t.note?windows[t.window]:combined);
    const suggested=motion.filter(f=>combined.has(f.id))
      .sort((a,b)=>combined.get(b.id)!.weight-combined.get(a.id)!.weight);
    for(const f of (guided?suggested.slice(0,9):suggested)) await probe(f,1,false,hints);
    const winners=suggested.filter(f=>gains.has(f))
      .sort((a,b)=>gains.get(b)!-gains.get(a)!).slice(0,6);
    // A close starting match can reject every coarse change. Spend the
    // same bounded refinement budget on the strongest remaining partials.
    const fine=winners.length?winners:suggested.slice(0,6);
    for(const scale of (guided?[.25]:winners.length?[.45,.16]:[.30,.10]))
      for(const f of fine) await probe(f,scale,false,hints);
  }
  // Corrective processing comes after excitation, pickup and resonances.
  // Revisit early controls if a new filter or dynamic changes their effect.
  for(const field of inserts)await probe(field,coarse(field));
  // A layer swap can improve decay while either change alone upsets
  // the existing spectral balance. Both controls must be unlocked.
  if(deep) for(const [a,b,steps] of [
    ['sampleAttack','modelAttack',[.7,1.5]],['sampleSustain','modelSustain',[.7,1.5]],['strike','air',[1]]
  ] as const) {
    const left=fields.find(f=>f.id==='contour.'+a), right=fields.find(f=>f.id==='contour.'+b);
    if(left&&right)for(const dB of steps)await probe(left,dB/(left.max-left.min),false,undefined,
      {field:right,step:(a==='strike'?2:1)*dB/(right.max-right.min)});
  }
  await fitRing(.6);
  await fitEvolution('upper',true);
  await fitEvolution('attack',true);
  await fitMeasured('path');
  await fitMeasured('bridge');
  await fitMeasured('contact');
  if(deep && (inserts.length || extra || motion.length)) {
    const joint=[...gains.keys()].sort((a,b)=>gains.get(b)!-gains.get(a)!).slice(0,refine);
    for(const scale of (guided?[.12]:[.3,.1]))for(const field of joint)await probe(field,coarse(field)*scale);
  }
  signal.throwIfAborted();
  if(multi&&trials<exploreBudget&&best.raw>=.0005){
    const seeds=[{label:'Balanced',candidate:best}];
    const different=(c:Candidate)=>seeds.every(({candidate:b})=>
      fields.filter(f=>!same(c.values,b.values,f.id)).length>=2);
    for(const [label,list] of pool){
      const choice=list.find(x=>different(x.candidate))??
        list.find(x=>seeds.every(s=>s.candidate!==x.candidate&&!fields.every(f=>same(s.candidate.values,x.candidate.values,f.id))));
      if(!choice)continue;
      const duplicate=label==='strike'&&sameAttack(readAttack(best),readAttack(choice.candidate));
      const replacement=duplicate&&protectedSeed&&!sameAttack(readAttack(best),readAttack(protectedSeed))
        ?protectedSeed:choice.candidate;
      seeds.push({label,candidate:replacement});
    }
    const original=best;
    let global=best;
    for(const [index,seed] of seeds.entries()){
      signal.throwIfAborted();
      branch=seed.label;
      best=seed.candidate;
      const start=trials;
      ceiling=Math.min(exploreBudget,start+Math.floor((exploreBudget-start)/(seeds.length-index)));
      // Each branch measures its *own* response matrix. Never carry a
      // derivative, onset or absolute trial setting across branch seeds.
      allocation={};
      const branchEnd=ceiling;
      if(reserved){
        for(const {stage,limit} of stageLimits(branchEnd-start)){
          signal.throwIfAborted();
          stageName=stage;
          ceiling=start+limit;
          if(trials>=ceiling)continue;
          if(stage==='attack'||stage==='upper')await fitEvolution(stage,true);
          else await fitMeasured(stage,true);
        }
        ceiling=branchEnd;
        stageName='reflection';
        if(trials<ceiling)await fitMeasured('reflection');
        stageName='remainder';
      }else{
        await fitMeasured('front');
        await fitMeasured('partials');
        await fitMeasured('bridge');
        await fitMeasured('contact');
        await fitMeasured('reflection');
        if(trials<ceiling)await fitEvolution('attack',true);
        if(trials<ceiling)await fitMeasured('path');
        if(trials<ceiling)await fitEvolution('upper',true);
      }
      if(trials<ceiling&&exploreBudget<Infinity){
        const relevant=fields.filter(f=>f.id.startsWith('contour.')&&
          /Pulse|Front|Angle|Lift|Body|Late|Trim|Attack|Turn/.test(f.id));
        for(const scale of [.18,.07]){
          for(const f of relevant){
            if(trials>=ceiling)break;
            await probe(f,scale*coarse(f));
          }
        }
      }
      branches.push({label:branch,seedTrial:trialId.get(seed.candidate)??0,start,end:trials,
        initial:seed.candidate.raw,final:best.raw,selectedTrial:trialId.get(best)??0,
        seedFixed:readAttack(seed.candidate)?.fixed,seedStrike:readAttack(seed.candidate)?.main,
        fixed:readAttack(best)?.fixed,strike:readAttack(best)?.main,penalized:best.error,
        protectedSeed:seed.candidate===protectedSeed,allocation});
      stageName='';
      allocation=undefined;
      if(best.raw<global.raw&&improves(best.error,global.error))global=best;
    }
    best=global;
    if(best!==original)options.onImprovement?.(result());
  }else{
    ceiling=exploreBudget;
    await fitMeasured('reflection');
  }
  // Fit residual colour and the quiet contact on the signed finalist,
  // not necessarily the candidate with the lowest phase-blind cost.
  const finishBudget=options.presetPass?.stop?.()?Math.min(budget,trials+reserve):budget;
  ceiling=finishBudget-lastSlot;
  if((reserve||lastSlot)&&trials<budget&&(leader??best).raw>=.0005){
    finishing=true;
    const penalty=balancePenalty(training.map(t=>t.baseline),priorities);
    const rank=(c:Candidate)=>c.error+penalty(c.scores)+priorities.waveform*.005*
      (1-average(c.scores.filter(s=>s.scored).map(s=>s.wave!.correlation)));
    const attempt=async(origin:Candidate,proposal:Colour,label:string)=>{
      const trial=await probePreset(proposal,label,origin);
      // Joint matching already ranks every protected render against
      // the original preset. Use the same evidence for an ordinary fit.
      if(trial&&!options.presetPass&&trial.raw<baseline.raw&&improves(trial.error,baseline.error)&&rank(trial)<rank(best)){
        best=trial;
        accepted();
      }
      return trial;
    };
    const pairsFor=(c:Candidate)=>training.flatMap((t,i)=>!t.baseline.scored?[]:[{
      target:t.example.reference,played:c.clips[i],motion:c.scores[i].motion,key:t.segments[0].notes[0].key,
      delay:masterDelayFrames(t.example.before.rate,t.example.session.mixEffects?.processing)
    }]);
    const current=(c:Candidate)=>fields.map(f=>({...f,value:c.values[0][f.id]??f.value}));
    const trim=async(c:Candidate,label:string)=>{
      if(canTrim&&trials<ceiling)await attempt(c,trebleFit(pairsFor(c),current(c),signal,track.contour),label);
    };
    await trim(leader??best,'Treble balance');
    const origin=leader??best;
    if(canRise&&trials<ceiling){
      for(const proposal of risePlans(pairsFor(origin),current(origin),signal,track.contour)){
        if(trials>=ceiling)break;
        const contact=await attempt(origin,proposal,'Sample contact rise');
        if(!contact)continue;
        if(!canRecover){
          await trim(contact,'Treble after contact');
          if(canSustain)break;
          continue;
        }
        // Calibrate the muted preview on the same take before and after
        // applying the rise, prior to any further change of timbre.
        const paired=training.flatMap((t,i)=>!t.baseline.scored?[]:[{
          target:t.example.reference,played:origin.clips[i],raised:contact.clips[i],
          before:origin.scores[i].motion,motion:contact.scores[i].motion,
          delay:masterDelayFrames(t.example.before.rate,t.example.session.mixEffects?.processing)
        }]);
        const recovery=contactRecovery(paired,current(contact),signal,track.contour);
        // A rise which already improved the fixed window needs no
        // damping. Keep RC48's second distinct rise as a contender.
        if(!Object.keys(recovery).length){
          if(!canSustain||trials+2<ceiling)await trim(contact,'Treble after contact');
          if(canSustain&&trials+2>=ceiling)break;
          continue;
        }
        if(trials+3<ceiling)await trim(contact,'Treble after contact');
        const raised=leader??best;
        // Deltas were measured on this rise. A different winning rise
        // is an onset reference, never a base for these control deltas.
        const parent=riseKeys.every(k=>same(raised.values,contact.values,'contour.'+k))?raised:contact;
        protectedContacts.push(raised.values[0]['contour.sampleRise']?raised:contact);
        if(trials<ceiling)await attempt(parent,recovery,'Damped contact recovery');
        break;
      }
    }
    if(canSustain&&trials<ceiling){
      const base=leader??best;
      // Bound the total change as well as the change from the recovery.
      if(!protectedContacts.includes(base))protectedContacts.push(base);
      const after=current(base);
      const late=after.filter(f=>lateFields.some(k=>k.id===f.id));
      const controls={...track.contour};
      for(const f of after)if(f.id.startsWith('contour.'))controls[f.id.slice(8)]=f.value;
      const sustain=await attempt(base,sustainFit(pairsFor(base),late,signal,controls),'Sustain phase and level');
      if(sustain)await trim(sustain,'Treble after sustain');
      else await trim(base,'Treble residual');
    }else if(!canRise||canRecover)await trim(leader??best,'Treble residual');
    if(canPolish){
      const base=leader??best;
      const after=current(base);
      const pairs=training.flatMap((t,i)=>!t.baseline.scored?[]:[{
        target:t.example.reference,played:origin.clips[i],raised:base.clips[i],key:t.segments[0].notes[0].key,
        before:origin.scores[i].motion,motion:base.scores[i].motion,
        delay:masterDelayFrames(t.example.before.rate,t.example.session.mixEffects?.processing)
      }]);
      const move=canRecover?contactPolish(pairs,after,signal,track.contour):{};
      const available=canRecover?after:after.filter(f=>f.id!=='contour.sampleLeak');
      if(priorities.noise>0)Object.assign(move,textureFit(pairs,available,signal,track.contour));
      if(Object.keys(move).length){
        ceiling=budget;
        if(trials>=ceiling&&options.presetPass?.claim?.())ceiling++;
        if(trials<ceiling){
          if(canTrim)Object.assign(move,textureBalance(pairs,after,signal,track.contour??{},move));
          await attempt(base,move,textureStage);
        }
      }
    }
    if(canDecay){
      let base=leader??best;
      let move=trebleDecayFit(pairsFor(base),current(base),signal,track.contour);
      // A single-preset search can spend its early probes on the long
      // curves without retaining a signed improvement. Try the original
      // voice independently. Never retime an authored or locked curve.
      if(!options.presetPass?.claim&&!leader&&base!==baseline&&!Object.keys(move).length){
        base=baseline;
        move=trebleDecayFit(pairsFor(base),current(base),signal,track.contour);
      }
      if(Object.keys(move).length){
        ceiling=Math.max(ceiling,budget);
        if(trials>=ceiling&&options.presetPass?.claim?.())ceiling++;
        if(trials<ceiling)await attempt(base,move,decayStage);
      }
    }
    if(canBody){
      const base=leader??best,pair=pairsFor(base)[0];
      const move=pair&&bodyFit(pair,current(base),signal,track.contour);
      if(move&&Object.keys(move).length){
        ceiling=Math.max(ceiling,budget);
        if(trials>=ceiling&&options.presetPass?.claim?.())ceiling++;
        if(trials<ceiling)await attempt(base,move,bodyStage);
      }
    }
    if(canUpper){
      const base=leader??best,pair=pairsFor(base)[0];
      const move=pair&&upperBalance(pair,current(base),signal,track.contour);
      if(move&&Object.keys(move).length){
        ceiling=Math.max(ceiling,budget);
        if(trials>=ceiling&&options.presetPass?.claim?.())ceiling++;
        if(trials<ceiling){
          // Re-solve the residual on the current voice. A damped joint step
          // can restore lost body power without moving the onset. The first
          // partial knot fades in after the fixed contact interval.
          const open=current(base);
          const joint=!!move.ringFocus&&!!move.gapDepth;
          const motion=sustainFit([pair],open,signal,track.contour,true,joint);
          for(const key in motion)move[key]=(joint?1:.35)*motion[key];
          // A coupled bridge can restore mechanical texture lost as the
          // strongest lines emerge. Re-estimate on this preset's finalist,
          // without touching the previous sample-contact settings.
          if(joint&&priorities.noise>0&&!source.notes.some(n=>n.contour?.bridgeRatio||n.contour?.bridgeMotion)){
            const bridge=open.filter(f=>f.id==='contour.bridgeRatio'||f.id==='contour.bridgeMotion');
            if(bridge.length===2&&!track.contour?.bridgeRatio&&!track.contour?.bridgeMotion)
              Object.assign(move,textureFit([{...pair,raised:pair.played}],bridge,signal,track.contour));
          }
          await attempt(base,move,upperStage);
        }
      }
    }
  }
  let winner=result();
  if(!deep)return winner;
  if(stringBest && improves(stringBest.error,winner.error) &&
      improves(stringBest.diagnostics!.after,winner.diagnostics!.after)){
    if(winner.rows.length)shortlist.set('Adjusted model',{metric:winner.error,match:winner});
    winner=stringBest;
    options.onImprovement?.(winner);
  }
  // A given candidate can win more than one category. Display it once.
  const signature=(m:MatchResult)=>JSON.stringify([m.rows,[...m.patch.notes],m.patch.prints?.shared,
    m.patch.prints?.local ? [...m.patch.prints.local] : []]);
  const seen=new Set([signature(winner)]);
  winner.alternatives=[];
  const finalists=[winner];
  for(const [label,{match}] of shortlist){
    const id=signature(match);
    if(seen.has(id))continue;
    // Keep distinct body/timbre choices even when they share an attack.
    // Avoid adding an attack-specific slot for an almost identical strike.
    if((label==='Attack development'||label==='Low-frequency phase') &&
      finalists.some(other=>(attackSimilarity(other.clip,match.clip)??1)>.998))continue;
    seen.add(id);
    finalists.push(match);
    winner.alternatives!.push({label,result:match});
  }
  // The search and its minimum progress rule are complete. Keep the
  // original winner available for A/B review. Neither trade-offs nor
  // check-only examples can affect the decision.
  if(reserved&&options.reviewFinalists&&branches.length){
    const original=winner;
    const alternatives=winner.alternatives;
    const choice=alternatives.filter(a=>betterFinalist(original,a.result))
      .sort((a,b)=>a.result.error-b.result.error)[0];
    if(choice){
      winner=choice.result;
      delete original.alternatives;
      winner.alternatives=[{label:'Before finalist review',result:original},...alternatives.filter(a=>a!==choice)];
    }
    winner.diagnostics!.finalReview={selected:choice?.label??'Original winner',
      originalRaw:original.diagnostics!.after,originalPenalized:original.error};
    if(choice)options.onImprovement?.(winner);
  }
  const protectedAxes=finalists.map(axes);
  const choices=trades.filter(t=>!protectedAxes.some(a=>dominates(a,t.axes)));
  let onsetFrontier=0;
  for(const [k,label] of [[0,'Onset trade-off'],[2,'Fixed attack trade-off']] as const){
    const trade=choices.slice().sort((a,b)=>a.axes[k]-b.axes[k])[0];
    if(!trade)break;
    const {match}=trade,id=signature(match);
    if(seen.has(id))continue;
    seen.add(id);
    onsetFrontier++;
    finalists.push(match);
    winner.alternatives!.push({label,result:match});
  }
  // Score unseen takes only after the shortlist is fixed. Never sort,
  // reject or optimize using the validation recordings.
  for(const match of finalists)for(const held of validation){
    signal.throwIfAborted();
    const {example}=held;
    // A held-out excerpt can contain a marked technique even when the
    // training excerpt is plain. Use the actual track route for this check,
    // leaving stale-project checks on the real Apply action intact.
    const heldTrack=example.session.tracks[0];
    const t=match.patch.stringChoice?chooseStrings(heldTrack,match.patch.stringChoice.to):
      applyMatch(heldTrack,match.patch);
    if(match.rows.length)renders++;
    const clip=!match.rows.length ? example.before : await render({...example.session,tracks:[t]},
      trials,limit,'Checking '+example.label,example.seconds);
    signal.throwIfAborted();
    match.auditions!.push({reference:held.originalReference,before:example.before,after:clip});
    match.diagnostics!.examples.push(entry(example.label,true,held.baseline,held.measure(clip)));
  }
  for(const match of finalists){
    match.trials=trials;
    Object.assign(match.diagnostics!,{...(stringTests.length&&{stringTests,recordingLift,referenceReleaseDb:recordingLift?.db}),branches:branches.length?branches:undefined,onsetRejected,onsetTrades,onsetReasons:{...onsetReasons},onsetFrontier,renders,coordinated,attemptedLimits:{...attempts}});
  }
  return winner;
}
export function clearNoteAdjustments(track: Track, selection: readonly string[]): Track {
  const ids = new Set(selection);
  return {...track,notes:track.notes.map(n=>{
    if ((!n.noteColour && !n.contour && !n.excitation && !n.fingerprint) || n.protected || !ids.has(n.id)) return n;
    const next = {...n};
    delete next.noteColour;
    delete next.contour;
    delete next.excitation;
    delete next.fingerprint;
    return next;
  })};
}
