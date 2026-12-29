import { MasterEffects } from './master-effects';
import type { AttackShape } from './voice-touch';
import { resolveNoteColour } from './articulation';
import { hasEffects, type MixEffects } from '../core/mix';

// One stereo return per project instrument, plus live and overdub sources.
// The complete mix stays on output zero and remains untouched when bypassed.
export const INSTRUMENT_OUTPUTS = 67;

interface Insert {
  slot: number;
  effects: MasterEffects;
  returnNode: GainNode;
  destination: AudioNode;
}

export class InstrumentRoutes {
  private owners = new Map<number, string>();
  private inserts = new Map<string, Insert>();

  private comparing = new Set<string>();
  constructor(private node: AudioWorkletNode, private destination: AudioNode, private monitor = false) {}

  inspectionNodes(id:string){
    const insert=this.inserts.get(id);
    return { synth:this.node, insert:insert && { ...insert.effects.inspectionNodes,
      input:insert.effects.input, output:insert.returnNode } };
  }

  reading(id: string) { return this.inserts.get(id)?.effects.stage.reading; }

  compare(id: string, dry: boolean) {
    if (dry) this.comparing.add(id);
    else this.comparing.delete(id);
    this.inserts.get(id)?.effects.stage.compare(dry);
  }

  assign(channel: number, trackId: string, settings?: MixEffects, destination?:AudioNode) {
    if (this.owners.get(channel) !== trackId) this.release(channel);
    this.owners.set(channel, trackId);
    const existing = this.inserts.get(trackId);
    if (existing) {
      this.route(channel, existing.slot);
      if (destination && existing.destination !== destination) {
        existing.returnNode.disconnect();
        existing.returnNode.connect(destination);
        existing.destination = destination;
      }
    } else this.set(trackId, settings, destination);
  }

  // Same MessagePort as the immediately following scheduled noteOn.
  shape(channel: number, key: number, shape: AttackShape, time?: number) {
    if (shape.stroke?.noteOffsets) shape = { ...shape, stroke: resolveNoteColour(shape.stroke, key) };
    this.node.port.postMessage({ type: 'attackShape', id: channel * 128 + key, shape, time });
  }

  // Only for the offline renderer, which has no real-time lookahead.
  flush() {
    return new Promise<void>((resolve, reject) => {
      const { port1, port2 } = new MessageChannel();
      const timeout = setTimeout(() => {
        port1.close();
        reject(Error('Offline audio processor did not respond. Try real-time WAV export.'));
      }, 10000);
      port1.onmessage = () => { clearTimeout(timeout); port1.close(); resolve(); };
      this.node.port.postMessage({ type: 'flush', port: port2 }, [port2]);
    });
  }

  boundary(time: number) {
    this.node.port.postMessage({ type: 'stringBoundary', time });
  }

  private mechanics(slot: number, settings?: MixEffects) {
    this.node.port.postMessage({ type: 'mechanics', slot, settings: settings?.noise ? settings : undefined });
  }

  private route(channel: number, slot: number) {
    this.node.port.postMessage({ type: 'instrumentOutput', channel, slot });
  }

  set(trackId: string, settings?: MixEffects, destination?:AudioNode) {
    const existing = this.inserts.get(trackId);
    if (existing) {
      existing.effects.set(settings);
      this.mechanics(existing.slot, settings);
      return;
    }
    if (!destination && !this.monitor && !hasEffects(settings)) return;
    const channels = [...this.owners].filter(([, id]) => id === trackId);
    if (!channels.length) return;
    const inUse = new Set([...this.inserts.values()].map(item => item.slot));
    let slot = 1;
    while (inUse.has(slot)) slot++;
    if (slot >= this.node.numberOfOutputs) throw Error('Instrument effect output unavailable.');
    const returnNode = this.node.context.createGain();
    const effects = new MasterEffects(this.node.context, returnNode, this.monitor ? 'monitor' : 'insert');
    effects.set(settings);
    if (this.comparing.has(trackId)) effects.stage.compare(true);
    this.mechanics(slot, settings);
    returnNode.connect(destination ?? this.destination);
    this.node.connect(effects.input, slot);
    this.inserts.set(trackId, { slot, effects, returnNode, destination:destination ?? this.destination });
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
    insert.effects.close();
    insert.returnNode.disconnect();
    this.mechanics(insert.slot);
    this.inserts.delete(id);
  }

  close() {
    for (const channel of this.owners.keys()) this.release(channel);
  }
}
