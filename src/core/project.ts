export const PPQ = 960;
export const MAX_PROJECT_BARS = 512;
export const MAX_TRACK_SECTIONS = 20000;

// The largest supported meter is 12/2 (24 quarter-note beats per bar).
export const MAX_PROJECT_TICKS = MAX_PROJECT_BARS * 24 * PPQ;
export const VERSION = 1;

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
  id: string;
  key: number;
  start: number;
  duration: number;
  velocity: number;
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
  pan: number;
  reverb: number;
  echo: number;
  pitch: number;
  tone: number;
  repetition: Repetition;
}

// Sections describe ranges of the shared track notes, not duplicate note data.
export interface ArrangementSection {
  id: string;
  name: string;
  start: number;
  duration: number;
}

export interface Track {
  id: string;
  name: string;
  instrument: Patch;
  notes: Note[];
  sections?: ArrangementSection[];

  // User-requested minimum editor length, independent of occupied sections.
  editorBars?: number;
  sound: SoundSettings;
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

export interface Project {
  version: 1;
  name: string;
  bpm: number;
  timeSignature: [number, number];
  keySignature?: string;
  tempoChanges?: TempoChange[];
  bars: number;
  seed: number;
  masterVolume: number;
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

export const barTicks = (project: Project) => PPQ * 4 * project.timeSignature[0] / project.timeSignature[1];

export const songTicks = (project: Project) => project.bars * barTicks(project);

export const ticksToSeconds = (ticks: number, bpm: number) => ticks * 60 / (PPQ * bpm);

export const secondsToTicks = (seconds: number, bpm: number) => seconds * PPQ * bpm / 60;

export const defaultSound = (): SoundSettings => ({
  volume: 80,
  pan: 0,
  reverb: 20,
  echo: 0,
  pitch: 0,
  tone: 50,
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

export function makeNote(key: number, start: number, duration: number, velocity = 100): Note {
  return {
    id: uid(),
    key,
    start,
    duration,
    velocity
  };
}

export function updateTrack(project: Project, id: string, update: (track: Track) => Track): Project {
  return { ...project, tracks: project.tracks.map(track => track.id === id ? update(track) : track) };
}

export function audibleTracks(project: Project): Track[] {
  const solo = project.tracks.some(track => track.solo && !track.muted);

  return project.tracks.filter(track => !track.muted && (!solo || track.solo));
}

export function demoProject(presets: Patch[]): Project {
  const findPreset = (program: number, name: string, drum = false) =>
    presets.find(preset =>
      !preset.bankId &&
      preset.program === program &&
      preset.bankMSB === 0 &&
      preset.bankLSB === 0 &&
      preset.isDrum === drum
    ) ?? (drum ? presets.find(preset => !preset.bankId && preset.isDrum) : undefined)
      ?? gm(program, name, drum);

  const project = createProject();

  project.name = 'First session';
  project.bars = 2;
  project.bpm = 108;

  const piano = makeTrack(findPreset(0, 'Grand Piano'));
  const bass = makeTrack(findPreset(33, 'Fingered Bass'));
  const drums = makeTrack(findPreset(0, 'Standard Kit', true));
  const chords = [[60, 64, 67], [57, 60, 64], [53, 57, 60], [55, 59, 62]];

  chords.forEach((chord, chordIndex) => {
    const start = chordIndex * 2 * PPQ;

    for (const key of chord)
      piano.notes.push(makeNote(key, start, PPQ * 1.7, 85));
  });
  [36, 33, 41, 43].forEach((key, beatIndex) => {
    bass.notes.push(makeNote(key, beatIndex * 2 * PPQ, PPQ * .85, 90));
    bass.notes.push(makeNote(key, beatIndex * 2 * PPQ + PPQ, PPQ * .85, 75));
  });

  for (let beatIndex = 0; beatIndex < 8; beatIndex++) {
    drums.notes.push(makeNote(beatIndex % 2 ? 38 : 36, beatIndex * PPQ, PPQ / 4, 95));

    for (let subdivision = 0; subdivision < 2; subdivision++)
      drums.notes.push(makeNote(42, beatIndex * PPQ + subdivision * PPQ / 2, PPQ / 8, subdivision ? 62 : 80));
  }

  bass.sound.volume = 70;
  drums.sound.volume = 65;
  piano.sound.reverb = 25;
  project.tracks = [piano, bass, drums];

  return project;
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

  if (data.version !== VERSION)
    throw Error('Unsupported project version');

  const meter = readArray(data.timeSignature, 2);

  if (meter.length !== 2)
    throw Error('Invalid time signature');

  const denominator = readNumber(meter[1], 1, 16, true);

  if (![2, 4, 8, 16].includes(denominator))
    throw Error('Invalid time signature');

  const project: Project = {
    version: 1,
    name: readString(data.name),
    bpm: readNumber(data.bpm, 30, 300),
    timeSignature: [readNumber(meter[0], 1, 12, true), denominator],
    bars: readNumber(data.bars, 1, MAX_PROJECT_BARS, true),
    seed: readNumber(data.seed, 0, 4294967295, true),
    masterVolume: readNumber(data.masterVolume, 0, 100),
    tracks: []
  };

  if (data.keySignature !== undefined) {
    const signature = readString(data.keySignature);

    if (!/^(?:C|G|D|A|E|B|F#|C#|F|Bb|Eb|Ab|Db|Gb|Cb)$/.test(signature))
      throw Error('Invalid key signature');

    project.keySignature = signature;
  }

  const end = songTicks(project);

  if (data.tempoChanges !== undefined) {
    project.tempoChanges = readArray(data.tempoChanges, 256).map(rawChange => {
      const change = readObject(rawChange);

      return {
        tick: readNumber(change.tick, 1, end - 1, true),
        bpm: readNumber(change.bpm, 30, 300)
      };
    });

    const changes = project.tempoChanges;

    if (changes.some((change, index) => index > 0 && change.tick <= changes[index - 1].tick))
      throw Error('Tempo changes must have unique, increasing positions.');
  }

  const ids = new Set<string>();
  let noteCount = 0;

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
      velocity: readNumber(noteData.velocity, 1, 127, true)
    };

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

    return note;
  }

  project.tracks = readArray(data.tracks, 64).map(raw => {
    const trackData = readObject(raw);
    const instrument = readObject(trackData.instrument);
    const sound = readObject(trackData.sound);
    const repetition = readObject(sound.repetition);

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
      sound: {
        volume: readNumber(sound.volume, 0, 100),
        pan: readNumber(sound.pan, -100, 100),
        reverb: readNumber(sound.reverb, 0, 100),
        echo: readNumber(sound.echo, 0, 100),
        pitch: readNumber(sound.pitch, -12, 12),
        tone: readNumber(sound.tone, 0, 100),
        repetition: {
          voices: readNumber(repetition.voices, 1, 16, true),
          offsetMs: readNumber(repetition.offsetMs, 0, 200),
          random: readBoolean(repetition.random)
        }
      },
      notes: []
    };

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

    track.notes = readArray(trackData.notes, 20000).map(rawNote => readNote(rawNote, end));
    if (trackData.sections !== undefined) {
      track.sections = readArray(trackData.sections, MAX_TRACK_SECTIONS).map(rawSection => {
        const section = readObject(rawSection);
        const start = readNumber(section.start, 0, end - 1, true);

        return {
          id: readString(section.id),
          name: readString(section.name),
          start,
          duration: readNumber(section.duration, 1, end - start, true)
        };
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

      for (const note of orderedNotes) {
        while (sectionIndex < sections.length &&
          sections[sectionIndex].start + sections[sectionIndex].duration <= note.start)
          sectionIndex++;

        const section = sections[sectionIndex];

        if (!section || note.start < section.start ||
            note.start + note.duration > section.start + section.duration)
          throw Error('A note falls outside its arrangement section.');
      }
    }

    noteCount += track.notes.length;

    if (noteCount > 20000)
      throw Error('Project note limit exceeded');

    return track;
  });

  if (!project.tracks.length)
    throw Error('A project needs at least one track');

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

  return project;
}
