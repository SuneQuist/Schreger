import { makeNote, PPQ, type Note, type TempoChange } from '../project';
import { MAX_IMPORT_BYTES, MAX_IMPORT_NOTES, MAX_IMPORT_PARTS, type ImportedScore, type ImportedPart } from './types';

class MidiReader {
  position = 0;

  constructor(private readonly bytes: Uint8Array) {}

  get remaining() {
    return this.bytes.length - this.position;
  }

  byte(): number {
    if (!this.remaining)
      throw Error('Unexpected end of MIDI file.');

    return this.bytes[this.position++];
  }

  take(length: number): Uint8Array {
    if (length < 0 || length > this.remaining)
      throw Error('Truncated MIDI chunk.');

    const result = this.bytes.subarray(this.position, this.position + length);

    this.position += length;

    return result;
  }

  integer(length: number): number {
    let value = 0;

    for (let index = 0; index < length; index++)
      value = value * 256 + this.byte();

    return value;
  }

  variable(): number {
    let value = 0;

    for (let index = 0; index < 4; index++) {
      const byte = this.byte();
      value = value * 128 + (byte & 127);

      if (!(byte & 128))
        return value;
    }

    throw Error('Invalid MIDI variable-length integer.');
  }

  dataByte(): number {
    const value = this.byte();

    if (value > 127)
      throw Error('Invalid MIDI data byte.');

    return value;
  }

  tag(): string {
    return String.fromCharCode(...this.take(4));
  }
}

interface ActiveNote {
  start: number;
  velocity: number;
  program: number;
}

interface MidiLane {
  channel: number;
  program: number;
  notes: Note[];
}

export function parseMidi(bytes: Uint8Array, title = 'Imported MIDI'): ImportedScore {
  if (bytes.length > MAX_IMPORT_BYTES)
    throw Error('MIDI file is too large.');

  const reader = new MidiReader(bytes);

  if (reader.tag() !== 'MThd')
    throw Error('Invalid MIDI header.');

  const header = new MidiReader(reader.take(reader.integer(4)));
  const format = header.integer(2);
  const trackCount = header.integer(2);
  const division = header.integer(2);

  if (format > 1 || !trackCount || trackCount > 256 || !division || division & 0x8000)
    throw Error('Only PPQ-based MIDI formats 0 and 1 are supported.');

  const toTicks = (tick: number) => Math.round(tick * PPQ / division);
  const parts: ImportedPart[] = [];
  const warnings = new Set<string>();
  const tempoByTick = new Map<number, number>();
  let meter: [number, number] | undefined;
  let noteCount = 0;
  let startedCount = 0;
  let duration = 0;

  for (let trackIndex = 0; trackIndex < trackCount; trackIndex++) {
    if (reader.tag() !== 'MTrk')
      throw Error('Expected MIDI track chunk.');

    const track = new MidiReader(reader.take(reader.integer(4)));
    const programs = new Array<number>(16).fill(0);
    const active = new Map<string, ActiveNote[]>();
    const lanes = new Map<string, MidiLane>();
    let tick = 0;
    let runningStatus = 0;
    let trackName = '';

    function closeNote(channel: number, key: number) {
      const identity = `${channel}:${key}`;
      const queue = active.get(identity);
      const started = queue?.shift();

      if (!started)
        return;

      if (!queue?.length)
        active.delete(identity);

      const laneId = `${channel}:${started.program}`;
      const lane = lanes.get(laneId) ?? { channel, program: started.program, notes: [] };
      const start = toTicks(started.start);
      const end = toTicks(tick);

      lane.notes.push(makeNote(key, start, Math.max(1, end - start), started.velocity));
      lanes.set(laneId, lane);
      noteCount++;

      if (noteCount > MAX_IMPORT_NOTES)
        throw Error('MIDI exceeds 20,000 notes.');
    }

    while (track.remaining) {
      tick += track.variable();

      if (!Number.isSafeInteger(tick))
        throw Error('MIDI timeline is too long.');

      let status = track.byte();

      if (status < 128) {
        if (!runningStatus)
          throw Error('MIDI running status has no preceding event.');

        track.position--;
        status = runningStatus;
      }

      if (status === 0xff) {
        runningStatus = 0;
        const type = track.byte();
        const data = track.take(track.variable());

        if (type === 0x2f)
          break;

        if (type === 3)
          trackName = new TextDecoder().decode(data).trim().slice(0, 170);

        if (type === 0x51 && data.length === 3) {
          const micros = data[0] * 65536 + data[1] * 256 + data[2];
          const bpm = 60000000 / micros;

          if (bpm >= 30 && bpm <= 300)
            tempoByTick.set(toTicks(tick), bpm);
          else
            warnings.add('Tempos outside the studio range were ignored.');
        }

        if (type === 0x58 && data.length >= 2) {
          const beats = data[0];
          const denominator = 2 ** data[1];

          if (beats >= 1 && beats <= 12 && [2, 4, 8, 16].includes(denominator)) {
            meter ??= [beats, denominator];

            if (meter[0] !== beats || meter[1] !== denominator)
              warnings.add('Meter changes were not applied to the project.');
          }
        }

        continue;
      }

      if (status === 0xf0 || status === 0xf7) {
        runningStatus = 0;
        track.take(track.variable());
        continue;
      }

      if (status >= 0xf0)
        throw Error('Unsupported MIDI system event.');

      runningStatus = status;
      const command = status >> 4;
      const channel = status & 15;
      const first = track.dataByte();
      const second = command === 0xc || command === 0xd ? 0 : track.dataByte();

      if (command === 0xc) {
        programs[channel] = first;
      } else if (command === 9 && second > 0) {
        startedCount++;

        if (startedCount > MAX_IMPORT_NOTES)
          throw Error('MIDI exceeds 20,000 notes.');

        const identity = `${channel}:${first}`;
        const queue = active.get(identity) ?? [];

        queue.push({ start: tick, velocity: second, program: programs[channel] });
        active.set(identity, queue);

      } else if (command === 8 || command === 9) {
        closeNote(channel, first);
      } else if (command === 0xb || command === 0xe || command === 0xa || command === 0xd) {
        warnings.add('Controller, sustain pedal, pitch bend and expression events are not imported.');
      }
    }

    if (active.size) {
      warnings.add('Unreleased MIDI notes were ended at the track boundary.');

      for (const [identity, queue] of active) {
        const [channel, key] = identity.split(':').map(Number);

        while (queue.length)
          closeNote(channel, key);
      }
    }

    const trackDuration = toTicks(tick);
    duration = Math.max(duration, trackDuration);

    for (const lane of lanes.values()) {
      const name = trackName || `Track ${trackIndex + 1}`;
      const percussion = lane.channel === 9;

      parts.push({
        name: lanes.size > 1 ? `${name} · Ch ${lane.channel + 1} / ${lane.program + 1}` : name,
        notes: lane.notes.sort((left, right) => left.start - right.start || left.key - right.key),
        percussion,
        program: lane.program,
        duration: Math.max(trackDuration, ...lane.notes.map(note => note.start + note.duration))
      });

      if (parts.length > MAX_IMPORT_PARTS)
        throw Error('MIDI exceeds 64 instrument parts.');
    }
  }

  if (!parts.length)
    throw Error('No MIDI notes were found.');

  const tempos: TempoChange[] = [...tempoByTick].map(([tick, bpm]) => ({ tick, bpm }));
  tempos.sort((left, right) => left.tick - right.tick);

  return {
    title,
    parts,
    warnings: [...warnings],
    meter,
    tempos,
    duration: Math.max(duration, ...parts.map(part => part.duration))
  };
}
