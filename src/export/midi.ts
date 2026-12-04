import { PPQ, songTicks, audibleTracks, type Note, type Project, type Track } from '../core/project';
import { TempoMap } from '../core/tempo';

interface MidiEvent {
  tick: number;
  order: number;
  bytes: number[];
}

// Standard MIDI File delta times use a variable-length, base-128 integer.
export function variableLength(value: number): number[] {
  if (!Number.isInteger(value) || value < 0 || value > 0x0fffffff)
    throw Error('MIDI delta time exceeds the format limit.');

  const bytes = [value & 127];

  while ((value >>= 7) > 0)
    bytes.unshift((value & 127) | 128);

  return bytes;
}

function integerBytes(value: number, length: number): number[] {
  return Array.from({ length }, (_, index) => (value >>> (8 * (length - index - 1))) & 255);
}

function meta(type: number, data: number[]): number[] {
  return [255, type, ...variableLength(data.length), ...data];
}

function nameEvent(name: string): number[] {
  return meta(3, Array.from(new TextEncoder().encode(name)));
}

function trackChunk(events: MidiEvent[], end: number): Uint8Array {
  const bytes: number[] = [];
  let previous = 0;

  events.sort((left, right) => left.tick - right.tick || left.order - right.order);

  for (const event of events) {
    bytes.push(...variableLength(event.tick - previous), ...event.bytes);
    previous = event.tick;
  }

  bytes.push(...variableLength(Math.max(0, end - previous)), ...meta(47, []));

  return Uint8Array.from([77, 84, 114, 107, ...integerBytes(bytes.length, 4), ...bytes]);
}

function conductor(project: Project): MidiEvent[] {
  const tempo = new TempoMap(project);
  const [numerator, denominator] = project.timeSignature;
  const signature = project.keySignature ?? 'C';
  const sharps = ['C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#'].indexOf(signature);
  const flats = ['C', 'F', 'Bb', 'Eb', 'Ab', 'Db', 'Gb', 'Cb'].indexOf(signature);
  const key = sharps >= 0 ? sharps : -Math.max(0, flats);

  const events: MidiEvent[] = [
    { tick: 0, order: 0, bytes: nameEvent(project.name) },
    { tick: 0, order: 1, bytes: meta(0x58, [numerator, Math.log2(denominator), 24, 8]) },
    { tick: 0, order: 2, bytes: meta(0x59, [key & 255, 0]) }
  ];

  for (const point of tempo.points) {
    const microseconds = Math.round(60000000 / point.bpm);

    events.push({ tick: point.tick, order: 3, bytes: meta(0x51, integerBytes(microseconds, 3)) });
  }

  return events;
}

function controller(value: number): number {
  return Math.round(Math.max(0, Math.min(100, value)) * 127 / 100);
}

function instrumentEvents(track: Track, notes: Note[], port: number, channel: number, audible: boolean): MidiEvent[] {
  const patch = track.instrument;
  const sound = track.sound;
  const events: MidiEvent[] = [
    { tick: 0, order: 0, bytes: nameEvent(track.name) },
    { tick: 0, order: 1, bytes: meta(0x21, [port]) }
  ];

  const settings = [
    [0, patch.bankMSB],
    [32, patch.bankLSB],
    [7, audible ? controller(sound.volume) : 0],
    [10, Math.round((sound.pan + 100) * 127 / 200)],
    [91, controller(sound.reverb)],
    [94, controller(sound.echo)],
    [74, controller(sound.tone)]
  ];

  for (const [control, value] of settings)
    events.push({ tick: 0, order: 2, bytes: [0xb0 | channel, control, value] });

  events.push({ tick: 0, order: 3, bytes: [0xc0 | channel, patch.program] });

  for (const note of notes) {
    events.push({ tick: note.start, order: 5, bytes: [0x90 | channel, note.key, note.velocity] });
    events.push({ tick: note.start + note.duration, order: 4, bytes: [0x80 | channel, note.key, 0] });
  }

  return events;
}

interface MidiLane {
  notes: Note[];
  keyEnds: Map<number, number>;
}

function splitOverlaps(notes: readonly Note[]): MidiLane[] {
  const lanes: MidiLane[] = [];
  const sorted = [...notes].sort((left, right) => left.start - right.start);

  for (const note of sorted) {
    let lane = lanes.find(candidate => (candidate.keyEnds.get(note.key) ?? 0) <= note.start);

    if (!lane) {
      lane = { notes: [], keyEnds: new Map() };
      lanes.push(lane);
    }

    lane.notes.push(note);
    lane.keyEnds.set(note.key, note.start + note.duration);
  }

  return lanes.length ? lanes : [{ notes: [], keyEnds: new Map() }];
}

// The first port uses independent standard MIDI channels, reserving 10 for
// percussion. Additional ports handle more tracks or overlapping unisons.
function allocateMidiChannel(ports: Set<number>[], percussion: boolean) {
  const channels = percussion ? [9] : [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15];

  for (let port = 0; port < ports.length; port++) {
    const channel = channels.find(candidate => !ports[port].has(candidate));

    if (channel !== undefined) {
      ports[port].add(channel);

      return { port, channel };
    }
  }

  if (ports.length >= 128)
    throw Error('MIDI export exceeds the 128-port limit. Reduce overlapping notes or tracks.');

  const channel = channels[0];
  const port = ports.length;

  ports.push(new Set([channel]));

  return { port, channel };
}

// Keep the written score editable. MIDI does not embed SoundFonts or the
// studio-specific repetition and tuning engine.
export function exportMidi(project: Project): Uint8Array<ArrayBuffer> {
  const end = songTicks(project);
  const tracks = [trackChunk(conductor(project), end)];
  const ports: Set<number>[] = [];
  const audibleIds = new Set(audibleTracks(project).map(track => track.id));

  for (const track of project.tracks) {
    for (const lane of splitOverlaps(track.notes)) {
      const { port, channel } = allocateMidiChannel(ports, track.instrument.isDrum);
      const events = instrumentEvents(track, lane.notes, port, channel, audibleIds.has(track.id));

      tracks.push(trackChunk(events, end));
    }
  }

  const header = [77, 84, 104, 100, 0, 0, 0, 6, 0, 1, ...integerBytes(tracks.length, 2), ...integerBytes(PPQ, 2)];
  const file = new Uint8Array(header.length + tracks.reduce((length, track) => length + track.length, 0));

  file.set(header);

  let offset = header.length;

  for (const track of tracks) {
    file.set(track, offset);
    offset += track.length;
  }

  return file;
}
