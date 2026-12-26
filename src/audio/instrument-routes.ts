import { MasterEffects } from './master-effects';
import type { MixEffects } from '../core/mix';

// One stereo return per project instrument, plus live and overdub sources.
// The complete mix stays on output zero and remains untouched when bypassed.
export const INSTRUMENT_OUTPUTS = 67;

interface Insert {
  slot: number;
  effects: MasterEffects;
  returnNode: GainNode;
}

export class InstrumentRoutes {
  private owners = new Map<number, string>();
  private inserts = new Map<string, Insert>();

  constructor(private node: AudioWorkletNode, private destination: AudioNode) {}

  assign(channel: number, trackId: string, settings?: MixEffects) {
    if (this.owners.get(channel) !== trackId) this.release(channel);
    this.owners.set(channel, trackId);
    const existing = this.inserts.get(trackId);
    if (existing) this.route(channel, existing.slot);
    else this.set(trackId, settings);
  }

  private route(channel: number, slot: number) {
    this.node.port.postMessage({ type: 'instrumentOutput', channel, slot });
  }

  set(trackId: string, settings?: MixEffects) {
    const existing = this.inserts.get(trackId);
    if (existing) {
      existing.effects.set(settings);
      return;
    }
    if (!settings || (!settings.body && (settings.model === 'clean' || !settings.blend))) return;
    const channels = [...this.owners].filter(([, id]) => id === trackId);
    if (!channels.length) return;
    const inUse = new Set([...this.inserts.values()].map(item => item.slot));
    let slot = 1;
    while (inUse.has(slot)) slot++;
    if (slot >= this.node.numberOfOutputs) throw Error('Instrument effect output unavailable.');
    const returnNode = this.node.context.createGain();
    const effects = new MasterEffects(this.node.context, returnNode);
    effects.set(settings);
    returnNode.connect(this.destination);
    this.node.connect(effects.input, slot);
    this.inserts.set(trackId, { slot, effects, returnNode });
    for (const [channel] of channels) this.route(channel, slot);
  }

  release(channel: number) {
    const id = this.owners.get(channel);
    if (id === undefined) return;
    this.owners.delete(channel);
    const insert = this.inserts.get(id);
    if (!insert) return;
    this.route(channel, 0);
    for (const owner of this.owners.values()) if (owner === id) return;
    this.node.disconnect(insert.effects.input, insert.slot);
    insert.returnNode.disconnect();
    this.inserts.delete(id);
  }

  close() {
    for (const channel of this.owners.keys()) this.release(channel);
  }
}
