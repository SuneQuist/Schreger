// Explicit, selection-only audition. Nothing here runs when interpreting a
// normal project. Suggestions contain values, never live references to notes.
import { activeStroke } from '../audio/articulation';
import { previewAttacks, sampled, sameAttack, sameOnset, type PreviewAttacks } from './preview-attacks';
import { type Articulation } from './articulation';
import { interpretBass } from './auto-performance';
import { keptGesture } from './kept-gesture';
import { familyOf, modelTuning } from './modelling';
import { DEFAULT_NOTE_VELOCITY, PPQ, type Note, type Project, type Track } from './project';
import { TempoMap } from './tempo';

export type SlapMode = 'follow' | 'thumb' | 'connect';
type Anchor = Pick<Note, 'id' | 'start' | 'key' | 'duration' | 'velocity'>;

export interface SlapSuggestion {
  /** The target ID approves a whole link or a single attack. */
  readonly id: string;
  readonly from: Articulation;
  readonly to: 'slap' | 'hammer' | 'pull';
  readonly reason: string;
  /** A verified combination that works when this Connect choice alone does not. */
  readonly requires?: readonly string[];
  /** Grid tick of the pop that opened a Follow window. */
  readonly followStart?: number;
  readonly sourceId?: string;
  readonly sourceFrom?: Articulation;
  readonly sourceTo?: 'slap' | 'pop';
  readonly oldDuration?: number;
  readonly newDuration?: number;
  readonly string?: number;
  readonly target: Anchor;
  readonly launch?: Anchor;
}

export interface SlapPreview {
  readonly mode: SlapMode;
  readonly trackId: string;
  readonly selection: readonly string[];
  readonly suggestions: readonly SlapSuggestion[];
  readonly reason?: string;
  readonly context: string;
}

const step = PPQ / 8;
const tick = (n: Note) => Math.round(n.start / step) * step;
function anchor({ id, start, key, duration, velocity }: Note): Anchor {
  return { id, start, key, duration, velocity };
}

function context(t: Track, p: Project) {
  return JSON.stringify([t.id, t.instrument, t.modelling, t.articulation, t.autoPerformance, t.variation,
    t.sound.repetition, t.sections, t.feel, t.musician, p.seed, p.bpm, p.timeSignature, p.tempoChanges, p.meterChanges, p.ensemble]);
}

function excluded(t: Track, mode: SlapMode) {
  if (t.instrument.isDrum || familyOf(t) !== 'bass') return 'Select a bass guitar track.';
  if (t.variation || t.sound.repetition.voices !== 1)
    return 'Play as slap needs a single preset and one repetition voice.';
  if (t.articulation && (!t.articulation.enabled || !t.articulation.blend))
    return 'Enable the bass model and raise its blend to hear the preview.';
  if (mode !== 'thumb' && (!t.autoPerformance?.enabled || t.autoPerformance.style !== 'funk' || !t.autoPerformance.rhythm))
    return 'Try Thumb, or enable Funk with rhythmic inference for this take.';
}

function plain(n: Note) {
  return n.velocity > 0 && !n.actions && !n.articulation && !n.fingering && !n.protected &&
    !n.autoHold && !n.autoKept && !n.notation && !n.noteColour && !n.contour && !n.excitation && !n.fingerprint;
}

function click(n: Note) {
  // A manually set velocity can equal the editor default. Older projects
  // have no provenance. Never quantize the velocity that goes to playback.
  const neutral = n.entryVelocity === 'default' ||
    (n.entryVelocity === undefined && n.velocity === DEFAULT_NOTE_VELOCITY);
  return neutral && Math.abs(n.duration - step) <= 1 && Math.abs(tick(n) - n.start) <= 1;
}

// Do not displace a ringing, chordal or overlapping voice. Include unselected
// notes in the timeline so selection holes cannot create spurious links.
function timeline(track: Track, tempo: TempoMap) {
  const notes = track.notes.filter(n => n.velocity > 0).sort((a,b) => a.start-b.start || a.key-b.key);
  let through = -1;
  const free = new Map<string, number>();
  for (const [i,n] of notes.entries()) {
    const end = n.start + n.duration, next = notes[i+1];
    if (plain(n) && n.start >= through && (!next || next.start >= end) && n.duration <= PPQ/2 &&
        !next?.actions?.expression?.legato && !['hammer','pull','slide'].includes(next?.actions?.transition ?? next?.articulation ?? ''))
      free.set(n.id,i);
    through = Math.max(through, n.actions?.expression?.release === 'ring'
      ? tempo.tickAt(tempo.secondsAt(end) + 3) : end);
  }
  return { notes, free };
}

function sharedString(a: Note, b: Note, opens: number[]) {
  const gap = Math.abs(b.key - a.key);
  let string: number | undefined;
  if (!gap || gap > 7) return;
  for (const [s,key] of opens.entries()) {
    const lo = Math.min(a.key,b.key) - key;
    if (lo < 0 || Math.max(a.key,b.key) - key > 17 || (gap > 4 && lo !== 0)) continue;
    if (string === undefined || key > opens[string]) string = s;
  }
  return string;
}

function propose(p: Project, t: Track, selection: ReadonlySet<string>, mode: SlapMode) {
  const tempo = new TempoMap(p);
  const { notes, free } = timeline(t, tempo);
  const base = interpretBass(t,p);
  const opens = modelTuning(t), low = Math.min(...opens);
  const proposals = new Map<string, SlapSuggestion>();
  const kind = (n: Note) => base.get(n.id)?.articulation ?? 'normal';
  let followUntil = -Infinity;
  for (const [i,n] of notes.entries()) {
    const prev = notes[i-1], a = notes[i-2];
    if (!free.has(n.id) || (mode !== 'thumb' && !click(n))) {
      followUntil = -Infinity;
      continue;
    }
    const from = kind(n);
    if (mode === 'follow') {
      if (prev && tick(n) - tick(prev) > PPQ) followUntil = -Infinity;
      if (a && from === 'pop' && kind(a) === 'dead' && kind(prev) === 'dead' &&
          free.has(a.id) && free.has(prev.id) && click(a) && click(prev) &&
          a.key === prev.key && n.key - a.key >= 12 && tick(n) - tick(a) <= PPQ/2)
        followUntil = tick(n) + 4*PPQ;
      if (tick(n) > followUntil) continue;
    }
    if (!selection.has(n.id) || n.key < low || n.key > low + 15) continue;
    if (from !== 'finger' && (from !== 'normal' || t.autoPerformance?.enabled)) continue;
    proposals.set(n.id, {
      id:n.id, target:anchor(n), from, to:'slap', string:base.get(n.id)?.fingering?.string,
      ...(mode === 'follow' && {followStart:followUntil - 4*PPQ}),
      reason:mode === 'follow' ? 'Low reply after muted touches and a pop.' : 'Thumb stroke on a selected low note.'
    });
  }

  if (mode === 'connect') {
    // A link owns both edits. Pairs occupy different half-beats, so no
    // approved subset can extend a gate without its matching destination.
    for (let i=1;i<notes.length;i++) {
      const a = notes[i-1], b = notes[i];
      if (!free.has(a.id) || !free.has(b.id) || !selection.has(a.id) || !selection.has(b.id) ||
          a.entryDuration === 'authored' || b.entryDuration === 'authored' ||
          !click(a) || !click(b) || tick(a) % (PPQ/2) || tick(b)-tick(a) !== PPQ/4) continue;
      const sourceTo = proposals.get(a.id)?.to ?? kind(a);
      if ((sourceTo !== 'pop' && sourceTo !== 'slap') || !['finger','slap'].includes(kind(b))) continue;
      const elapsed = tempo.secondsAt(b.start)-tempo.secondsAt(a.start);
      const string = sharedString(a,b,opens);
      if (elapsed < .065 || elapsed > .24 || string === undefined) continue;
      proposals.delete(a.id);
      proposals.set(b.id, {
        id:b.id, target:anchor(b), from:kind(b), to:b.key>a.key ? 'hammer' : 'pull',
        sourceId:a.id, launch:anchor(a), sourceFrom:kind(a), sourceTo, string,
        oldDuration:a.duration, newDuration:b.start-a.start,
        reason:'Reach the weaker subdivision on the same string.'
      });
    }
  }
  return [...proposals.values()].sort((a,b) => a.target.start-b.target.start);
}

function write(t: Track, choices: readonly SlapSuggestion[]) {
  const changes = new Map<string,SlapSuggestion>();
  for (const s of choices) {
    changes.set(s.id,s);
    if (s.sourceId) changes.set(s.sourceId,s);
  }
  return { ...t, notes:t.notes.map(n => {
    const s = changes.get(n.id);
    if (!s) return n;
    const source = s.sourceId === n.id;
    const next = { ...n, articulation:source ? s.sourceTo! : s.to,
      duration:source ? s.newDuration! : n.duration,
      ...(s.string !== undefined && { fingering:{string:s.string} }) };
    // Only write accepted IDs. Reopen their *original* context during later
    // inference so untouched gestures keep their automatic status.
    if (t.autoPerformance?.enabled)
      next.autoKept = { ...keptGesture(next,false), slapGate:n.duration };
    return next;
  }) };
}

function linked(s: SlapSuggestion, events: PreviewAttacks) {
  const src = events.get(s.sourceId!), dst = events.get(s.id);
  return src && dst && src.length === dst.length && dst.every((target,i) => {
    const launch = src[i], a = launch.event, b = target.event;
    // Match the exact launch object in this occurrence, not merely its key.
    // The target can appear again on another pass through the same section.
    return target.from === launch.note && target.voice === launch.voice &&
      activeStroke(a.stroke) && activeStroke(b.stroke) && !sampled(b) &&
      b.stroke.kind === s.to && b.stroke.from === s.launch!.key &&
      a.stroke.kind === s.sourceTo && b.stroke.stringId === a.stroke.stringId &&
      Math.abs(a.time + a.stroke.duration - b.time) < 1e-7;
  });
}

// Compare the whole current plan. A held connection can run through several
// unselected notes or out of a trimmed section. Removing a bad pair can in
// turn change the fingering of another one, so validate the surviving set.
function guarded(p: Project, t: Track, choices: SlapSuggestion[], original?:PreviewAttacks) {
  if (!choices.length) return choices;
  const before = original ?? previewAttacks(p,t);
  const owners = new Map<string,SlapSuggestion>();
  for (const s of choices) {
    owners.set(s.id,s);
    if (s.sourceId) owners.set(s.sourceId,s);
  }
  // Reject direct conflicts together in one pass. If a complex interaction
  // cannot be attributed safely, leave the original intact.
  let live = choices;
  while (live.length) {
    const after = previewAttacks(p,write(t,live));
    const reject = new Set<SlapSuggestion>();
    let unresolved = false;
    if (after.size !== before.size) return [];
    for (const s of live) if (s.launch && !linked(s,after)) reject.add(s);
    for (const [id,attacks] of before) {
      const proposed = after.get(id), owner = owners.get(id);
      if (!proposed || proposed.length !== attacks.length) {
        if (!owner) return [];
        reject.add(owner);
        continue;
      }
      for (const [i,a] of attacks.entries()) {
        const b = proposed[i];
        if (owner) {
          const kind = id === owner.id ? owner.to : owner.sourceTo;
          if (!sameOnset(a,b) || a.from || !activeStroke(b.event.stroke) ||
              b.event.stroke.kind !== kind) reject.add(owner);
        } else if (!sameAttack(a,b)) {
          const prior = a.from && owners.get(a.from.id);
          const next = b.from && owners.get(b.from.id);
          // A changed grip can also shift the next unlinked attack.
          // Recheck the entire plan after dropping known conflicts.
          if (!prior && !next) unresolved = true;
          if (prior) reject.add(prior);
          if (next) reject.add(next);
        }
      }
    }
    if (!reject.size) return unresolved ? [] : live;
    for (const s of reject) {
      owners.delete(s.id);
      if (s.sourceId) owners.delete(s.sourceId);
    }
    live = live.filter(s=>!reject.has(s));
  }
  return live;
}

// Two consecutive links can keep the same hand position across a
// repeated pitch, yet either alone can delay the next attack. Indicate
// only combinations the planner actually verified. These hints never
// add approvals. Every checked subset is still revalidated on its own.
function markPartners(p:Project, t:Track, choices:SlapSuggestion[], before:PreviewAttacks) {
  const links=choices.filter(s=>s.launch);
  const partner=new Map<string,string>();
  // Bound the extra work spent on hints. For large selections, repeated
  // placements or more complex dependencies the checked plan itself
  // reports withheld changes. Never shorten the actual safety check.
  if (p.ensemble?.enabled && p.ensemble.amount && t.musician?.amount!==0 &&
      !t.sections && links.length>1 && links.length<=32 && links.length*t.notes.length<=4096) {
    const dependent=links.filter(s=>!guarded(p,t,[s],before).length);
    for (const s of dependent) {
      const i=links.indexOf(s);
      for (const other of [links[i-1],links[i+1]]) {
        if (!other || guarded(p,t,[s,other],before).length!==2) continue;
        partner.set(s.id,other.id);
        break;
      }
    }
  }
  return choices.map(s=>{
    const id=partner.get(s.id);
    if (s.requires?.[0]===id) return s;
    const updated={...s};
    if (id) updated.requires=[id];
    else delete updated.requires;
    return updated;
  });
}

// Never infer a new suggestion while retaining a take. Compare each ID to
// its original anchor, so a sequence of small edits cannot drift arbitrarily.
function compatible(a: Anchor, n: Note, linked: boolean) {
  return n.key === a.key && Math.abs(n.velocity-a.velocity) <= 1 &&
    (linked ? n.entryDuration !== 'authored' && n.start === a.start && n.duration === a.duration :
      Math.abs(n.start-a.start) <= 1 && Math.abs(n.duration-a.duration) <= 1);
}

function retain(p: Project, t: Track, preview: SlapPreview, approved?: ReadonlySet<string>, hints=false) {
  if (context(t,p) !== preview.context || excluded(t,preview.mode)) return [];
  const { notes,free } = timeline(t,new TempoMap(p));
  // Keep the original decisions across small edits. A new rest longer
  // than one beat, or trimming off the beginning of the phrase, may
  // separate a reply from its cue. Never switch to a different cue.
  let start = -Infinity;
  const starts = preview.mode === 'follow' ? notes.map((n,i) => {
    if (!i || tick(n) - tick(notes[i-1]) > PPQ) start = tick(n);
    return start;
  }) : [];
  const live = preview.suggestions.filter(s => {
    if (approved && !approved.has(s.id)) return false;
    const i = free.get(s.id);
    if (i === undefined || !compatible(s.target, notes[i], !!s.launch)) return false;
    if (preview.mode === 'follow' && (s.followStart === undefined || starts[i] > s.followStart ||
        tick(notes[i]) > s.followStart + 4*PPQ)) return false;
    if (!s.launch) return true;
    return i > 0 && free.get(s.launch.id) === i-1 && compatible(s.launch, notes[i-1], true);
  });
  try {
    if (hints && live.length && preview.mode==='connect') {
      const before=previewAttacks(p,t);
      return markPartners(p,t,guarded(p,t,live,before),before);
    }
    return guarded(p,t,live);
  } catch {
    // Never approve against a partial plan after a channel or event limit.
    return [];
  }
}

export function createSlapPreview(project: Project, trackId: string, selection: ReadonlySet<string>,
    mode: SlapMode = 'follow'): SlapPreview {
  const t = project.tracks.find(track => track.id === trackId);
  const ids = t?.notes.filter(n => selection.has(n.id)).map(n => n.id) ?? [];
  const snapshot = {trackId, mode, selection:ids, context:t ? context(t,project) : ''};
  const reason = !t ? 'Select a bass track.' : excluded(t,mode) ??
    (ids.length < 2 ? 'Select at least two bass notes.' : undefined);
  if (!t || reason) return {...snapshot, suggestions:[], reason};
  const choices = propose(project,t,selection,mode);
  const suggestions = retain(project,t,{...snapshot,suggestions:choices},undefined,true);
  if (suggestions.length) return {...snapshot,suggestions};
  return {...snapshot,suggestions, reason:mode === 'follow'
    ? 'No low replies after a muted figure and a pop. Try Thumb for an explicit take.'
    : 'No eligible changes. Choose short low notes without held, protected or written gestures.'};
}

export function retainSlapPreview(preview: SlapPreview, project: Project): SlapPreview {
  const t = project.tracks.find(track => track.id === preview.trackId);
  if (!preview.suggestions.length) return preview;
  const live = t ? retain(project,t,preview,undefined,true) : [];
  // A local edit can change the original attack the panel compares with.
  // Refresh those labels without substituting new targets or new approvals.
  const baseline = t && live.length ? interpretBass(t,project) : undefined;
  const before = (id: string) => baseline?.get(id)?.articulation ?? 'normal';
  const suggestions = live.map(s => {
    const from = before(s.id);
    const sourceFrom = s.sourceId ? before(s.sourceId) : undefined;
    if (s.from === from && s.sourceFrom === sourceFrom) return s;
    return { ...s, from, ...(sourceFrom && {sourceFrom}) };
  });
  if (suggestions.length === preview.suggestions.length &&
      suggestions.every((s,i) => s === preview.suggestions[i])) return preview;
  return { ...preview, suggestions, reason:suggestions.length ? undefined :
    'The phrase changed. Rebuild the preview for this selection.' };
}

export function applySlapPreview(project: Project, preview: SlapPreview, approved?: ReadonlySet<string>): Project {
  const t = project.tracks.find(track => track.id === preview.trackId);
  if (!t || !preview.suggestions.length || approved?.size === 0) return project;
  const choices = retain(project,t,preview,approved);
  if (!choices.length) return project;
  const next = write(t,choices);
  return { ...project, tracks:project.tracks.map(track => track === t ? next : track) };
}
