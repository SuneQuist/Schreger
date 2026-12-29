import { clamp, type Note, type Project, type Track } from '../core/project';
import { TempoMap } from '../core/tempo';
import { noteName } from '../core/instruments';
import { colour, type Clip, type Colour } from './reference';
import { compareMatch, describeMatch, type MatchWindow } from './match-distance';

import { matchFields, adjustField, isLocked, type MatchDepth, type MatchScope, type MatchField } from './match-fields';
import { compareWave, type WaveComparison } from './match-wave';
export type { MatchScope } from './match-fields';
type Target = { note?: Note; start: number; window: number; base: Colour; initial: Colour };
type Segment = MatchWindow & { notes: Note[] };
type Change = { label: string; panel:string; unit?:string; from: number; to: number };
export type MatchRow = { name: string; start?: number; changes: Change[] };
export type MatchPatch = {
  profile: string;
  instrument?: Colour;
  // Keys are original piano-roll IDs, never indexes into the trimmed excerpt.
  notes: Map<string, Colour>;
};
export type MatchResult = {
  patch: MatchPatch;
  rows: MatchRow[];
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
      if (note.protected || (note.noteColour && note.noteColour.profile !== profile.id)) continue;
      const base:Colour={}, initial:Colour={};
      for (const f of local) {
        base[f.id]=f.noteBase?.(note) ?? f.value;
        initial[f.id]=clamp(base[f.id]+(note.noteColour?.offsets[f.id]??0),f.min,f.max);
      }
      result.push({note,start:tempo.secondsAt(note.start),window,base,initial});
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
    const offsets = {...note?.noteColour?.offsets};
    let changed = false;
    for (const [id,value] of Object.entries(values[i])) {
      if (value === initial[id]) continue;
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
  if (!patch.notes.size) return track;
  return {...track,notes:track.notes.map(n=>{
    const offsets=patch.notes.get(n.id);
    if (!offsets || n.protected) return n;
    const next={...n};
    if (Object.keys(offsets).length) next.noteColour={profile:patch.profile,offsets};
    else delete next.noteColour;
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
  const improves=(a:number,b:number)=>a < b - (depth==='quick'? Math.max(.0005,b*.005) : Math.max(.00008,b*.0008));
  function measure(clip:Clip,features:ReturnType<typeof describeMatch>) {
    const tone=compareMatch(target,features);
    const wave=deep ? compareWave(reference,clip) : undefined;
    const error=wave ? deepError(tone.error,wave) : tone.error;
    const perWindow=wave && independent ? tone.perWindow.map((v,i)=>
      deepError(v,compareWave(portion(reference,segments[i]),portion(clip,segments[i])))) : tone.perWindow;
    return {clip,error,perWindow,wave,tone:tone.error};
  }
  const baseline=measure(before,initial);
  const waveBefore=baseline.wave??compareWave(reference,before);
  let best={values:items.map(item=>item.initial),...baseline};
  let trials=0;
  const first=matchFields(source,'quick',scope,modelOnly).filter(f=>!isLocked(f,locked));
  const others=fields.filter(f=>!first.some(q=>q.id===f.id));
  const steps=profile.fields.length===1 ? [.38,.16,.06,.02] : [.32,.12,.04];
  const refine=depth==='quick'?0:Math.min(fields.length,deep?10:6);
  const limit=(steps.length*first.length+others.length+2*refine)*(independent?3:2);
  const same=(a:Colour[], b:Colour[], id:string)=>a.every((v,i)=>v[id]===b[i][id]);
  const result=():MatchResult=>({
    patch:patchFor(profile.id,items,best.values), rows:report(fields,items,best.values),
    initialError:baseline.error, error:best.error, trials, groups:segments.length,
    initialTone:baseline.tone,tone:best.tone,waveBefore,waveAfter:best.wave??(best.clip===before?waveBefore:compareWave(reference,best.clip)),
    clip:best.clip
  });
  const gains=new Map<MatchField,number>();
  async function probe(field:MatchField,step:number) {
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
      await evaluate(current.values.map(v=>v[id]===undefined?v:{...v,[id]:adjustField(field,v[id],sign*step)}));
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
  for (const field of others) await probe(field,coarse(field));
  // Limit fine passes to controls with a verified effect on this recording.
  const ranked=[...gains.keys()].sort((a,b)=>gains.get(b)!-gains.get(a)!).slice(0,refine);
  for (const scale of [.36,.12]) for (const field of ranked) await probe(field,coarse(field)*scale);
  signal.throwIfAborted();
  return result();
}
export function clearNoteAdjustments(track: Track, selection: readonly string[]): Track {
  const ids = new Set(selection);
  return {...track,notes:track.notes.map(n=>{
    if (!n.noteColour || n.protected || !ids.has(n.id)) return n;
    const next = {...n};
    delete next.noteColour;
    return next;
  })};
}
