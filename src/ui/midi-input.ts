import { parameterForCC, pitchFromWheel, resetPerformanceControls, valueFromCC, type AutomationParameter } from '../core/automation';

// A single Realistic instrument receives note messages from connected MIDI
// inputs. Device/channel/key identities keep independent held notes separate.
interface ActiveNote {
  port: string;
  channel: number;
  released: boolean;
}

export class MidiInputRouter {
  private held = new Map<string, ActiveNote>();
  private sustain = new Set<string>();
  private bends = new Map<string, { wheel: number; semitones: number; cents: number; msb: number; lsb: number }>();

  constructor(
    private press: (id: string, key: number, velocity: number) => void,
    private release: (id: string) => void,
    private control?: (parameter: AutomationParameter, value: number) => void
  ) { }

  private releaseNote(id: string) {
    if (this.held.delete(id))
      this.release(id);
  }

  clear(port?: string, channel?: number) {
    for (const [id, note] of this.held) {
      if ((port === undefined || note.port === port) && (channel === undefined || note.channel === channel))
        this.releaseNote(id);
    }

    if (port !== undefined) {
      let reset = false;
      for (const id of this.bends.keys()) {
        const [device, midiChannel] = JSON.parse(id);
        if (device === port && (channel === undefined || channel === midiChannel)) {
          this.bends.delete(id);
          reset = true;
        }
      }
      if (reset) {
        for (const [parameter, value] of resetPerformanceControls)
          this.control?.(parameter, value);
      }
    }

    if (port === undefined) {
      this.sustain.clear();
    } else if (channel !== undefined) {
      this.sustain.delete(JSON.stringify([port, channel]));
    } else {
      for (const id of this.sustain) {
        if (JSON.parse(id)[0] === port)
          this.sustain.delete(id);
      }
    }
  }

  message(port: string, data: ArrayLike<number>) {
    if (data.length < 2)
      return;

    const status = data[0];
    const command = status & 0xf0;
    const channel = status & 0x0f;
    const key = data[1];
    const value = data[2] ?? 0;

    if (status < 0x80 || status >= 0xf0 || key > 127 || value > 127 || key < 0 || value < 0 || command !== 0xd0 && data.length < 3)
      return;

    const group = JSON.stringify([port, channel]);
    const id = `midi:${JSON.stringify([port, channel, key])}`;

    if (command === 0x90 && value > 0) {
      this.releaseNote(id);
      this.held.set(id, { port, channel, released: false });
      this.press(id, key, value);
    } else if (command === 0x80 || command === 0x90) {
      const note = this.held.get(id);

      if (note && this.sustain.has(group))
        note.released = true;
      else
        this.releaseNote(id);
    } else if (command === 0xe0 || command === 0xb0 || command === 0xd0) {
      const bend = this.bends.get(group) ?? { wheel: 8192, semitones: 2, cents: 0, msb: 127, lsb: 127 };
      this.bends.set(group, bend);
      const parameter = command === 0xb0 ? parameterForCC(key) : undefined;
      if (command === 0xd0) {
        this.control?.('pressure', valueFromCC('pressure', key));
      } else if (command === 0xe0) {
        bend.wheel = key | value << 7;
        this.control?.('pitch', pitchFromWheel(bend.wheel, bend.semitones + bend.cents / 100));
      } else if (parameter) {
        this.control?.(parameter, valueFromCC(parameter, value));
      } else if (key === 101 || key === 100) {
        if (key === 101) bend.msb = value;
        else bend.lsb = value;
      } else if (key === 99 || key === 98) {
        bend.msb = bend.lsb = 127;
      } else if ((key === 6 || key === 38) && bend.msb === 0 && bend.lsb === 0) {
        if (key === 6) bend.semitones = value;
        else bend.cents = Math.min(99, value);
        if (bend.wheel !== 8192)
          this.control?.('pitch', pitchFromWheel(bend.wheel, bend.semitones + bend.cents / 100));
      } else if (key === 64 && value >= 64) {
        this.sustain.add(group);
      } else if (key === 64 || key === 121) {
        this.sustain.delete(group);
        if (key === 121) {
          bend.wheel = 8192;
          bend.msb = bend.lsb = 127;
          for (const [parameter, value] of resetPerformanceControls)
            this.control?.(parameter, value);
        }

        for (const [heldId, note] of this.held) {
          if (note.port === port && note.channel === channel && note.released)
            this.releaseNote(heldId);
        }
      } else if (key === 120 || key >= 123) {
        // Channel mode messages end notes, not mixer or expression values.
        for (const [heldId, note] of this.held) {
          if (note.port !== port || note.channel !== channel) continue;
          if (key !== 120 && this.sustain.has(group)) note.released = true;
          else this.releaseNote(heldId);
        }
      }
    }
  }
}

export function attachMidiInputs(access: MIDIAccess, router: MidiInputRouter, onCount: (count: number) => void, onError?: (error: unknown) => void): () => void {
  interface AttachedInput {
    input: MIDIInput;
    receive: (event: MIDIMessageEvent) => void;
    openedHere: boolean;
  }

  const inputs = new Map<string, AttachedInput>();
  const failed = new Set<string>();
  let disposed = false;

  function detach(id: string, item: AttachedInput) {
    inputs.delete(id);
    item.input.removeEventListener('midimessage', item.receive);
    router.clear(id);

    if (item.openedHere)
      void item.input.close().catch(() => undefined);
  }

  function sync() {
    if (disposed)
      return;

    for (const [id, item] of inputs) {
      if (item.input.state === 'disconnected') {
        detach(id, item);
        failed.delete(id);
      }
    }

    access.inputs.forEach(input => {
      if (input.state === 'disconnected') {
        failed.delete(input.id);
        return;
      }

      if (inputs.has(input.id) || failed.has(input.id))
        return;

      const receive = (event: MIDIMessageEvent) => {
        if (event.data)
          router.message(input.id, event.data);
      };
      const item = { input, receive, openedHere: input.connection === 'closed' };
      // Register first: open() can emit statechange and re-enter sync().
      inputs.set(input.id, item);
      input.addEventListener('midimessage', receive);
      void input.open().catch(error => {
        if (inputs.get(input.id) !== item)
          return;

        failed.add(input.id);
        detach(input.id, item);
        onCount(inputs.size);
        onError?.(error);
      });
    });

    onCount(inputs.size);
  }

  access.addEventListener('statechange', sync);
  sync();

  return () => {
    if (disposed)
      return;

    disposed = true;
    access.removeEventListener('statechange', sync);

    for (const [id, item] of inputs)
      detach(id, item);

    router.clear();
    onCount(0);
  };
}
