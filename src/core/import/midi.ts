import { importedPerformance } from '../performance-controls';
import { midiPayload, withEmbeddedProject } from '../embedded-project';
import { additionalSoundDefaults, importedControls, MAX_AUTOMATION_POINTS, resetPerformanceControls, parameterForCC, pitchFromWheel, valueFromCC, PITCH_RANGE, type AutomationPoint, type ImportedSound } from '../automation';
import { importedMeterMap, makeNote, PPQ, MIN_BPM, MAX_BPM, type Note, type TempoChange } from '../project';
import { signatureFromFifths } from '../notation/pitch';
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

interface InstrumentAddress {
  program: number;
  bankMSB: number;
  bankLSB: number;
}

interface ActiveNote extends InstrumentAddress {
  start: number;
  velocity: number;
  track: number;
}

interface MidiLane extends InstrumentAddress {
  track: number;
  port: number;
  channel: number;
  notes: Note[];
}

interface ControllerMessage {
  tick: number;
  command: number;
  first: number;
  second: number;
}

interface ChannelMessage extends ControllerMessage {
  track: number;
  port: number;
  channel: number;
}

interface ChannelState {
  address: InstrumentAddress;
  pendingMSB: number;
  pendingLSB: number;
  active: Map<number, ActiveNote[]>;
  sustained: { key: number; note: ActiveNote }[];
  pedal: boolean;
  lastTick: number;
}

// MIDI controller messages that do not map to the current Soundboard.
const controllerNames: Readonly<Record<number, string>> = {
  0: 'Bank Select MSB', 2: 'Breath', 4: 'Foot', 5: 'Portamento Time',
  6: 'Data Entry MSB', 8: 'Balance', 32: 'Bank Select LSB',
  38: 'Data Entry LSB', 64: 'Sustain', 65: 'Portamento', 66: 'Sostenuto',
  67: 'Soft Pedal', 68: 'Legato Footswitch', 69: 'Hold 2',
  71: 'Resonance', 72: 'Release Time', 73: 'Attack Time', 75: 'Decay Time',
  76: 'Vibrato Rate', 77: 'Vibrato Depth', 78: 'Vibrato Delay',
  84: 'Portamento Control', 92: 'Tremolo', 93: 'Chorus', 95: 'Phaser',
  96: 'Data Increment', 97: 'Data Decrement', 120: 'All Sound Off',
  121: 'Reset All Controllers', 122: 'Local Control', 123: 'All Notes Off',
  124: 'Omni Off', 125: 'Omni On', 126: 'Mono On', 127: 'Poly On'
};

function controllerLabel(controller: number): string {
  const name = controllerNames[controller];
  const coarse = controller >= 32 && controller < 64 ? parameterForCC(controller - 32) : undefined;

  return `CC ${controller}${name ? ` (${name})` : coarse ? ` (${coarse} fine/LSB)` : ''}`;
}

// A damaged or unusual file may contain thousands of different parameter
// identifiers. Bound the visible diagnostic inventory, not the music data.
const MAX_COMPATIBILITY_DETAILS = 64;
function reportCompatibility(details: Set<string>, message: string) {
  if (details.has(message))
    return;

  if (details.size < MAX_COMPATIBILITY_DETAILS)
    details.add(message);
  else
    details.add('Additional compatibility details omitted.');
}

// Format-1 files can put a channel's controller events in a separate MTrk.
// A MIDI port/channel, not an MTrk, is the scope of controller state.
function channelAutomation(messages: ControllerMessage[], warnings: Set<string>, details: Set<string>) {
  const points = new Map<string, AutomationPoint>();
  const state = { wheel: 8192, semitones: 2, cents: 0, rpnMSB: 127, rpnLSB: 127,
    nrpnMSB: 127, nrpnLSB: 127, family: 'RPN' as 'RPN' | 'NRPN' };
  const defaults: ImportedSound = {};

  function put(parameter: AutomationPoint['parameter'], value: number, tick: number) {
    points.set(`${parameter}:${tick}`, { parameter, tick, value, curve: 'step' });
    if (points.size > MAX_AUTOMATION_POINTS)
      throw Error('MIDI exceeds the automation point limit (20,000).');
    if (parameter === 'volume') defaults.volume = 100 * 100 / 127;
    if (parameter === 'pan') defaults.pan = 0;
    if (parameter === 'tone') defaults.tone = 64 * 100 / 127;
    if (parameter === 'reverb') defaults.reverb = 0;
    if (parameter === 'echo') defaults.echo = 0;
    if (parameter in additionalSoundDefaults) {
      const key = parameter as keyof typeof additionalSoundDefaults;
      defaults[key] = additionalSoundDefaults[key];
    }
  }

  function pitch(tick: number) {
    const range = state.semitones + state.cents / 100;
    if (range > PITCH_RANGE)
      warnings.add('Pitch-bend ranges above 48 semitones are clipped when necessary.');
    put('pitch', pitchFromWheel(state.wheel, range), tick);
  }

  function dataEntry(controller: number, value: number, tick: number) {
    const registered = state.family === 'RPN';
    const msb = registered ? state.rpnMSB : state.nrpnMSB;
    const lsb = registered ? state.rpnLSB : state.nrpnLSB;

    if (registered && msb === 0 && lsb === 0 && (controller === 6 || controller === 38)) {
      if (controller === 6) state.semitones = value;
      else state.cents = Math.min(99, value);
      if (state.wheel !== 8192) pitch(tick);
    } else if (registered && msb === 127 && lsb === 127) {
      reportCompatibility(details, `${controllerLabel(controller)} without a selected ${state.family} is not interpreted.`);
    } else {
      const name = registered && msb === 0 ? ({ 0: 'pitch-bend sensitivity', 1: 'fine tuning', 2: 'coarse tuning', 3: 'tuning program', 4: 'tuning bank', 5: 'modulation depth' } as Record<number, string>)[lsb] : undefined;
      reportCompatibility(details, `${state.family} ${msb}:${lsb}${name ? ` (${name})` : ''} via ${controllerLabel(controller)} is not imported.`);
    }
  }

  for (const { tick, command, first, second } of messages.sort((a, b) => a.tick - b.tick)) {
    if (command === 0xe) {
      state.wheel = first | second << 7;
      pitch(tick);
      continue;
    }

    if (command === 0xd) {
      put('pressure', valueFromCC('pressure', first), tick);
      continue;
    }

    const parameter = parameterForCC(first);
    if (parameter) {
      put(parameter, valueFromCC(parameter, second), tick);
    } else if (first === 101 || first === 100) {
      if (state.family === 'NRPN') state.rpnMSB = state.rpnLSB = 127;
      state.family = 'RPN';
      if (first === 101) state.rpnMSB = second;
      else state.rpnLSB = second;
    } else if (first === 99 || first === 98) {
      if (state.family === 'RPN') state.nrpnMSB = state.nrpnLSB = 127;
      state.family = 'NRPN';
      state.rpnMSB = state.rpnLSB = 127;
      if (first === 99) state.nrpnMSB = second;
      else state.nrpnLSB = second;
    } else if (first === 6 || first === 38 || first === 96 || first === 97) {
      dataEntry(first, second, tick);
    } else if (first === 121) {
      state.wheel = 8192;
      state.family = 'RPN';
      state.rpnMSB = state.rpnLSB = state.nrpnMSB = state.nrpnLSB = 127;
      for (const [parameter, value] of resetPerformanceControls)
        put(parameter, value, tick);
      reportCompatibility(details, 'CC 121 (Reset All Controllers): modeled performance controllers reset and sustain released; mixer, bank and shaping values retained. Unmodeled controller resets are not reconstructed.');
    } else if ([0, 32, 64, 120, 123, 124, 125, 126, 127].includes(first)) {
      // Address changes, sustain and note-ending messages are interpreted in
      // chronological order by the channel note pass below.
      continue;
    } else {
      const label = controllerLabel(first);
      reportCompatibility(details, `${label} is not imported.`);
    }
  }

  return importedControls([...points.values()], defaults);
}

export function parseMidi(bytes: Uint8Array, title = 'Imported MIDI'): ImportedScore {
  if (bytes.length > MAX_IMPORT_BYTES)
    throw Error('MIDI file is too large.');

  return withEmbeddedProject(midiPayload(bytes), () => readMidiTracks(bytes, title));
}

function readMidiTracks(bytes: Uint8Array, title: string): ImportedScore {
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
  const compatibility = new Set<string>();
  const tempoByTick = new Map<number, number>();
  const meters = new Map<number, [number, number]>();
  const keys = new Map<number, string>();
  let lastNoteEnd = 0;
  let noteCount = 0;
  let startedCount = 0;
  const channelEvents: ChannelMessage[] = [];
  const trackNames: string[] = [];
  const trackEnds: number[] = [];
  const messages = new Map<string, ControllerMessage[]>();
  const partChannels: string[] = [];
  let duration = 0;

  for (let trackIndex = 0; trackIndex < trackCount; trackIndex++) {
    if (reader.tag() !== 'MTrk')
      throw Error('Expected MIDI track chunk.');

    const track = new MidiReader(reader.take(reader.integer(4)));
    const localTempos = new Map<number, number>();
    let tick = 0;
    let runningStatus = 0;
    let trackName = '';
    let port = 0;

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

        if (type === 0x21 && data.length === 1) {
          port = data[0];
        }
        if (type === 3)
          trackName = new TextDecoder().decode(data).trim().slice(0, 170);

        if (type === 0x51 && data.length === 3) {
          const micros = data[0] * 65536 + data[1] * 256 + data[2];
          const bpm = 60000000 / micros;

          if (bpm >= MIN_BPM && bpm <= MAX_BPM)
            localTempos.set(toTicks(tick), bpm);
          else
            warnings.add('Tempos outside the studio range were ignored.');
        }

        if (type === 0x58 && data.length >= 2) {
          const beats = data[0];
          const denominator = 2 ** data[1];

          if (beats >= 1 && beats <= 12 && [2, 4, 8, 16].includes(denominator)) {
            if (!meters.has(toTicks(tick)))
              meters.set(toTicks(tick), [beats, denominator]);
          } else {
            warnings.add('An unsupported MIDI time signature was ignored.');
          }
        }

        if (type === 0x59 && data.length === 2) {
          const fifths = data[0] > 127 ? data[0] - 256 : data[0];
          const signature = signatureFromFifths(fifths);

          if (signature && !keys.has(toTicks(tick)))
            keys.set(toTicks(tick), signature);
        }

        continue;
      }

      if (status === 0xf0 || status === 0xf7) {
        runningStatus = 0;
        track.take(track.variable());
        reportCompatibility(compatibility, 'MIDI System Exclusive (SysEx) messages are not interpreted; device-specific settings may differ.');
        continue;
      }

      if (status >= 0xf0)
        throw Error('Unsupported MIDI system event.');

      runningStatus = status;
      const command = status >> 4;
      const channel = status & 15;
      const first = track.dataByte();
      const second = command === 0xc || command === 0xd ? 0 : track.dataByte();

      if (command === 9 && second > 0 && ++startedCount > MAX_IMPORT_NOTES)
        throw Error('MIDI exceeds 20,000 notes.');

      if (command === 0xa) {
        reportCompatibility(compatibility, 'Polyphonic key pressure (aftertouch) is not imported.');
        continue;
      }

      // Keep track order for simultaneous messages. Sorting by raw source
      // ticks first avoids changing event order when converting divisions.
      if (channelEvents.length >= MAX_AUTOMATION_POINTS * 8 + MAX_IMPORT_NOTES * 2)
        throw Error('MIDI channel event limit exceeded.');
      channelEvents.push({ tick, track: trackIndex, port, channel, command, first, second });
    }

    for (const [position, bpm] of localTempos) {
      if (!tempoByTick.has(position))
        tempoByTick.set(position, bpm);
      else if (tempoByTick.get(position) !== bpm)
        warnings.add('Conflicting tempo events at the same tick; the first track takes precedence.');
    }

    trackNames.push(trackName || `Track ${trackIndex + 1}`);
    trackEnds.push(tick);
    duration = Math.max(duration, toTicks(tick));
  }

  // Format-1 tracks are organizational containers, not independent MIDI
  // channels. Merge note, bank, program and pedal messages by time across
  // tracks while retaining the source track of each note for the UI.
  const channels = new Map<string, ChannelState>();
  const lanes = new Map<string, MidiLane>();

  function finishNote(port: number, channel: number, key: number, note: ActiveNote, tick: number) {
    const { track, program, bankMSB, bankLSB } = note;
    const laneId = `${track}:${port}:${channel}:${bankMSB}:${bankLSB}:${program}`;
    const lane = lanes.get(laneId) ?? { track, port, channel, program, bankMSB, bankLSB, notes: [] };
    const start = toTicks(note.start);
    const end = Math.max(start + 1, toTicks(tick));
    lane.notes.push(makeNote(key, start, end - start, note.velocity));
    lanes.set(laneId, lane);
    lastNoteEnd = Math.max(lastNoteEnd, end);
    if (++noteCount > MAX_IMPORT_NOTES)
      throw Error('MIDI exceeds 20,000 notes.');
    if (lanes.size > MAX_IMPORT_PARTS)
      throw Error('MIDI exceeds 64 instrument parts.');
  }

  for (const event of channelEvents.sort((a, b) => a.tick - b.tick)) {
    const { tick, track, port, channel, command, first, second } = event;
    const identity = `${port}:${channel}`;
    let state = channels.get(identity);
    if (!state) {
      state = { address: { program: 0, bankMSB: 0, bankLSB: 0 }, pendingMSB: 0, pendingLSB: 0,
        active: new Map(), sustained: [], pedal: false, lastTick: 0 };
      channels.set(identity, state);
    }
    state.lastTick = tick;
    const current = state;

    function closeNote(key: number, note: ActiveNote, force = false) {
      if (current.pedal && !force && channel !== 9)
        current.sustained.push({ key, note });
      else
        finishNote(port, channel, key, note, tick);
    }

    function releasePedal() {
      current.pedal = false;
      for (const held of current.sustained)
        finishNote(port, channel, held.key, held.note, tick);
      current.sustained = [];
    }

    if (command === 0xc) {
      state.address = { program: first, bankMSB: state.pendingMSB, bankLSB: state.pendingLSB };
    } else if (command === 9 && second > 0) {
      const queue = state.active.get(first) ?? [];
      queue.push({ ...state.address, start: tick, velocity: second, track });
      state.active.set(first, queue);
    } else if (command === 8 || command === 9) {
      const queue = state.active.get(first);
      if (queue?.length) {
        // Prefer a note from the originating MTrk for overlapping unisons;
        // otherwise accept a cross-track note-off on the same MIDI channel.
        const index = Math.max(0, queue.findIndex(note => note.track === track));
        closeNote(first, queue.splice(index, 1)[0]);
        if (!queue.length) state.active.delete(first);
      }
    } else if (command === 0xb) {
      if (first === 0) state.pendingMSB = second;
      else if (first === 32) state.pendingLSB = second;
      else if (first === 64) {
        if (second >= 64 && channel !== 9) state.pedal = true;
        else releasePedal();
      } else if (first === 121) {
        releasePedal();
      } else if (first === 120 || first >= 123) {
        const immediate = first === 120;
        for (const [key, notes] of state.active)
          for (const note of notes) closeNote(key, note, immediate);
        state.active.clear();
        if (immediate) {
          // CC120 cuts sounding notes, but not the pedal controller state.
          for (const held of state.sustained)
            finishNote(port, channel, held.key, held.note, tick);
          state.sustained = [];
          reportCompatibility(compatibility, 'CC 120 (All Sound Off): notes are ended immediately; synthesizer release/effect tails may remain.');
        } else if (first !== 123) {
          reportCompatibility(compatibility, `${controllerLabel(first)}: notes released; channel mode changes are not modeled.`);
        }
      }
    }

    if (command === 0xb || command === 0xe || command === 0xd) {
      const list = messages.get(identity) ?? [];
      list.push({ tick: toTicks(tick), command, first, second });
      messages.set(identity, list);
    }
  }

  for (const [identity, state] of channels) {
    const [port, channel] = identity.split(':').map(Number);
    if (state.active.size || state.sustained.length)
      warnings.add('Unreleased or sustained MIDI notes were ended at the track boundary.');
    for (const [key, notes] of state.active)
      for (const note of notes)
        finishNote(port, channel, key, note, trackEnds[note.track]);
    for (const held of state.sustained)
      finishNote(port, channel, held.key, held.note, Math.max(trackEnds[held.note.track], state.lastTick));
    if (state.pendingMSB !== state.address.bankMSB || state.pendingLSB !== state.address.bankLSB)
      reportCompatibility(compatibility, 'A Bank Select without a following Program Change leaves the previous instrument active.');
  }

  const perTrack = new Map<number, number>();
  for (const lane of lanes.values()) perTrack.set(lane.track, (perTrack.get(lane.track) ?? 0) + 1);
  for (const lane of [...lanes.values()].sort((a, b) => a.track - b.track)) {
    const name = trackNames[lane.track];
    const address = lane.bankMSB || lane.bankLSB ? ` · Bank ${lane.bankMSB}:${lane.bankLSB}` : '';
    partChannels.push(`${lane.port}:${lane.channel}`);
    parts.push({
      name: perTrack.get(lane.track)! > 1 ? `${name} · Ch ${lane.channel + 1} / ${lane.program + 1}${address}`.slice(0, 200) : name,
      notes: lane.notes.sort((a, b) => a.start - b.start || a.key - b.key),
      percussion: lane.channel === 9,
      program: lane.program,
      bankMSB: lane.bankMSB,
      bankLSB: lane.bankLSB,
      duration: Math.max(toTicks(trackEnds[lane.track]), ...lane.notes.map(note => note.start + note.duration))
    });
  }

  if (!parts.length)
    throw Error('No MIDI notes were found.');

  const settingsByChannel = new Map<string, ReturnType<typeof channelAutomation>>();
  let importedPointCount = 0;
  for (const [index, part] of parts.entries()) {
    const identity = partChannels[index];
    let settings = settingsByChannel.get(identity);
    if (!settings) {
      settings = channelAutomation(messages.get(identity) ?? [], warnings, compatibility);
      settingsByChannel.set(identity, settings);
    }
    importedPointCount += settings.automation.length;
    if (importedPointCount > MAX_AUTOMATION_POINTS)
      throw Error('Imported MIDI parts exceed the automation point limit (20,000).');
    part.sound = { ...settings.sound };
    part.automation = settings.automation.map(point => ({ ...point }));
    // Placement into an existing track may copy only notes. Carry evidence
    // of performance, without treating a neutral reset as a written gesture.
    if(importedPerformance(part.automation,part.sound,part.notes))
      for(const note of part.notes)note.writtenControl=true;
    part.duration = Math.max(part.duration, ...part.automation.map(point => point.tick + 1));
  }

  const tempos: TempoChange[] = [...tempoByTick].map(([tick, bpm]) => ({ tick, bpm }));
  tempos.sort((left, right) => left.tick - right.tick);

  const meter = meters.get(0) ?? [4, 4] as [number, number];
  const keySignature = keys.get(0);

  const end = Math.max(duration, ...parts.map(part => part.duration));
  const { meterChanges, ignored } = importedMeterMap(meter, [...meters].map(([tick, timeSignature]) => ({ tick, timeSignature })), end);
  if (ignored)
    warnings.add('Some MIDI time signatures are off a full-measure boundary. Their note timing is preserved; verify the bar lines.');

  if ([...keys.values()].some(value => value !== keySignature))
    warnings.add('Later key signature changes are not displayed; MIDI pitches are preserved.');

  if (duration - lastNoteEnd > 32 * PPQ)
    warnings.add('The MIDI includes substantial silence after its last note. The source timeline length is retained.');

  return {
    title,
    parts,
    warnings: [...warnings],
    ...(compatibility.size ? { compatibility: [...compatibility] } : {}),
    meter,
    meterChanges,
    keySignature,
    tempos,
    duration: end
  };
}
