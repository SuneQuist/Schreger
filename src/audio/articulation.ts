import { gestureTone } from '../core/gesture-tone';
import { hasAutomation } from '../core/automation';
import type { Expression } from '../core/expression';
import { impactId, offsetStrings, sustainId } from '../core/note-colour';
import { isSustained, timbreKeys, type Sustained } from '../core/sustained';
import { fallbackTechnique, type NoteActions, DEFAULT_ARTICULATION, type Articulation, type ArticulationSettings } from '../core/articulation';
import type { Note, Track } from '../core/project';
import type { TempoMap } from '../core/tempo';
import type { StringPosition } from './string-layout';
import { activeImpact, familyOf, modelTuning } from '../core/modelling';
import { isFretted, suggestedFamily } from '../core/families';
import { impactControls, impactFor, type StruckSettings } from '../core/struck';
import { performanceId, random01 } from './feel';

// Only this value object crosses the worklet boundary. Do not retain source
// notes, projects, controller curves or presets in a resonating string.
export interface Stroke {
  inferred?: true;
  // Positive permission from the planner. Never infer this from a resolved
  // normal stroke alone, which can also represent a protected note.
  presetEligible?: true;
  // Only for links inferred on a temporary, measured Preset first voice.
  // Never loaded from a project or inferred from the technique alone.
  phraseLink?: true;
  // Only the score planner can authorise a measured, known gate.
  supportDelay48?: number;
  supportRate?: number;
  supportVelocity?: number;
  noteOffsets?: Record<string, number>;
  electric?: boolean;
  struck?: StruckSettings;
  sustained?: Sustained;
  expression?: Expression;
  kind: Articulation;
  strike?: NoteActions['strike'];
  mute?: Exclude<NoteActions['mute'], 'none'>;
  transition?: Exclude<NoteActions['transition'], 'normal'>;
  bend?: number;
  companionSample?: boolean;
  settings: ArticulationSettings;
  stringId: string;
  open: number;
  fret: number;
  neighbour?: number;
  seed: number;
  duration: number;
  from?: number;
  fromVelocity?: number;
  fromAge?: number;
  // A velocity crossfade needs both SF voices but exactly one physical voice.
  sampleOnly?: boolean;
}

// Resolve a note's relative controls only as it is sent to the synthesizer.
// The planner's settings cells can still change after a play cursor is built.
export function resolveNoteColour(stroke: Stroke, key: number): Stroke {
  const { noteOffsets: offsets, sustained, struck, settings } = stroke;
  if (!offsets) return stroke;
  const add = (value: number, field: string) => Math.max(0, Math.min(100, value + (offsets[field] ?? 0)));
  if (sustained) {
    const voice = { ...sustained };
    for (const k of timbreKeys) voice[k] = add(sustained[k], sustainId(k));
    return { ...stroke, sustained: voice };
  }
  if (struck) {
    // The local drum settings replace global ones for this key alone.
    const hit = impactFor(struck, key);
    const voice = { ...struck, ...hit, technique: hit.technique, overrides: undefined };
    for (const [k] of impactControls(struck.family)) voice[k] = add(hit[k], impactId(k));
    return { ...stroke, struck: voice };
  }
  if (!settings.physical?.enabled) return stroke;
  return { ...stroke, settings: offsetStrings(settings, offsets) };
}

export function activeStroke(stroke?: Stroke): stroke is Stroke {
  if (stroke?.sustained) return stroke.sustained.enabled && stroke.sustained.blend > 0;
  if (stroke?.struck) return stroke.struck.enabled && stroke.struck.blend > 0;
  return !!stroke && (stroke.kind !== 'normal' || !!stroke.settings.physical?.enabled) && stroke.settings.enabled && stroke.settings.blend > 0;
}

// Resolve only after interpretation. Written and automatic gestures follow
// identical rules, including a dead strike written as a muted Pop.
export function strokeKind(note:Note) {
  return note.actions && !note.actions.expression?.family
    ? fallbackTechnique(note.actions) : note.articulation ?? 'normal';
}

export function strokeTone(track:Track,stroke?:Stroke,note?:Note) {
  if(!track.gestureTones||note?.protected||!activeStroke(stroke)||stroke.struck||stroke.sustained)return;
  const correction=gestureTone(track,stroke.kind);
  if(!correction?.tone || !hasAutomation(track,'tone'))return correction;
  return correction.contour ? {...correction,tone:undefined} : undefined;
}

export function supportedLink(s:Stroke) {
  const p=s.settings.physical;
  return !!(s.phraseLink && s.electric && s.from!==undefined &&
    (s.kind==='hammer'||s.kind==='pull') && p?.enabled && p.presetFirst &&
    !p.companion.enabled && !s.sustained && !s.struck && !s.mute &&
    (s.inferred || (!s.strike && !s.expression && !s.transition)) && s.settings.blend<100);
}

export function replacesSample(stroke: Stroke) {
  // A moving sample oscillator follows generated gestures. Keep the
  // requested blend. Only a deliberately model-only setting replaces it.
  if(stroke.inferred) return (stroke.sustained??stroke.struck??stroke.settings).blend===100;
  // A sampled attack cannot follow a moving string or stop partway
  // through a held key. Use one model voice for these gestures.
  if(stroke.sustained) return stroke.sustained.blend===100 || stroke.from!==undefined || stroke.transition==='bend' || !!stroke.expression?.delay;
  if(stroke.expression?.delay || stroke.expression?.fade || (stroke.struck && stroke.expression?.release==='choke')) return true;
  if (stroke.struck) return stroke.struck.blend === 100;
  return stroke.settings.blend === 100 || stroke.kind === 'dead' || stroke.mute === 'dead' || stroke.transition === 'bend' || (stroke.from !== undefined && !supportedLink(stroke));
}

// Legacy string settings can force a bass model onto an unrelated instrument.
// Check the actual preset and both halves of any program split independently.
export function supportsPresetFirst(track: Track): boolean {
  const family = familyOf(track);
  if (family !== 'bass' && family !== 'electric') return false;
  const supports = (patch: Track['instrument']) => !patch.isDrum &&
    suggestedFamily(patch) === family &&
    !/acoustic|fretless|upright|contra ?bass|nylon|synth|double ?bass/i.test(patch.name) &&
    !((!patch.bankId || patch.bankId === 'generaluser') &&
      (patch.program === 32 || patch.program === 35));
  return supports(track.instrument) &&
    (!track.variation || supports({...track.instrument, ...track.variation.alternate}));
}

function unmarked(note: Note) {
  return !note.protected && !note.autoHold && !note.autoKept && !note.actions &&
    note.articulation === undefined && !note.notation?.articulation;
}

// Only unmarked electric fretted attacks share this routing. Both halves
// of a sampler velocity crossfade need the same taper. sampleOnly still
// suppresses a duplicate model voice at press time.
export function presetFirst(s: Stroke) {
  const p = s.settings.physical;
  return !!(s.presetEligible && p?.presetFirst && p.enabled && s.electric && !p.companion.enabled &&
    !s.struck && !s.sustained && s.from === undefined && !s.companionSample &&
    (s.inferred || (s.kind==='normal' && !s.strike && !s.mute && !s.expression && !s.transition &&
      s.bend===undefined)) && activeStroke(s) && !replacesSample(s));
}

// Share the same model amplitude with the complementary sampler trim.
export function presetModelGain(stroke: Stroke) {
  return (stroke.settings.blend / 100) ** 3;
}

export function strokeFor(track: Track, note: Note, voice: number, position: StringPosition,
  settings: ArticulationSettings, seed: number, duration: number, tempo?: TempoMap,
  allowPreset = !!settings.physical?.presetFirst && supportsPresetFirst(track) && !position.next): Stroke {
  const { open, fret, string, from } = position;
  const tuning = modelTuning(track);
  const family = familyOf(track);
  const neighbour = tuning[string + 1] ?? tuning[string - 1];
  const a = note.actions?.expression?.family ? undefined : note.actions;
  const kind = strokeKind(note);
  return {
    kind:allowPreset && note.inferredAction && kind==='finger' ? 'normal' : kind,
    settings, open, fret, neighbour, duration,
    ...(note.inferredAction && {inferred:true}),
    ...(allowPreset && !from && (unmarked(note)||note.inferredAction) && { presetEligible:true }),
    electric:family==='bass' || family==='electric',
    ...(a && { strike: a.strike }),
    ...(a?.expression && {expression:a.expression}),
    ...(a && a.mute !== 'none' && { mute: a.mute }),
    ...(a && a.transition !== 'normal' && { transition: a.transition }),
    ...(a?.transition === 'bend' && { bend: a.bend }),
    stringId: track.id + '/' + voice + '/' + string,
    seed: Math.floor(random01(seed, performanceId(track,note), voice) * 4294967296),
    ...(from && tempo && { from: from.key, fromVelocity: from.velocity,
      fromAge: tempo.secondsAt(note.start) - tempo.secondsAt(from.start) })
  };
}

export function sustainedStroke(track:Track,note:Note,voice:number,sustained:Sustained,seed:number,duration:number,from?:Note):Stroke {
  const a=note.actions?.expression?.family===sustained.family ? note.actions : undefined;
  return { kind:'normal', ...(note.inferredAction && {inferred:true}), sustained, duration, settings:DEFAULT_ARTICULATION, open:note.key,fret:0,
    stringId:track.id+'/'+voice, expression:a?.expression,
    ...(a?.transition==='bend' && {transition:'bend',bend:a.bend}),
    ...(a?.transition==='slide' && {transition:'slide'}),
    ...(from && {from:from.key,fromVelocity:from.velocity}),
    seed:Math.floor(random01(seed,performanceId(track,note),voice)*4294967296) };
}

export function impactStroke(track:Track, note:Note, voice:number, struck:StruckSettings, seed:number, duration:number):Stroke {
  const expression=note.actions?.expression;
  return { kind:'normal', ...(note.inferredAction && {inferred:true}), struck, ...(expression?.family===struck.family && {expression}), duration, settings:DEFAULT_ARTICULATION, open:note.key, fret:0,
    stringId:track.id + '/' + voice,
    seed:Math.floor(random01(seed,performanceId(track,note),voice)*4294967296) };
}

export function auditionStroke(track: Track, key: number, velocity: number, kind?: Articulation, index?: number, actions?: NoteActions, written?: Note) {
  const family=familyOf(track);
  const target={inferredAction:written?.inferredAction,id:'preview',key,velocity,start:0,duration:1,actions};
  if(isSustained(family)) {
    const s=track.modelling?.sustained?.[family];
    if (s?.enabled && s.blend) return sustainedStroke(track,target,0,s,0,.35);
  }
  const struck = activeImpact(track);
  if (struck?.enabled && struck.blend) return impactStroke(track,target,0,struck,0,.35);
  if (actions?.expression?.family || (written?.inferredAction && !track.articulation?.physical?.enabled)) return;
  if ((track.modelling ? !isFretted(familyOf(track)) : track.instrument.isDrum) || ((!kind || kind === 'normal') && !actions && !track.articulation?.physical?.enabled)) return;
  const strings = modelTuning(track);
  const first = strings.findIndex(open => key >= open && key <= open + 24);
  const string = index !== undefined && strings[index] !== undefined ? index : Math.max(0, first);
  const open = strings[string];
  const note = { inferredAction:written?.inferredAction, id: 'preview', key, velocity, duration: 1, start: 0,
    articulation: kind === 'normal' && !written ? undefined : kind, actions };
  // Grid previews have no resolved string layout. Preserve an ambiguous
  // launch if a connected gesture could follow it in the source.
  const allowPreset = !!track.articulation?.physical?.presetFirst && supportsPresetFirst(track) &&
    (!written || !!written.inferredAction || (unmarked(written) && !track.autoPerformance?.enabled && !track.sections?.length &&
      !track.notes.some(other => other.start > written.start &&
        other.start <= written.start + written.duration + 960 &&
        (other.actions?.expression?.legato ||
          ['hammer','pull','slide'].includes(other.actions?.transition ?? other.articulation ?? '')))));
  return strokeFor(track, note, 0, { string, open, fret: Math.max(0, key - open) },
    track.articulation ?? DEFAULT_ARTICULATION, 0, .35, undefined, allowPreset);
}
