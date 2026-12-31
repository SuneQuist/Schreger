// Validate a proposed edit against sound-producing attacks, including notes
// outside the selection. Gesture names alone cannot prove string continuity.
import { activeStroke, replacesSample } from '../audio/articulation';
import { attackVelocity, buildPlan, listeningProject, type Event } from '../audio/plan';
import { trackEditorBars } from './duration';
import type { Note, Project, Track } from './project';

export interface PreviewAttack {
  event: Event;
  note: Note;
  from?: Note;
  voice: number;
}

export type PreviewAttacks = Map<string, PreviewAttack[]>;

export function previewAttacks(p: Project, t: Track): PreviewAttacks {
  const result: PreviewAttacks = new Map();
  // The ensemble's clock still reads a muted leader. Remove its audio,
  // never its timing context. This matches the source-track audition.
  const part = listeningProject({...p,tracks:p.tracks.map(other=>other.id===t.id?t:other)},
    'track',t.id,new Set());
  const bars = trackEditorBars(p,t);
  // Placement trims, reordered sections and section-specific settings can
  // produce a different chain at export. Check both projections in that case.
  const views = [part];
  if (t.sections || (p.ensemble?.enabled && bars !== p.bars))
    views.unshift({...part,bars,tracks:part.tracks.map(other=>
      other.id===t.id ? {...other,sections:undefined} : other)});
  for (const view of views) {
    buildPlan(view,false,undefined,(event,note,from,voice)=>{
      const list = result.get(note.id) ?? [];
      list.push({event,note,from,voice});
      result.set(note.id,list);
    });
  }
  // Stroke durations and companion routing become final only after buildPlan.
  return result;
}

export function sameOnset(a: PreviewAttack, b: PreviewAttack) {
  return a.note.start === b.note.start && a.event.time === b.event.time &&
    a.voice === b.voice && a.event.key === b.event.key &&
    a.event.velocity === b.event.velocity && attackVelocity(a.event) === attackVelocity(b.event);
}

export function sampled(e: Event) {
  return !activeStroke(e.stroke) || !replacesSample(e.stroke);
}

export function sameAttack(a: PreviewAttack, b: PreviewAttack, allowGate = false) {
  if (!sameOnset(a,b) || a.event.lane !== b.event.lane || a.from?.id !== b.from?.id || a.from?.start !== b.from?.start ||
      sampled(a.event) !== sampled(b.event)) return false;
  const x = a.event.stroke, y = b.event.stroke;
  // A plain sample-only track may acquire inactive normal strokes when its
  // first explicit technique is added. They have no physical or routing effect.
  if (!activeStroke(x) || !activeStroke(y)) return !activeStroke(x) && !activeStroke(y);
  return x.kind === y.kind && x.stringId === y.stringId && x.open === y.open && x.fret === y.fret &&
    x.from === y.from && x.fromVelocity === y.fromVelocity && x.fromAge === y.fromAge &&
    x.strike === y.strike && x.transition === y.transition && x.mute === y.mute &&
    x.companionSample === y.companionSample && x.seed === y.seed &&
    (allowGate || x.duration === y.duration) &&
    JSON.stringify(x.expression) === JSON.stringify(y.expression);
}

// Gate-only approvals are stricter than a change of technique. Every
// attack, including the approved note, must keep its original routing.
export function gatesPreserveAttacks(p: Project, original: Track, edited: Track,
    changed: ReadonlySet<string>, muted?: ReadonlySet<string>): boolean {
  try {
    const before = previewAttacks(p,original), after = previewAttacks(p,edited);
    if (before.size !== after.size) return false;
    for (const [id,attacks] of before) {
      const proposed = after.get(id);
      if (!proposed || proposed.length !== attacks.length ||
          attacks.some((a,i)=>{
            const b=proposed[i];
            if (!muted?.has(id)) return !sameAttack(a,b,changed.has(id));
            // Only an explicitly chosen muted stroke may lose its sample.
            // A dead stroke can choose a different free string. It cannot
            // borrow a source, alter the clock or change any other attack.
            return !changed.has(id) || !sameOnset(a,b) || !!a.from || !!b.from ||
              !activeStroke(a.event.stroke) || !activeStroke(b.event.stroke) ||
              !['slap','pop'].includes(a.event.stroke.kind) ||
              b.event.stroke.kind!=='dead' || sampled(b.event);
          })) return false;
    }
    return true;
  } catch {
    // Arrangement expansion or playback channel limits can prevent a plan.
    return false;
  }
}
