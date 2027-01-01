import { readHumanHistory, type HumanHistory } from './humanize-history';
import { readBalanceState, type BalanceState } from './balance-mix';
import { readRebuiltSource, type RebuiltSource, pruneApprovals, readReconstruction, type Reconstruction } from './reconstruction';
import { readIntelligence, type InstrumentIntelligence } from './intelligence';
import { readDecisions, readStringTiming, type StringTiming, type StringDecision } from './string-timing';
import { readPianoTrim, type PianoTrim } from './piano-trim';
import { readEnhancement, type Enhancement } from './enhancement';
import { readGestureTones, type GestureTones } from './gesture-tone';
import { readKeptGesture, type KeptGesture } from './kept-gesture';
import { readExcitation, readFingerprint, type Fingerprint, type Excitation } from './fingerprint';
import { readContour, type Contour } from './contour';
import { readSpace, type RecordingSpace } from './space';
import { readEnsemble, readMusician, type Ensemble, type Musician } from './musicians';
import { readModelling, type Modelling } from './modelling';
import { readProcessing } from './processing';
import { readPhysical } from './physical';
import { readNoteColour, type NoteColour } from './note-colour';
import { readActions, type NoteActions, ARTICULATIONS, DEFAULT_ARTICULATION, type Articulation, type ArticulationSettings } from './articulation';
import { MAX_VOLUME, type MixEffects, type Feel, feelLimits, profiles, studioControls } from './mix';
import { additionalSoundDefaults, readAutomation, migrateLegacyVolume, MAX_AUTOMATION_POINTS, type AutomationPoint } from './automation';

export const PPQ = 960;
export const MAX_PROJECT_BARS = 4096;
export const MIN_BPM = 4;
export const MAX_BPM = 600;
export const MAX_TEMPO_CHANGES = 8192;
export const MAX_TRACK_SECTIONS = 20000;

// The largest supported meter is 12/2 (24 quarter-note beats per bar).
export const MAX_PROJECT_TICKS = MAX_PROJECT_BARS * 24 * PPQ;
export const VERSION = 2;

export type EditorLayout = 'keyboard' | 'tablature' | 'percussion' | 'strings' | 'melodic' | 'mallet';

export interface Patch {
  name: string;
  bankMSB: number;
  bankLSB: number;
  program: number;
  isDrum: boolean;
  bankId?: string;
  layout?: EditorLayout;
  tuning?: number[];
}

export interface Fingering {
  string: number;
}

export interface Note {
  /** A direct Apply remains a normal editable note, with a reversible source. */
  rebuilt?:RebuiltSource;
  /** Existing action, with a reason and a preset-first playback request. */
  inferredAction?:string;
  /** Distinguish imported musical evidence from placeholder velocities. */
  writtenDynamic?: boolean;
  writtenControl?: boolean;
  /** A baked or temporary per-note swell, independent of channel expression. */
  swell?: number;
  pianoBalance?: PianoTrim;
  // Temporary audition seed coordinate. Never restored from project data.
  performanceStart?: number;
  contour?: Contour;
  excitation?: Partial<Excitation>;
  fingerprint?: Fingerprint;
  protected?: boolean;
  // Suppress interpretation without locking pitch or geometry.
  autoHold?: boolean;
  autoKept?: KeptGesture;
  // Missing on legacy scores. Never derive new authorship from a MIDI value.
  entryVelocity?: 'default' | 'authored';
  entryDuration?: 'default' | 'authored';
  id: string;
  key: number;
  start: number;
  duration: number;
  velocity: number;
  articulation?: Articulation;
  actions?: NoteActions;
  noteColour?: NoteColour;
  fingering?: Fingering;
  notation?: {
    spelling?: string;
    voice?: number;
    articulation?: string;
  };
}

export interface Repetition {
  voices: number;
  offsetMs: number;
  random: boolean;
}

export interface SoundSettings {
  volume: number;
  // Initial controller level, independent of the volume fader. Retained by legacy migration.
  volumeControlBase?: number;
  pan: number;
  reverb: number;
  echo: number;
  pitch: number;
  tone: number;
  chorus: number;
  resonance: number;
  attack: number;
  decay: number;
  release: number;
  glide: number;
  portamento: number;
  softPedal: number;
  repetition: Repetition;
}

// Sections place a non-destructive window of the shared source notes on the arrangement.
export interface ArrangementSection {
  musician?: Musician;
  id: string;
  name: string;
  start: number;
  duration: number;
  sourceStart?: number;
  // Missing overrides inherit the instrument's settings. Automation uses source ticks.
  sound?: SoundSettings;
  automation?: AutomationPoint[];
}

// The alternate always uses the primary instrument's bank and drum mode.
export interface Variation {
  mode: 'roundRobin' | 'velocity';
  threshold: number;
  fade?: number;
  alternate: Pick<Patch, 'name' | 'program' | 'bankMSB' | 'bankLSB'>;
}

export const DEFAULT_DRUM_CLARITY = 65;

export interface Track {
  humanized?: HumanHistory;
  reconstruction?: Reconstruction;
  balance?: BalanceState;
  intelligence?: InstrumentIntelligence;
  stringTiming?: StringTiming;
  stringTimings?: StringDecision[];
  gestureTones?: GestureTones;
  enhancement?: Enhancement;
  drumClarity?: number;
  /** Opt the whole kit into the saved Recording Space placement. */
  drumInRoom?: boolean;
  contour?: Contour;
  excitation?: Partial<Excitation>;
  fingerprint?: Fingerprint;
  musician?: Musician;
  modelling?: Modelling;
  autoPerformance?: import('./auto-performance').AutoPerformance;
  articulation?: ArticulationSettings;
  variation?: Variation;
  feel?: Feel;
  mixEffects?: MixEffects;
  id: string;
  name: string;
  instrument: Patch;
  notes: Note[];
  sections?: ArrangementSection[];

  // User-requested minimum editor length, independent of occupied sections.
  editorBars?: number;
  sound: SoundSettings;
  automation?: AutomationPoint[];
  muted: boolean;
  solo: boolean;
}

export interface Pattern {
  id: string;
  name: string;
  duration: number;
  percussion: boolean;
  notes: Note[];
}

export interface TempoChange {
  tick: number;
  bpm: number;
}

export type Meter = [number, number];

// Zero-based bar indices, not note positions. Editing a signature changes
// bar boundaries; note and tempo event ticks remain absolute.
export interface MeterChange {
  bar: number;
  timeSignature: Meter;
}

type MeterMap = { timeSignature: Meter; meterChanges?: readonly MeterChange[] };

// The media handle follows immutable track copies but stays out of JSON.
// Only the native project writer includes the original bytes.
export const MEDIA = Symbol('audio media');
export const MAX_AUDIO_TRACKS = 32;
export const MAX_AUDIO_CLIPS = 2048;
export const MAX_AUDIO_SECONDS = 1800;

export interface AudioClip {
  id: string;
  tick: number; // Musical anchor, including fractional ticks at sample boundaries
  offset: number; // Start in the original file, in seconds
  length: number; // Seconds at the recorded speed
}
export interface AudioMedia {
  blob: Blob;
  buffer: AudioBuffer;
}
export interface AudioTrack {
  id: string;
  name: string;
  sourceSeconds: number;
  sourceId?: string;
  muted: boolean;
  solo: boolean;
  volume: number;
  clips: AudioClip[];
  [MEDIA]?: AudioMedia;
}

export interface Project {
  ensemble?: Ensemble;
  space?: RecordingSpace;
  audioTracks?: AudioTrack[];
  version: 2;
  name: string;
  bpm: number;
  timeSignature: Meter;
  meterChanges?: MeterChange[];
  keySignature?: string;
  tempoChanges?: TempoChange[];
  bars: number;
  seed: number;
  masterVolume: number;
  mixEffects?: MixEffects;
  tracks: Track[];
  patterns?: Pattern[];
}

export const uid = () => crypto.randomUUID();

export const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export const patchId = (patch: Patch) => `${patch.bankId ?? 'generaluser'}:${Number(patch.isDrum)}:${patch.bankMSB}:${patch.bankLSB}:${patch.program}`;

export const copyPatch = (patch: Patch): Patch => ({
  name: patch.name,
  bankMSB: patch.bankMSB,
  bankLSB: patch.bankLSB,
  program: patch.program,
  isDrum: patch.isDrum,
  ...(patch.bankId ? { bankId: patch.bankId } : {}),
  ...(patch.layout ? { layout: patch.layout } : {}),
  ...(patch.tuning ? { tuning: [...patch.tuning] } : {})
});

export const meterTicks = (meter: Meter) => PPQ * 4 * meter[0] / meter[1];

// Initial meter length, retained for callers that intentionally use one meter.
export const barTicks = (project: Project) => meterTicks(project.timeSignature);

export function meterForBar(project: MeterMap, bar: number): Meter {
  let meter = project.timeSignature;

  for (const change of project.meterChanges ?? []) {
    if (change.bar > bar)
      break;

    meter = change.timeSignature;
  }

  return meter;
}

export function ticksForBars(project: MeterMap, bars: number): number {
  let tick = 0;
  let bar = 0;
  let meter = project.timeSignature;

  for (const change of project.meterChanges ?? []) {
    if (change.bar >= bars)
      break;

    tick += (change.bar - bar) * meterTicks(meter);
    bar = change.bar;
    meter = change.timeSignature;
  }

  return tick + (Math.max(0, bars) - bar) * meterTicks(meter);
}

export function barBoundaries(project: MeterMap, bars: number): number[] {
  const boundaries = [0];
  const changes = project.meterChanges ?? [];
  let meter = project.timeSignature;
  let cursor = 0;

  for (let bar = 0; bar < bars; bar++) {
    if (changes[cursor]?.bar === bar)
      meter = changes[cursor++].timeSignature;

    boundaries.push(boundaries[bar] + meterTicks(meter));
  }

  return boundaries;
}

// Musical positions can extend beyond the written ending during editing.
// Locate a bar in O(number of meter changes), independent of song length.
export function measureAt(project: MeterMap, position: number) {
  const tick = Math.max(0, position);
  let bar = 0;
  let start = 0;
  let meter = project.timeSignature;

  for (const change of project.meterChanges ?? []) {
    const next = start + (change.bar - bar) * meterTicks(meter);

    if (tick < next)
      break;

    start = next;
    bar = change.bar;
    meter = change.timeSignature;
  }

  const duration = meterTicks(meter);
  const offset = Math.floor((tick - start) / duration);
  start += offset * duration;

  return { bar: bar + offset, start, end: start + duration, meter };
}

export function barsForTicks(project: MeterMap, ticks: number): number {
  const measure = measureAt(project, ticks);

  return measure.bar + Number(ticks - measure.start > 1e-6);
}

// Find the containing bar in a precomputed boundary array. The last boundary
// is exclusive; clamp positions at the end to the final real measure.
export function boundaryIndex(boundaries: readonly number[], tick: number): number {
  let lower = 0;
  let upper = boundaries.length - 1;

  while (lower + 1 < upper) {
    const middle = Math.floor((lower + upper) / 2);
    if (boundaries[middle] <= tick) lower = middle;
    else upper = middle;
  }

  return lower;
}

export function measureRange(start: number, end: number, measure: number, total: number, boundaries?: readonly number[]) {
  if (!boundaries || boundaries.length < 2)
    return { start: Math.max(0, Math.floor(start / measure) * measure), end: Math.min(total, Math.ceil(end / measure) * measure) };

  const first = boundaryIndex(boundaries, start);
  const last = boundaryIndex(boundaries, Math.max(start, end - 1e-6));
  return { start: boundaries[first], end: Math.min(total, boundaries[last + 1]) };
}

export const songTicks = (project: Project) => ticksForBars(project, project.bars);

export function setMeterAtBar(project: Project, bar: number, meter: Meter | null): Project {
  if (!Number.isInteger(bar) || bar < 0 || bar >= project.bars)
    throw Error('Meter change must be inside the arrangement.');

  if (meter && (!Number.isInteger(meter[0]) || meter[0] < 1 || meter[0] > 12 || ![2, 4, 8, 16].includes(meter[1])))
    throw Error('Unsupported time signature.');

  const changes = (project.meterChanges ?? []).filter(change => change.bar !== bar);
  const initial = bar === 0 && meter ? meter : project.timeSignature;

  if (bar > 0 && meter)
    changes.push({ bar, timeSignature: meter });

  changes.sort((left, right) => left.bar - right.bar);
  let previous = initial;
  const meterChanges = changes.filter(change => {
    const changed = change.timeSignature.join('/') !== previous.join('/');
    previous = change.timeSignature;
    return changed;
  });

  return { ...project, timeSignature: initial, meterChanges };
}

// Translate source tick-based events to supported whole-measure changes.
// Never shift notes to force an off-boundary event onto a bar line.
export function importedMeterMap(initial: Meter, events: readonly { tick: number; timeSignature: Meter }[], end: number) {
  const meterChanges: MeterChange[] = [];
  let bar = 0;
  let tick = 0;
  let meter = initial;
  let ignored = 0;

  for (const event of [...events].sort((a, b) => a.tick - b.tick)) {
    if (event.tick <= 0 || event.tick >= end || event.timeSignature.join('/') === meter.join('/'))
      continue;

    const count = (event.tick - tick) / meterTicks(meter);
    if (!Number.isInteger(count) || count <= 0 || bar + count >= MAX_PROJECT_BARS) {
      ignored++;
      continue;
    }

    bar += count;
    tick = event.tick;
    meter = event.timeSignature;
    meterChanges.push({ bar, timeSignature: meter });
  }

  return { meterChanges, ignored };
}

export const ticksToSeconds = (ticks: number, bpm: number) => ticks * 60 / (PPQ * bpm);

export const secondsToTicks = (seconds: number, bpm: number) => seconds * PPQ * bpm / 60;

export const defaultSound = (): SoundSettings => ({
  volume: 80,
  pan: 0,
  reverb: 20,
  echo: 0,
  pitch: 0,
  tone: 50,
  ...additionalSoundDefaults,
  repetition: { voices: 1, offsetMs: 0, random: false }
});

export const gm = (program: number, name: string, isDrum = false): Patch => ({
  name,
  program,
  isDrum,
  bankMSB: 0,
  bankLSB: 0
});

export function makeTrack(instrument: Patch): Track {
  return {
    id: uid(),
    name: instrument.name,
    instrument: copyPatch(instrument),
    notes: [],
    sound: defaultSound(),
    muted: false,
    solo: false
  };
}

// A track copy owns its notes, section identities and nested sound data.
// Muting, soloing and temporary ghosting are not inherited: duplicating a
// soloed track must not unexpectedly alter the listening scope.
export function duplicateTrack(source: Track): Track {
  const copy = structuredClone(source);
  const suffix = ' copy';

  copy.id = uid();
  copy.name = source.name.slice(0, 200 - suffix.length) + suffix;
  copy.muted = false;
  copy.solo = false;

  const newIds = new Map<string,string>();
  for (const note of copy.notes) {
    const id = uid();
    newIds.set(note.id,id);
    note.id = id;
  }
  if(copy.reconstruction)copy.reconstruction.notes=copy.reconstruction.notes.flatMap(d=>{
    const id=newIds.get(d.id);
    return id?[{...d,id}]:[];
  });
  if(copy.intelligence?.decisions)copy.intelligence.decisions=copy.intelligence.decisions.flatMap<import('./phrase-decisions').StoredDecision>(d=>{
    const id=newIds.get(d.id);
    if(!id)return [];
    if(d.choice==='written')return [{...d,id}];
    const from=d.decision.from && newIds.get(d.decision.from);
    return [{...d,id,decision:{...d.decision,id,...(from && {from})}}];
  });

  for (const section of copy.sections ?? [])
    section.id = uid();

  return copy;
}

export function createProject(): Project {
  return {
    version: VERSION,
    name: 'Untitled',
    bpm: 120,
    timeSignature: [4, 4],
    bars: 4,
    seed: 12345,
    masterVolume: 70,
    tracks: [makeTrack(gm(0, 'Grand Piano'))]
  };
}

// The caller supplies the score so the music core does not depend on Vite.
export async function demoProject(
  xml: string,
  presets: readonly Patch[]
): Promise<Project> {
  // The importer depends on project.ts through composition.ts. Load these
  // modules only after project.ts has initialized its shared constants.
  const { parseMusicXml } = await import('./import/musicxml');
  const { openImportedScore } = await import('./import/placement');
  const { preferredInstrument } = await import('./catalog');

  const score = parseMusicXml(xml);
  const assignments = score.parts.map(part => {
    const fallback = gm(
      part.program ?? 0,
      part.name.slice(0, 200),
      part.percussion
    );

    return {
      part,
      instrument: preferredInstrument(part, presets, fallback)
    };
  });

  return openImportedScore(score, assignments).project;
}

export const DEFAULT_NOTE_VELOCITY = 100;

export function makeNote(key: number, start: number, duration: number, velocity = DEFAULT_NOTE_VELOCITY): Note {
  return {
    id: uid(),
    key,
    start,
    duration,
    velocity
  };
}

// The piano roll and score editor alone create notes with this provenance.
// Returning an edited value to 100 does not erase the player's decision.
export function editorNote(key: number, start: number, duration: number): Note {
  return { ...makeNote(key, start, duration), entryVelocity: 'default', entryDuration: 'default' };
}

// Preserve manual intent even when a later edit restores the exact entry value.
// A preview approval is tracked separately in autoKept and is reversible.
export function rememberEntryEdits(previous: Track, next: Track, approval = false): Track {
  if(next.reconstruction&&(previous.notes!==next.notes||previous.instrument!==next.instrument))
    next=pruneApprovals(next);
  if (previous.notes === next.notes) return next;
  const old = new Map(previous.notes.map(n => [n.id, n]));
  let changed = false;
  const notes = next.notes.map(note => {
    const before = old.get(note.id);
    if (!before) return note;
    if(!approval&&before.rebuilt&&note.rebuilt&&!note.rebuilt.edited&&before!==note){
      // A manual edit owns the result. Subsequent whole-part reviews leave
      // it alone. Explicit per-note restore can still recover the source.
      if(before.key!==note.key||before.start!==note.start||before.duration!==note.duration||
        before.velocity!==note.velocity||before.articulation!==note.articulation||before.swell!==note.swell||
        before.inferredAction!==note.inferredAction||
        JSON.stringify([before.actions,before.contour,before.noteColour,before.fingering,before.notation])!==
        JSON.stringify([note.actions,note.contour,note.noteColour,note.fingering,note.notation])){
        changed=true;
        const r={...note.rebuilt,edited:true as const};
        if(before.start!==note.start)r.offset=0;
        if(before.duration!==note.duration)r.extension=0;
        note={...note,rebuilt:r};
      }
    }
    if(before.rebuilt&&!note.rebuilt&&note.velocity===before.rebuilt.velocity&&
      note.start===before.start+before.rebuilt.offset&&note.duration===before.duration+before.rebuilt.extension)return note;
    const velocity = before.velocity !== note.velocity && note.entryVelocity !== 'authored';
    const duration = !approval && before.duration !== note.duration && note.entryDuration !== 'authored';
    // Importers also mark entryVelocity as authored. Record an explicit
    // editor decision separately so uniform MIDI remains reviewable.
    const manual = !approval && before.velocity!==note.velocity && !note.pianoBalance &&
      !before.pianoBalance && !note.autoKept && !before.autoKept && !note.rebuilt && !before.rebuilt;
    if (!velocity && !duration && !manual) return note;
    changed = true;
    return { ...note, ...(manual&&{writtenDynamic:true}), ...(velocity && {entryVelocity:'authored' as const}),
      ...(duration && {entryDuration:'authored' as const}) };
  });
  return changed ? { ...next, notes } : next;
}

export const rememberVelocityEdits = rememberEntryEdits;

export function updateTrack(project: Project, id: string, update: (track: Track) => Track): Project {
  return { ...project, tracks: project.tracks.map(track => track.id === id ? update(track) : track) };
}

export function audibleTracks(project: Project): Track[] {
  const solo = project.tracks.some(track => track.solo && !track.muted);

  return project.tracks.filter(track => !track.muted && (!solo || track.solo));
}

// Validate imported data before it can enter the engine. No runtime synth IDs are persisted.
const readObject = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw Error('Expected object');

  return value as Record<string, unknown>;
};

const readNumber = (value: unknown, min: number, max: number, integer = false): number => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value)))
    throw Error('Invalid numeric project field');

  return value;
};

const readString = (value: unknown): string => {
  if (typeof value !== 'string' || value.length > 200 || !value.trim())
    throw Error('Invalid text project field');

  return value;
};

const readBoolean = (value: unknown): boolean => {
  if (typeof value !== 'boolean')
    throw Error('Invalid boolean project field');

  return value;
};

const readArray = (value: unknown, max: number): unknown[] => {
  if (!Array.isArray(value) || value.length > max)
    throw Error('Invalid project list');

  return value;
};

export function parseProject(text: string): Project {
  const data = readObject(JSON.parse(text));

  if (data.version !== 1 && data.version !== VERSION)
    throw Error('Unsupported project version');

  const meter = readArray(data.timeSignature, 2);

  if (meter.length !== 2)
    throw Error('Invalid time signature');

  const denominator = readNumber(meter[1], 1, 16, true);

  if (![2, 4, 8, 16].includes(denominator))
    throw Error('Invalid time signature');

  const project: Project = {
    version: VERSION,
    name: readString(data.name),
    bpm: readNumber(data.bpm, MIN_BPM, MAX_BPM),
    timeSignature: [readNumber(meter[0], 1, 12, true), denominator],
    bars: readNumber(data.bars, 1, MAX_PROJECT_BARS, true),
    seed: readNumber(data.seed, 0, 4294967295, true),
    masterVolume: readNumber(data.masterVolume, 0, MAX_VOLUME),
    tracks: []
  };

  function readEffects(raw: unknown, master = false): MixEffects {
    const mix = readObject(raw);
    if (mix.model !== 'clean' && mix.model !== 'tape' && mix.model !== 'amp')
      throw Error('Invalid mix effect.');
    const result: MixEffects = {
      model: mix.model,
      drive: readNumber(mix.drive, 0, 100),
      blend: readNumber(mix.blend, 0, 100),
      body: readNumber(mix.body, 0, 100)
    };
    for (const key of studioControls) {
      if (mix[key] === undefined) continue;
      if (key !== 'room' && master !== ['hiss', 'wow', 'flutter', 'crosstalk', 'mic'].includes(key))
        throw Error('Effect is not supported on this bus.');
      result[key] = readNumber(mix[key], 0, 100);
    }
    if (mix.processing !== undefined) result.processing = readProcessing(mix.processing, master);
    if (mix.profile !== undefined) {
      const profile = profiles.find(name => name === mix.profile);
      if (!profile || master) throw Error('Invalid instrument noise profile.');
      result.profile = profile;
    }
    return result;
  }

  if (data.mixEffects !== undefined) project.mixEffects = readEffects(data.mixEffects, true);

  if (data.keySignature !== undefined) {
    const signature = readString(data.keySignature);

    if (!/^(?:C|G|D|A|E|B|F#|C#|F|Bb|Eb|Ab|Db|Gb|Cb)$/.test(signature))
      throw Error('Invalid key signature');

    project.keySignature = signature;
  }

  if (data.meterChanges !== undefined) {
    project.meterChanges = readArray(data.meterChanges, MAX_PROJECT_BARS - 1).map(raw => {
      const change = readObject(raw);
      const signature = readArray(change.timeSignature, 2);
      if (signature.length !== 2)
        throw Error('Invalid meter change.');

      const beats = readNumber(signature[0], 1, 12, true);
      const type = readNumber(signature[1], 2, 16, true);
      if (![2, 4, 8, 16].includes(type))
        throw Error('Invalid meter change.');

      return { bar: readNumber(change.bar, 1, project.bars - 1, true), timeSignature: [beats, type] as Meter };
    });

    if (project.meterChanges.some((change, index, changes) => index > 0 && change.bar <= changes[index - 1].bar))
      throw Error('Meter changes must have unique, increasing bar positions.');
  }

  const end = songTicks(project);
  const sourceEnd = data.version === 1 ? end : ticksForBars(project, MAX_PROJECT_BARS);

  if (data.tempoChanges !== undefined) {
    project.tempoChanges = readArray(data.tempoChanges, MAX_TEMPO_CHANGES).map(rawChange => {
      const change = readObject(rawChange);

      return {
        tick: readNumber(change.tick, 1, end - 1, true),
        bpm: readNumber(change.bpm, MIN_BPM, MAX_BPM)
      };
    });

    const changes = project.tempoChanges;

    if (changes.some((change, index) => index > 0 && change.tick <= changes[index - 1].tick))
      throw Error('Tempo changes must have unique, increasing positions.');
  }

  const ids = new Set<string>();
  let noteCount = 0;
  let automationCount = 0;

  const readId = (value: unknown) => {
    const identifier = readString(value);

    if (ids.has(identifier))
      throw Error('Duplicate project ID');

    ids.add(identifier);

    return identifier;
  };

  function readNote(rawNote: unknown, end: number): Note {
    const noteData = readObject(rawNote);
    const start = readNumber(noteData.start, 0, end - 1, true);

    const note: Note = {
      id: readId(noteData.id),
      key: readNumber(noteData.key, 0, 127, true),
      start,
      duration: readNumber(noteData.duration, 1, end - start, true),
      velocity: readNumber(noteData.velocity, 0, 127, true)
    };

    if(noteData.writtenDynamic===true)note.writtenDynamic=true;
    if(noteData.writtenControl===true)note.writtenControl=true;
    if(typeof noteData.swell==='number' && noteData.swell>0 && noteData.swell<=3)note.swell=noteData.swell;
    if (noteData.entryVelocity === 'authored' || noteData.entryVelocity === 'default')
      note.entryVelocity = note.velocity === DEFAULT_NOTE_VELOCITY ? noteData.entryVelocity : 'authored';
    if (noteData.entryDuration !== undefined)
      note.entryDuration = noteData.entryDuration === 'default' ? 'default' : 'authored';
    if (noteData.protected !== undefined) note.protected = readBoolean(noteData.protected);
    if (noteData.autoHold !== undefined) note.autoHold = readBoolean(noteData.autoHold);
    if (noteData.articulation !== undefined) {
      const technique = ARTICULATIONS.find(item => item.id === noteData.articulation);
      if (!technique) throw Error('Invalid note articulation.');
      note.articulation = technique.id;
    }

    if (noteData.actions !== undefined) note.actions = readActions(noteData.actions);
    if(note.actions&&typeof noteData.inferredAction==='string'&&noteData.inferredAction.length)
      note.inferredAction=noteData.inferredAction.slice(0,180);
    const rebuilt=readRebuiltSource(noteData.rebuilt,note,end);
    if(rebuilt)note.rebuilt=rebuilt;
    if (noteData.excitation !== undefined) note.excitation=readExcitation(noteData.excitation,true);
    if (noteData.fingerprint !== undefined) note.fingerprint=readFingerprint(noteData.fingerprint);
    if (noteData.pianoBalance !== undefined) {
      const trim = readPianoTrim(noteData.pianoBalance, note);
      if (trim) note.pianoBalance = trim;
    }
    if (noteData.contour !== undefined) note.contour = readContour(noteData.contour,true);
    if (noteData.noteColour !== undefined) note.noteColour = readNoteColour(noteData.noteColour);
    if (noteData.fingering !== undefined)
      note.fingering = { string: readNumber(readObject(noteData.fingering).string, 0, 11, true) };

    if (noteData.notation !== undefined) {
      const notation = readObject(noteData.notation);

      note.notation = {};

      if (notation.spelling !== undefined)
        note.notation.spelling = readString(notation.spelling);

      if (notation.voice !== undefined)
        note.notation.voice = readNumber(notation.voice, 0, 32, true);

      if (notation.articulation !== undefined)
        note.notation.articulation = readString(notation.articulation);
    }

    if (noteData.autoKept !== undefined) {
      const accepted = readKeptGesture(noteData.autoKept, note);
      if (accepted) note.autoKept = accepted;
    }
    return note;
  }


  function readSound(raw: unknown): SoundSettings {
    const sound = readObject(raw);
    const repetition = readObject(sound.repetition);
    const result: SoundSettings = {
      volume: readNumber(sound.volume, 0, data.version === 1 ? 100 : MAX_VOLUME),
      pan: readNumber(sound.pan, -100, 100),
      reverb: readNumber(sound.reverb, 0, 100),
      echo: readNumber(sound.echo, 0, 100),
      pitch: readNumber(sound.pitch, -12, 12),
      tone: readNumber(sound.tone, 0, 100),
      chorus: readNumber(sound.chorus === undefined ? 0 : sound.chorus, 0, 100),
      resonance: readNumber(sound.resonance === undefined ? 0 : sound.resonance, -100, 100),
      attack: readNumber(sound.attack === undefined ? 0 : sound.attack, -100, 100),
      decay: readNumber(sound.decay === undefined ? 0 : sound.decay, -100, 100),
      release: readNumber(sound.release === undefined ? 0 : sound.release, -100, 100),
      glide: readNumber(sound.glide === undefined ? 0 : sound.glide, 0, 100),
      portamento: readNumber(sound.portamento === undefined ? 0 : sound.portamento, 0, 100),
      softPedal: readNumber(sound.softPedal === undefined ? 0 : sound.softPedal, 0, 100),
      repetition: {
        voices: readNumber(repetition.voices, 1, 16, true),
        offsetMs: readNumber(repetition.offsetMs, 0, 200),
        random: readBoolean(repetition.random)
      }
    };

    if (![0, 100].includes(result.portamento) || ![0, 100].includes(result.softPedal))
      throw Error('Invalid sound switch setting.');
    if (sound.volumeControlBase !== undefined)
      result.volumeControlBase = readNumber(sound.volumeControlBase, 0, 100);
    return result;
  }

  project.tracks = readArray(data.tracks, 64).map(raw => {
    const trackData = readObject(raw);
    const instrument = readObject(trackData.instrument);
    const trackEnd = data.version === 1 || trackData.sections === undefined ? end : sourceEnd;

    const track: Track = {
      id: readId(trackData.id),
      name: readString(trackData.name),
      instrument: {
        name: readString(instrument.name),
        bankMSB: readNumber(instrument.bankMSB, 0, 127, true),
        bankLSB: readNumber(instrument.bankLSB, 0, 127, true),
        program: readNumber(instrument.program, 0, 127, true),
        isDrum: readBoolean(instrument.isDrum)
      },
      muted: readBoolean(trackData.muted),
      solo: readBoolean(trackData.solo),
      sound: readSound(trackData.sound),
      notes: []
    };

    function readStringProfile(input:unknown) {
      const raw = readObject(input);
      const settings = { ...DEFAULT_ARTICULATION, enabled: readBoolean(raw.enabled) };
      for (const key of Object.keys(DEFAULT_ARTICULATION) as (keyof ArticulationSettings)[]) {
        if (key !== 'enabled' && key !== 'physical') settings[key] = readNumber(raw[key], 0, 100, true);
      }
      if (raw.physical !== undefined) settings.physical = readPhysical(raw.physical);
      return settings;
    }
    if (trackData.drumInRoom !== undefined) track.drumInRoom = readBoolean(trackData.drumInRoom);
    if (trackData.drumClarity !== undefined) track.drumClarity = readNumber(trackData.drumClarity, 0, 100);
    if (trackData.musician !== undefined) track.musician = readMusician(trackData.musician);
    if (trackData.autoPerformance !== undefined) {
      const auto = readObject(trackData.autoPerformance);
      if (auto.style !== 'finger' && auto.style !== 'funk') throw Error('Unknown Auto Performance style.');
      track.autoPerformance = { enabled: readBoolean(auto.enabled), style: auto.style,
        variation: readNumber(auto.variation, 0, 100, true),
        ...(auto.rhythm !== undefined && {rhythm:readBoolean(auto.rhythm)}) };
    }
    if (trackData.articulation !== undefined) track.articulation = readStringProfile(trackData.articulation);
    if (trackData.modelling !== undefined) track.modelling = readModelling(trackData.modelling, readStringProfile);
    if (trackData.excitation !== undefined) track.excitation=readExcitation(trackData.excitation);
    if (trackData.fingerprint !== undefined) track.fingerprint=readFingerprint(trackData.fingerprint);
    const intelligence=readIntelligence(trackData.intelligence);
    if(intelligence)track.intelligence=intelligence;
    if (trackData.stringTiming !== undefined) {
      const timing=readStringTiming(trackData.stringTiming);
      if(timing){
        track.stringTiming=timing;
        const others=readDecisions(timing,trackData.stringTimings);
        if(others)track.stringTimings=others;
      }
    }
    if (trackData.enhancement !== undefined) track.enhancement=readEnhancement(trackData.enhancement);
    if (trackData.gestureTones !== undefined) track.gestureTones=readGestureTones(trackData.gestureTones);
    if (trackData.contour !== undefined) track.contour = readContour(trackData.contour);
    if (trackData.feel !== undefined) {
      const rawFeel = readObject(trackData.feel);
      const feel = {} as Feel;
      for (const key of Object.keys(feelLimits) as (keyof Feel)[])
        feel[key] = readNumber(rawFeel[key], 0, feelLimits[key]);
      track.feel = feel;
    }
    if (trackData.mixEffects !== undefined) track.mixEffects = readEffects(trackData.mixEffects);

    if (trackData.variation !== undefined) {
      const variation = readObject(trackData.variation);
      const alternate = readObject(variation.alternate);
      if (variation.mode !== 'roundRobin' && variation.mode !== 'velocity')
        throw Error('Invalid instrument variation.');
      track.variation = {
        mode: variation.mode,
        threshold: readNumber(variation.threshold, 2, 127, true),
        ...(variation.fade !== undefined && { fade: readNumber(variation.fade, 0, 24, true) }),
        alternate: {
          name: readString(alternate.name),
          program: readNumber(alternate.program, 0, 127, true),
          bankMSB: readNumber(alternate.bankMSB, 0, 127, true),
          bankLSB: readNumber(alternate.bankLSB, 0, 127, true)
        }
      };
    }

    if (trackData.automation !== undefined) {
      track.automation = readAutomation(trackData.automation, trackEnd);
      automationCount += track.automation.length;
      if (automationCount > MAX_AUTOMATION_POINTS)
        throw Error('Project automation point limit reached.');
    }

    if (instrument.bankId !== undefined) {
      const bankId = readString(instrument.bankId);

      if (!/^[a-f0-9]{64}$/.test(bankId))
        throw Error('Invalid instrument bank identity');

      track.instrument.bankId = bankId;
    }

    if (instrument.layout !== undefined) {
      const layout = readString(instrument.layout);
      const layouts: EditorLayout[] = ['keyboard', 'tablature', 'percussion', 'strings', 'melodic', 'mallet'];

      if (!layouts.includes(layout as EditorLayout) || (layout === 'percussion') !== track.instrument.isDrum)
        throw Error('Invalid instrument layout');

      track.instrument.layout = layout as EditorLayout;
    }

    if (instrument.tuning !== undefined) {
      const tuning = readArray(instrument.tuning, 12).map(key => readNumber(key, 0, 127, true));

      if (!tuning.length)
        throw Error('Invalid string tuning');

      track.instrument.tuning = tuning;
    }

    if (trackData.editorBars !== undefined)
      track.editorBars = readNumber(trackData.editorBars, 1, MAX_PROJECT_BARS, true);

    track.notes = readArray(trackData.notes, 20000).map(rawNote => readNote(rawNote, trackEnd));
    if (trackData.sections !== undefined) {
      track.sections = readArray(trackData.sections, MAX_TRACK_SECTIONS).map(rawSection => {
        const section = readObject(rawSection);
        const start = readNumber(section.start, 0, end - 1, true);

        const duration = readNumber(section.duration, 1, end - start, true);
        const sourceStart = data.version === 1 || section.sourceStart === undefined
          ? start : readNumber(section.sourceStart, 0, sourceEnd - duration, true);
        if (sourceStart + duration > sourceEnd)
          throw Error('Section source window exceeds the project limit.');
        const result: ArrangementSection = {
          id: readString(section.id),
          name: readString(section.name),
          start,
          duration,
          ...(data.version === 1 || section.sourceStart !== undefined ? { sourceStart } : {})
        };
        if (section.musician !== undefined) result.musician = readMusician(section.musician);
        if (data.version !== 1 && section.sound !== undefined)
          result.sound = readSound(section.sound);
        if (data.version !== 1 && section.automation !== undefined) {
          result.automation = readAutomation(section.automation, sourceEnd);
          automationCount += result.automation.length;
          if (automationCount > MAX_AUTOMATION_POINTS)
            throw Error('Project automation point limit reached.');
        }
        return result;
      }).sort((left, right) => left.start - right.start);

      const sections = track.sections;

      if (new Set(sections.map(section => section.id)).size !== sections.length)
        throw Error('Duplicate arrangement section ID');

      if (sections.some((section, index) => index > 0 &&
          sections[index - 1].start + sections[index - 1].duration > section.start))
        throw Error('Arrangement sections cannot overlap on a track.');

      // Every note belongs to exactly one section. Check in time order.
      let sectionIndex = 0;
      const orderedNotes = [...track.notes].sort((left, right) => left.start - right.start);

      for (const note of data.version === 1 ? orderedNotes : []) {
        while (sectionIndex < sections.length &&
          sections[sectionIndex].start + sections[sectionIndex].duration <= note.start)
          sectionIndex++;

        const section = sections[sectionIndex];

        if (!section || note.start < section.start ||
            note.start + note.duration > section.start + section.duration)
          throw Error('A note falls outside its arrangement section.');
      }
    }

    const reconstruction=readReconstruction(trackData.reconstruction,track);
    if(reconstruction)track.reconstruction=reconstruction;
    const balance=readBalanceState(trackData.balance);
    if(balance)track.balance=balance;
    const history=readHumanHistory(trackData.humanized,track);
    if(history)track.humanized=history;
    noteCount += track.notes.length;

    if (noteCount > 20000)
      throw Error('Project note limit exceeded');

    return data.version === 1 ? migrateLegacyVolume(track) : track;
  });

  if (!project.tracks.length)
    throw Error('A project needs at least one track');

  if (data.space !== undefined) project.space = readSpace(data.space);
  if (data.ensemble !== undefined) {
    project.ensemble = readEnsemble(data.ensemble);
    if (!project.tracks.some(t=>t.id===project.ensemble!.leader)) project.ensemble.leader = '';
  }
  if (data.patterns !== undefined) {
    let patternNoteCount = 0;

    project.patterns = readArray(data.patterns, 100).map(rawPattern => {
      const pattern = readObject(rawPattern);
      const duration = readNumber(pattern.duration, 1, MAX_PROJECT_TICKS, true);
      const notes = readArray(pattern.notes, 20000).map(rawNote => readNote(rawNote, duration));

      patternNoteCount += notes.length;

      if (!notes.length || patternNoteCount > 20000)
        throw Error('Invalid pattern note count');

      return {
        id: readId(pattern.id),
        name: readString(pattern.name),
        duration,
        percussion: readBoolean(pattern.percussion),
        notes
      };
    });
  }

  if (data.audioTracks !== undefined) {
    const ids = new Set<string>();
    let count = 0;
    function audioId(raw: unknown) {
      const id = readString(raw);
      if (ids.has(id) || !/^[a-zA-Z0-9_-]+$/.test(id)) throw Error('Invalid or duplicate audio ID.');
      ids.add(id);
      return id;
    }
    project.audioTracks = readArray(data.audioTracks, MAX_AUDIO_TRACKS).map(value => {
      const t = readObject(value);
      const sourceSeconds = readNumber(t.sourceSeconds, .001, MAX_AUDIO_SECONDS);
      const clips = readArray(t.clips, MAX_AUDIO_CLIPS).map(value => {
        const c = readObject(value);
        const offset = readNumber(c.offset, 0, sourceSeconds);
        const length = readNumber(c.length, .001, sourceSeconds + 1e-7);
        if (++count > MAX_AUDIO_CLIPS || offset + length > sourceSeconds + 1e-7)
          throw Error('Invalid audio clip bounds or too many clips.');
        return { id: audioId(c.id), tick: readNumber(c.tick, 0, songTicks(project)), offset, length };
      });
      if (!clips.length) throw Error('Audio track has no clips.');
      if (t.sourceId !== undefined && (typeof t.sourceId !== 'string' || !/^[0-9a-f]{64}$/.test(t.sourceId)))
        throw Error('Invalid recording identifier.');
      return { id: audioId(t.id), name: readString(t.name), sourceSeconds, clips,
        ...(typeof t.sourceId === 'string' ? { sourceId:t.sourceId } : {}),
        muted: readBoolean(t.muted), solo: readBoolean(t.solo), volume: readNumber(t.volume, 0, 200) };
    });
  }
  return project;
}
