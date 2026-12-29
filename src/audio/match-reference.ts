import { clamp, type Note, type Project, type Track } from '../core/project';
import { activeImpact } from '../core/modelling';
import { impactFor } from '../core/struck';
import { TempoMap } from '../core/tempo';
import { noteName } from '../core/instruments';
import { applyColour, colour, type Clip, type Colour } from './reference';
import { compareMatch, describeMatch, type MatchWindow } from './match-distance';

export type MatchScope = 'notes' | 'instrument';
type Knob = ReturnType<typeof colour>['fields'][number];
type Target = { note?: Note; start: number; window: number; base: Colour; initial: Colour };
type Segment = MatchWindow & { notes: Note[] };
type Change = { label: string; from: number; to: number };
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

function targets(track: Track, scope: MatchScope, segments: Segment[], audible: boolean[]): Target[] {
  const profile = colour(track);
  const base = Object.fromEntries(profile.fields.map(f=>[f.id,f.value]));
  if (!profile.fields.length) throw Error('Tone is automated. Matching leaves that curve unchanged.');
  if (scope === 'instrument') return [{start:0,window:0,base,initial:base}];
  const hit = activeImpact(track);
  const result: Target[] = [];
  for (const [window,segment] of segments.entries()) {
    if (!audible[window]) continue;
    for (const note of segment.notes) {
      // Preserve locked performances and dormant edits belonging to another model.
      if (note.protected || (note.noteColour && note.noteColour.profile !== profile.id)) continue;
      const actual = {...base};
      if (hit && profile.id.endsWith(':impact')) {
        const {hardness,damping} = impactFor(hit,note.key);
        Object.assign(actual,{hardness,damping});
      }
      const initial: Colour = {};
      for (const {id} of profile.fields) initial[id] = clamp(actual[id]+(note.noteColour?.offsets[id]??0),0,100);
      result.push({note,start:segment.start,window,base:actual,initial});
    }
  }
  if (!result.length) throw Error('No matching attacks. Check the trim, protected notes and existing adjustments for other models.');
  return result;
}

function patchFor(profile: string, items: Target[], values: Colour[]): MatchPatch {
  const notes = new Map<string,Colour>();
  if (!items[0].note) return {profile, instrument:values[0], notes};
  items.forEach(({note,initial,base},i)=>{
    const offsets = {...note!.noteColour?.offsets};
    let changed = false;
    for (const [id,value] of Object.entries(values[i])) {
      if (value === initial[id]) continue;
      changed = true;
      if (value === base[id]) delete offsets[id];
      else offsets[id] = value-base[id];
    }
    if (changed) notes.set(note!.id,offsets);
  });
  return {profile,notes};
}

export function applyMatch(track: Track, patch: MatchPatch): Track {
  if (colour(track).id !== patch.profile) throw Error('The instrument has changed. Match it again.');
  if (patch.instrument) return applyColour(track,patch.instrument);
  return {...track,notes:track.notes.map(n=>{
    const offsets = patch.notes.get(n.id);
    if (!offsets || n.protected) return n;
    const next = {...n};
    if (Object.keys(offsets).length) next.noteColour = {profile:patch.profile,offsets};
    else delete next.noteColour;
    return next;
  })};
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

function report(fields: Knob[], items: Target[], values: Colour[]): MatchRow[] {
  return items.flatMap(({note,initial,start},i)=>{
    const changes = fields.filter(f=>initial[f.id] !== values[i][f.id])
      .map(f=>({label:f.label,from:initial[f.id],to:values[i][f.id]}));
    return changes.length ? [{name:note ? noteName(note.key) : 'Whole instrument', start:note ? start : undefined,changes}] : [];
  });
}

interface MatchOptions {
  session: Project;
  seconds: number;
  scope: MatchScope;
  reference: Clip;
  before: Clip;
  signal: AbortSignal;
  onImprovement?: (result: MatchResult) => void;
  render: (trial: Project, index: number, limit: number, label: string) => Promise<Clip>;
}

const improves = (next: number, current: number) => next < current - Math.max(.0005, current * .005);

// Deterministic coordinate search. Each trial is a full phrase rendered by the
// normal engine. Test both directions together across attacks. Verify mixed
// decisions in context because tails, legato and insert dynamics cross boundaries.
export async function matchReference(options: MatchOptions): Promise<MatchResult> {
  const {session,seconds,scope,reference,before,signal,render} = options;
  signal.throwIfAborted();
  const track = session.tracks[0], profile = colour(track);
  const segments = matchSegments(session,seconds);
  const target = describeMatch(reference,segments);
  const initial = describeMatch(before,segments);
  const audible = target.features.map((f,i)=>f.rms > target.loudest*.001 && initial.features[i].rms > initial.loudest*.001);
  if (!audible.some(Boolean)) throw Error('Align the reference with the first audible note before matching.');
  const items = targets(track,scope,segments,audible);

  const baseline = compareMatch(target,initial);
  let best = {values:items.map(item=>item.initial), clip:before, ...baseline};
  let trials = 0;
  const independent = scope==='notes' && segments.length>1;
  const steps = profile.fields.length === 1 ? [38,16,6,2] : [32,12,4];
  const limit = steps.length * profile.fields.length * (independent ? 3 : 2);
  const same = (a:Colour[], b:Colour[], id:string) => a.every((v,i)=>v[id]===b[i][id]);
  const result = ():MatchResult => ({
    patch:patchFor(profile.id,items,best.values), rows:report(profile.fields,items,best.values),
    initialError:baseline.error, error:best.error, trials, groups:segments.length,
    clip:best.clip
  });

  for (const step of steps) {
    for (const field of profile.fields) {
      signal.throwIfAborted();
      if (best.error < .005) break;
      const {id} = field, current = best;
      const candidates = [current];
      const evaluate = async (values:Colour[]) => {
        if (candidates.some(c=>same(c.values,values,id))) return;
        signal.throwIfAborted();
        const trial = applyMatch(track,patchFor(profile.id,items,values));
        const clip = await render({...session,tracks:[trial]},++trials,limit,field.label);
        signal.throwIfAborted();
        const features = describeMatch(clip,segments);
        if (features.loudest <= 1e-6) return;
        const score = compareMatch(target,features);
        if (Number.isFinite(score.error)) candidates.push({values,clip,...score});
      };
      for (const sign of [-1,1]) {
        await evaluate(current.values.map(v=>({...v,[id]:clamp(v[id]+sign*step,0,100)})));
      }
      let winner;
      if (independent) {
        const winners = segments.map((_,w)=>candidates.reduce((a,b)=>
          improves(b.perWindow[w],a.perWindow[w]) ? b : a));
        const merged = items.map((item,i)=>winners[item.window].values[i]);
        await evaluate(merged);
        // A better average alone must not replace an unchanged window's knobs.
        winner = candidates.find(c=>same(c.values,merged,id)) ?? current;
      } else {
        winner = candidates.reduce((a,b)=>a.error<=b.error?a:b);
      }
      if (improves(winner.error,best.error)) {
        best = winner;
        options.onImprovement?.(result());
      }
    }
  }
  signal.throwIfAborted();
  return result();
}
