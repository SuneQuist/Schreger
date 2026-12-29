import { modeProposals } from './mode-fit';
import { losesStrike, developmentKeys, developmentMoves, followTowards, attackSimilarity } from './attack-fit';
import { masterDelayFrames } from './stage-trace';
import type { MotionReport } from './attack-motion';
import { fineEdges } from './rc37-phase';
import { detailMoves, hasDetailEvidence } from './detail-fit';
import { jointProposals, JOINT_LIMIT, type RingErrors } from './rc37-joint';
import { effectiveWeights, isInsert, regularization, searchFields, type MatchStrategy } from './match-policy';
import { spectrumEdges } from './match-spectrum';
import { motionField, motionHints, sharedMotion, type MotionHints } from './harmonic-motion';
import { readExcitation, type ExcitationKey, type Fingerprint } from '../core/fingerprint';
import { captureTargets, printPatch, type Prints } from './match-character';
import { describeObjectives, compareObjectives, defaultPriorities, motionKeys, objectiveKeys, type Priorities } from './match-objectives';
import { readContour } from '../core/contour';
import { clamp, type Note, type Project, type Track } from '../core/project';
import { TempoMap } from '../core/tempo';
import { noteName } from '../core/instruments';
import { analyse, colour, type Clip, type Colour } from './reference';
import { compareMatch, describeMatch, type MatchWindow } from './match-distance';

import { matchFields, adjustField, isLocked, type MatchDepth, type MatchScope, type MatchField } from './match-fields';
import { compareWave, type WaveComparison } from './match-wave';
export type { MatchScope } from './match-fields';
type Target = { print?: Fingerprint; note?: Note; start: number; window: number; base: Colour; initial: Colour };
type Segment = MatchWindow & { drum?:boolean; release?:number; notes: Note[] };
type Change = { label: string; panel:string; unit?:string; from: number; to: number };
export type MatchRow = { name: string; start?: number; changes: Change[] };
export type MatchPatch = {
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
  if (colour(track).id !== patch.profile) throw Error('The instrument has changed. Match it again.');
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

interface MatchOptions {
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
  onImprovement?: (result: MatchResult) => void;
  render: (trial: Project, index: number, limit: number, label: string, seconds?:number) => Promise<Clip>;
}

function portion(clip:Clip,{start,end}:MatchWindow):Clip {
  const i=Math.round(start*clip.rate), j=Math.round(end*clip.rate);
  return {rate:clip.rate,left:clip.left.subarray(i,j),right:clip.right.subarray(i,j)};
}

// Each recording has its own pitch reliability, alignment and spectral
// windows. Validation recordings never enter the search or residual fitting.
function scorer(example:Example,deep:boolean,priorities:Priorities,live:boolean,independent=false) {
  const {reference,before,seconds,session}=example;
  const segments=matchSegments(session,seconds);
  const target=describeMatch(reference,segments), initial=describeMatch(before,segments);
  const audible=target.features.map((f,i)=>f.rms > target.loudest*.001 && initial.features[i].rms > initial.loudest*.001);
  if (!audible.some(Boolean)) throw Error('Align the reference with the first audible note before matching.');
  const ref=deep?describeObjectives(reference,segments):undefined;
  const confidence=ref ? analyse(reference).confidence : 0;
  const weights=effectiveWeights(priorities,live,confidence);
  // Freeze evidence and processing latency at the baseline. Validation
  // takes have independent masks and never contribute to the proposals.
  let required:MotionReport['errors']|undefined;
  let requiredRing:MotionReport['ringing'];
  const delay=masterDelayFrames(before.rate,session.mixEffects?.processing);
  function measure(clip:Clip) {
    const features=clip===before?initial:describeMatch(clip,segments);
    const tone=compareMatch(target,features);
    const wave=deep ? compareWave(reference,clip) : undefined;
    const perWave=wave && independent ? segments.map(s=>compareWave(portion(reference,s),portion(clip,s))) : undefined;
    const description=deep ? describeObjectives(clip,segments) : undefined;
    const compare=()=>ref && description && compareObjectives(ref,description,weights,wave,perWave,delay,required,requiredRing);
    let measured=compare();
    if(clip===before && measured && !required){
      required=measured.motion?.errors;
      requiredRing=measured.motion?.ringing;
      let changed=false;
      for(const k of motionKeys)if(weights[k] && required?.[k]==null) {
        weights[k]=0;
        changed=true;
      }
      if(changed)measured=compare();
    }
    const scored=!deep || objectiveKeys.some(k=>weights[k]>0);
    return {scored,error:measured?.error??tone.error, perWindow:measured?.perWindow??tone.perWindow,
      motion:measured?.motion,latencyMs:measured?.latencyMs,correctedMs:measured?.correctedMs,
      components:measured?.components,phases:measured?.phases, wave,tone:tone.error, confidence,weights,
      silent:features.loudest<=1e-6, spectrum:description?.spectrum.features, target:ref?.spectrum.features,
      resolved:ref?.features.map(f=>f.pitches.length>0)};
  }
  return {example,segments,audible,measure,baseline:measure(before)};
}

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
  const {session,seconds,scope,depth='quick',reference,before,signal,render,locked=[],modelOnly=false} = options;
  signal.throwIfAborted();
  const track=session.tracks[0], source=options.original??track, profile=colour(track);
  const deep=depth==='deep';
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
  const main=scorer({label:'Main reference',reference,before,session,seconds},deep,priorities,live,scope!=='instrument'&&track.notes.length>1);
  const {segments,audible}=main;
  const training=[main,...examples.filter(e=>!e.validation).map(e=>scorer(e,true,priorities,live))];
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
  const validation=examples.filter(t=>t.validation).map(t=>scorer(t,true,priorities,live));

  const items=targets(session,fields,scope,segments,audible);
  const independent=scope!=='instrument' && segments.length>1;
  const improves=(a:number,b:number)=>a < b - (depth==='quick'? Math.max(.0005,b*.005) : Math.max(.00008,b*.0008));
  const attempts:Record<string,number>={};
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
  let trials=0,coordinated=0,renders=0,onsetRejected=0;
  const first=matchFields(source,'quick',scope,modelOnly).filter(f=>fields.some(g=>g.id===f.id));
  const excitation=fields.filter(f=>f.panel==='Excitation');
  const resonance=fields.filter(f=>f.panel==='Fingerprint');
  const motion=fields.filter(f=>motionField.test(f.id));
  const remaining=fields.filter(f=>!motionField.test(f.id)&&!excitation.includes(f)&&!resonance.includes(f)&&!first.some(q=>q.id===f.id));
  const inserts=deep ? remaining.filter(isInsert) : [];
  const others=remaining.filter(f=>!inserts.includes(f));
  const detail=others.filter(f=>/^contour\.(h2Body|h2Late|h2Time|impactTrim|impactAir|attackPresence|ridgeGain|ridgeRatio|peakGain|peakRatio|ringFocus|ringRatio|ringSpread)$/.test(f.id));
  const modes=others.filter(f=>/^contour\.(modeRatio|lateRatio|lateTune|ringMotion|(main|partner)(Tune|Level|Decay|Late))$/.test(f.id));
  const development=others.filter(f=>developmentKeys.some(k=>f.id==='contour.'+k));
  const following=resonance.filter(f=>f.id.startsWith('fingerprint.follow'));
  const trims=deep ? others.filter(f=>/^contour\.(sampleAttack|sampleSustain|modelAttack|modelSustain|ring|air)$/.test(f.id)) : [];
  const steps=profile.fields.length===1 ? [.38,.16,.06,.02] : [.32,.12,.04];
  const refine=depth==='quick'?0:Math.min(fields.length,deep?(strategy==="closest"?16:10):6);
  const extra=excitation.length+resonance.length;
  const limit=(steps.length*first.length+remaining.length+trims.length+4*refine+(deep?5:0)+motion.length+2*Math.min(6,motion.length)+
    (extra ? extra+15+Math.min(8,extra)*2 : 0))*(independent?3:2)+(deep?2*JOINT_LIMIT:0)+(detail.length?12:0)+(development.length?9:0)+(modes.length?10:0)+following.length*3;
  const same=(a:Colour[], b:Colour[], id:string)=>a.every((v,i)=>v[id]===b[i][id]);
  const result=(choice=best):MatchResult=>({
    patch:patchFor(profile.id,items,choice.values), rows:report(fields,items,choice.values),
    initialComponents:baseline.components,components:choice.components,
    initialError:baseline.error, error:choice.error, trials, groups:segments.length,
    initialTone:baseline.tone,tone:choice.tone,waveBefore,waveAfter:choice.wave??(choice.clip===before?waveBefore:compareWave(reference,choice.clip)),
    auditions:deep?training.map((t,i)=>({reference:t.example.reference,before:t.example.before,after:choice.clips[i]})):undefined,
    diagnostics:deep?{onsetRejected,coordinated,renders,algorithm:'Schreger 1.0.0-rc.40 Deep',strategy,live,scope,naturalness,guard,priorities,
      before:baseline.raw,after:choice.raw,initialCost:baseline.cost,cost:choice.cost,profile:profile.id,
      edges:spectrumEdges,seed:session.seed,locked:[...locked],attemptedLimits:{...attempts},
      settings:items.map((item,i)=>({start:item.start,id:item.note?.id,from:{...item.initial},to:{...choice.values[i]}})),
      examples:training.map((t,i)=>entry(t.example.label,false,t.baseline,choice.scores[i]))}:undefined,
    clip:choice.clip
  });
  type Candidate=typeof best;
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
  async function evaluateTrial(values:Colour[],name:string,origin:Candidate,changed:MatchField[]){
    signal.throwIfAborted();
    const patch=patchFor(profile.id,items,values);
    const trial=applyMatch(track,patch);
    const clips:Clip[]=[],scores:ReadingScore[]=[];
    trials++;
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
      // This guard is per training take, and runs before ranking or
      // retaining alternatives. Check-only recordings never veto a fit.
      if(deep&&!live&&job.baseline.weights.contactWave>0&&losesStrike(job.baseline.motion,value.motion)){
        onsetRejected++;
        return;
      }
      clips.push(clip);
      scores.push(value);
    }
    const candidate=aggregate(values,trial,clips,scores);
    // A regularizer alone cannot justify a worse fit. Optional guard
    // bounds each training take relative to its own starting spectrum.
    if(deep && guard && scores.some((v,i)=>v.components!.balance>training[i].baseline.components!.balance+.002))return;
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
      coordinated++;
      const c=await evaluateTrial(trial.values,trial.label,origin,coordinatedFields);
      if(!c||c.raw>=best.raw||!improves(c.error,best.error))continue;
      const changed=coordinatedFields.filter(f=>!same(origin.values,c.values,f.id));
      for(const f of changed)gains.set(f,(gains.get(f)??0)+(best.error-c.error)/changed.length);
      best=c;
      options.onImprovement?.(result());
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
        coordinated++;
        const trial=await evaluateTrial(values,group==='late'?'Late resonance':'String modes',start,changed);
        if(!trial||trial.raw>=best.raw||!improves(trial.error,best.error))continue;
        for(const f of changed)gains.set(f,(gains.get(f)??0)+(best.error-trial.error)/changed.length);
        best=trial;
        options.onImprovement?.(result());
      }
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
      coordinated++;
      const trial=await evaluateTrial(values,'Attack development · '+group,origin,[...changed]);
      if(!trial||trial.raw>=best.raw||!improves(trial.error,best.error))continue;
      for(const f of changed)gains.set(f,(gains.get(f)??0)+(best.error-trial.error)/changed.size);
      best=trial;
      options.onImprovement?.(result());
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
        coordinated++;
        const trial=await evaluateTrial(rows,field.label+' · measured peak',origin,[field]);
        if(!trial||trial.raw>=best.raw||!improves(trial.error,best.error))continue;
        gains.set(field,(gains.get(field)??0)+best.error-trial.error);
        best=trial;
        options.onImprovement?.(result());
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
        coordinated++;
        const trial=await evaluateTrial(values,'Note detail · '+group,initial,[...changed]);
        if(!trial||trial.raw>=best.raw||!improves(trial.error,best.error))continue;
        for(const f of changed)gains.set(f,(gains.get(f)??0)+(best.error-trial.error)/changed.size);
        best=trial;
        options.onImprovement?.(result());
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
      options.onImprovement?.(result());
    }
  }

  for (const step of steps) for (const field of first) await probe(field,step);
  await fitModes();
  await fitDevelopment();
  await fitRing(1);
  await fitDetail();
  for (const field of others) {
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
    for(const f of suggested) await probe(f,1,false,hints);
    const winners=suggested.filter(f=>gains.has(f))
      .sort((a,b)=>gains.get(b)!-gains.get(a)!).slice(0,6);
    // A close starting match can reject every coarse change. Spend the
    // same bounded refinement budget on the strongest remaining partials.
    const fine=winners.length?winners:suggested.slice(0,6);
    for(const scale of (winners.length?[.45,.16]:[.30,.10]))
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
  if(deep && (inserts.length || extra || motion.length)) {
    const joint=[...gains.keys()].sort((a,b)=>gains.get(b)!-gains.get(a)!).slice(0,refine);
    for(const scale of [.3,.1])for(const field of joint)await probe(field,coarse(field)*scale);
  }
  signal.throwIfAborted();
  const winner=result();
  if(!deep)return winner;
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
    winner.alternatives.push({label,result:match});
  }
  // Score unseen takes only after the shortlist is fixed. Never sort,
  // reject or optimize using the validation recordings.
  for(const match of finalists)for(const held of validation){
    signal.throwIfAborted();
    const {example}=held;
    const t=applyMatch(example.session.tracks[0],match.patch);
    if(match.rows.length)renders++;
    const clip=!match.rows.length ? example.before : await render({...example.session,tracks:[t]},
      trials,limit,'Checking '+example.label,example.seconds);
    signal.throwIfAborted();
    match.auditions!.push({reference:example.reference,before:example.before,after:clip});
    match.diagnostics!.examples.push(entry(example.label,true,held.baseline,held.measure(clip)));
  }
  for(const match of finalists){
    match.trials=trials;
    Object.assign(match.diagnostics!,{onsetRejected,renders,coordinated,attemptedLimits:{...attempts}});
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
