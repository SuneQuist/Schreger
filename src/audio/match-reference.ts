import { motionField, motionHints, sharedMotion, type MotionHints } from './harmonic-motion';
import { readExcitation, type ExcitationKey, type Fingerprint } from '../core/fingerprint';
import { captureTargets, printPatch, type Prints } from './match-character';
import { describeObjectives, compareObjectives, defaultPriorities, objectiveKeys, type Priorities } from './match-objectives';
import { readContour } from '../core/contour';
import { clamp, type Note, type Project, type Track } from '../core/project';
import { TempoMap } from '../core/tempo';
import { noteName } from '../core/instruments';
import { colour, type Clip, type Colour } from './reference';
import { compareMatch, describeMatch, type MatchWindow } from './match-distance';

import { matchFields, adjustField, isLocked, type MatchDepth, type MatchScope, type MatchField } from './match-fields';
import { compareWave, type WaveComparison } from './match-wave';
export type { MatchScope } from './match-fields';
type Target = { print?: Fingerprint; note?: Note; start: number; window: number; base: Colour; initial: Colour };
type Segment = MatchWindow & { notes: Note[] };
type Change = { label: string; panel:string; unit?:string; from: number; to: number };
export type MatchRow = { name: string; start?: number; changes: Change[] };
export type MatchPatch = {
  profile: string;
  instrument?: Colour;
  prints?: Prints;
  // Keys are original piano-roll IDs, never indexes into the trimmed excerpt.
  notes: Map<string, Colour>;
};
export type MatchResult = {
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
  if (groups.length <= 24) return groups;
  return Array.from({length:24}, (_,i) => {
    const span = groups.slice(Math.floor(i*groups.length/24), Math.floor((i+1)*groups.length/24));
    return {start:span[0].start, end:span.at(-1)!.end, notes:span.flatMap(s=>s.notes)};
  });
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
  modelOnly?: boolean;
  locked?: readonly string[];
  reference: Clip;
  before: Clip;
  signal: AbortSignal;
  onImprovement?: (result: MatchResult) => void;
  render: (trial: Project, index: number, limit: number, label: string) => Promise<Clip>;
}

function portion(clip:Clip,{start,end}:MatchWindow):Clip {
  const i=Math.round(start*clip.rate), j=Math.round(end*clip.rate);
  return {rate:clip.rate,left:clip.left.subarray(i,j),right:clip.right.subarray(i,j)};
}

// Give the spectrum and dynamics the most weight. A polarity reversal is
// reported but does not disqualify an otherwise good instrument sound.
function deepError(tone:number,w:WaveComparison) {
  return .55*tone + .18*w.envelopeError + .27*(1-Math.abs(w.correlation));
}

function coarse(f:MatchField) {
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
  const allowed=matchFields(source,depth,scope,modelOnly);
  if (!allowed.length) throw Error('No controls available. Any automated settings are left unchanged.');
  const fields=allowed.filter(f=>!isLocked(f,locked));
  if (!fields.length) throw Error('Unlock a knob or panel before matching.');
  const segments=matchSegments(session,seconds);
  const target=describeMatch(reference,segments), initial=describeMatch(before,segments);
  const audible=target.features.map((f,i)=>f.rms > target.loudest*.001 && initial.features[i].rms > initial.loudest*.001);
  if (!audible.some(Boolean)) throw Error('Align the reference with the first audible note before matching.');
  const items=targets(session,fields,scope,segments,audible);
  const independent=scope!=='instrument' && segments.length>1;
  const deep=depth==='deep';
  const objectives=deep ? describeObjectives(reference,segments) : undefined;
  const priorities={...defaultPriorities,...options.priorities};
  const weights=objectiveKeys.map(k=>Number.isFinite(priorities[k])?clamp(priorities[k],0,100):0);
  if (deep && !weights.some(v=>Number.isFinite(v)&&v>0)) throw Error('Raise at least one matching priority.');
  // At equal priorities retain the broad timbre score as a guard. As the
  // listener isolates one objective this fades out, so a zero means zero.
  const balance=.42*clamp(Math.min(...weights)/Math.max(1,...weights),0,1);
  const improves=(a:number,b:number)=>a < b - (depth==='quick'? Math.max(.0005,b*.005) : Math.max(.00008,b*.0008));
  function measure(clip:Clip,features:ReturnType<typeof describeMatch>) {
    const tone=compareMatch(target,features);
    const wave=deep ? compareWave(reference,clip) : undefined;
    const perWave=wave && independent ? segments.map(s=>compareWave(portion(reference,s),portion(clip,s))) : undefined;
    const measured=objectives && compareObjectives(objectives,describeObjectives(clip,segments),priorities,wave,perWave);
    const weighted=(broad:number,focus:number)=>balance*broad+(1-balance)*focus;
    const error=wave && measured ? weighted(deepError(tone.error,wave),measured.error) : tone.error;
    const perWindow=perWave && measured ? tone.perWindow.map((v,i)=>
      weighted(deepError(v,perWave[i]),measured.perWindow[i])) : tone.perWindow;
    return {clip,error,perWindow,wave,tone:tone.error,components:measured?.components};
  }
  const baseline=measure(before,initial);
  const waveBefore=baseline.wave??compareWave(reference,before);
  let best={values:items.map(item=>item.initial),...baseline};
  let trials=0;
  const first=matchFields(source,'quick',scope,modelOnly).filter(f=>!isLocked(f,locked));
  const excitation=fields.filter(f=>f.panel==='Excitation');
  const resonance=fields.filter(f=>f.panel==='Fingerprint');
  const motion=fields.filter(f=>motionField.test(f.id));
  const others=fields.filter(f=>!motionField.test(f.id)&&!excitation.includes(f)&&!resonance.includes(f)&&!first.some(q=>q.id===f.id));
  const steps=profile.fields.length===1 ? [.38,.16,.06,.02] : [.32,.12,.04];
  const refine=depth==='quick'?0:Math.min(fields.length,deep?10:6);
  const extra=excitation.length+resonance.length;
  const limit=(steps.length*first.length+others.length+2*refine+motion.length+2*Math.min(6,motion.length)+
    (extra ? extra+15+Math.min(8,extra)*2 : 0))*(independent?3:2);
  const same=(a:Colour[], b:Colour[], id:string)=>a.every((v,i)=>v[id]===b[i][id]);
  const result=():MatchResult=>({
    patch:patchFor(profile.id,items,best.values), rows:report(fields,items,best.values),
    initialComponents:baseline.components,components:best.components,
    initialError:baseline.error, error:best.error, trials, groups:segments.length,
    initialTone:baseline.tone,tone:best.tone,waveBefore,waveAfter:best.wave??(best.clip===before?waveBefore:compareWave(reference,best.clip)),
    clip:best.clip
  });
  const gains=new Map<MatchField,number>();
  async function probe(field:MatchField,step:number,activateBand=false,hints?:MotionHints[]) {
    signal.throwIfAborted();
    if (best.error < (deep ? .0005 : .005)) return;
    const {id}=field,current=best;
    const candidates=[current];
    const evaluate=async(values:Colour[])=>{
      if (candidates.some(c=>same(c.values,values,id))) return;
      signal.throwIfAborted();
      const trial=applyMatch(track,patchFor(profile.id,items,values));
      const clip=await render({...session,tracks:[trial]},++trials,limit,field.label);
      signal.throwIfAborted();
      const features=describeMatch(clip,segments);
      if (features.loudest <= 1e-6) return;
      const score=measure(clip,features);
      if (Number.isFinite(score.error)) candidates.push({values,...score});
    };
    for (const sign of [-1,1]) {
      await evaluate(current.values.map((v,i)=>{
        if (v[id]===undefined) return v;
        const size=hints ? (hints[i].get(id)?.step??0)*step/(field.max-field.min) : step;
        if(!size) return v;
        const next={...v,[id]:adjustField(field,v[id],sign*size)};
        if (activateBand && !v['fingerprint.blend'] && next[id]!==v[id]) next['fingerprint.blend']=55;
        return next;
      }));
    }
    let winner;
    if (independent && field.note) {
      const winners=segments.map((_,w)=>candidates.reduce((a,b)=>improves(b.perWindow[w],a.perWindow[w])?b:a));
      const merged=items.map((item,i)=>winners[item.window].values[i]);
      await evaluate(merged);
      winner=candidates.find(c=>same(c.values,merged,id))??current;
    } else winner=candidates.reduce((a,b)=>a.error<=b.error?a:b);
    if (improves(winner.error,best.error)) {
      gains.set(field,(gains.get(field)??0)+best.error-winner.error);
      best=winner;
      options.onImprovement?.(result());
    }
  }

  for (const step of steps) for (const field of first) await probe(field,step);
  for (const field of others) {
    // Time constants have no audible effect on a flat contour.
    if (/^contour\.(fast|slow|transition)$/.test(field.id)) {
      const depends=field.id==='contour.fast'?['strike']:['ring','air'];
      if (!track.notes.some(n=>n.contour) && !track.contour &&
        !best.values.some(v=>depends.some(k=>v['contour.'+k]))) continue;
    }
    await probe(field,coarse(field));
  }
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
      captureTargets(track,items,best.values,resonance,segments,audible,reference,best.clip,portion);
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
      if(!audible[i] || s.notes.length!==1) return new Map();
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
  signal.throwIfAborted();
  return result();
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
