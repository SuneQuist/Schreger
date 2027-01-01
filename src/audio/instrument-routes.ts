import { retireProcessor } from './audio-readiness';
import { flushWorklet } from './processing-stage';
import { MasterEffects } from './master-effects';
import { drumClarity } from './drum-clarity';
import type { AttackShape } from './voice-touch';
import { resolveNoteColour } from './articulation';
import { hasEffects, type MixEffects } from '../core/mix';
import { audibleTracks, type Project } from '../core/project';
import type { Lane } from './plan';

// One stereo return per project instrument, plus live and overdub sources.
// The complete mix stays on output zero and remains untouched when bypassed.
export const INSTRUMENT_OUTPUTS = 67;

// Output zero carries the mix. Keep two extra returns for live input and
// overdubbing. The isolated meter has its own two-output synth. An insert
// can be enabled *during* playback, so even dry tracks need a potential slot.
export function liveInstrumentOutputs(owners: number, current = 0): number {
  if (!Number.isSafeInteger(owners) || owners < 0 || owners >= INSTRUMENT_OUTPUTS)
    throw Error('Too many simultaneous instrument routes for one SoundFont.');
  const required = Math.min(INSTRUMENT_OUTPUTS, 3 + Math.max(1, owners));
  // Worklet output counts are immutable. Reuse modest spare capacity and
  // avoid decoding the SoundFont again for each single track added. Reclaim
  // very large graphs when returning to a much smaller arrangement.
  if (current >= required) return current > 4 * required ? required : current;
  return Math.min(INSTRUMENT_OUTPUTS, Math.max(required, Math.floor(current * 1.25)));
}

// Avoid a second decode at first play without building a performance plan
// during audio activation. The actual plan is authoritative at every Play.
export function initialInstrumentOutputs(bank: string, project?: Project): number {
  if (!project) return liveInstrumentOutputs(1);
  const solo = project.audioTracks?.some(track => track.solo && !track.muted);
  const owners = audibleTracks(project).filter(track =>
    (!solo || track.solo) && (track.instrument.bankId ?? 'generaluser') === bank &&
    track.sections?.length !== 0 && track.notes.some(note => note.velocity > 0));
  return liveInstrumentOutputs(owners.length);
}

// Repetition, velocity splits and overlapping notes use separate channels.
// They share the original track's return, but only within the same bank.
export function instrumentRouteCounts(lanes: readonly Lane[]): Map<string, number> {
  const owners = new Map<string, Set<string>>();
  for (const { track, sourceTrackId } of lanes) {
    const bank = track.instrument.bankId ?? 'generaluser';
    let ids = owners.get(bank);
    if (!ids) owners.set(bank, ids = new Set());
    ids.add(sourceTrackId ?? track.id);
  }
  return new Map([...owners].map(([id, tracks]) => [id, tracks.size]));
}

interface Insert {
  slot: number;
  effects: MasterEffects;
  returnNode: GainNode;
  destination: AudioNode;
}

export class InstrumentRoutes {
  private owners = new Map<number, string>();
  private kits = new Map<number,{value:number;direct:number}>();
  private inserts = new Map<string, Insert>();

  private comparing = new Set<string>();
  constructor(private node: AudioWorkletNode, private destination: AudioNode, private monitor = false) {}

  get outputs() { return this.node.numberOfOutputs; }

  get counts() {
    return { outputs: this.outputs, routes: new Set(this.owners.values()).size,
      channels: this.owners.size, inserts: this.inserts.size };
  }

  inheritComparisons(previous: InstrumentRoutes) {
    this.comparing = new Set(previous.comparing);
  }

  // Channel zero can share the backing track's insert. Once the backing
  // room is disconnected a held performance must still reach the master.
  restoreLiveReturn() {
    const id = this.owners.get(0);
    const insert = id === undefined ? undefined : this.inserts.get(id);
    if (insert && insert.destination !== this.destination) {
      insert.returnNode.disconnect();
      insert.returnNode.connect(this.destination);
      insert.destination = this.destination;
    }
  }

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

  kit(channel:number, value?:number, direct=1) {
    const previous=this.kits.get(channel);
    if (value===undefined) {
      if (!this.kits.delete(channel)) return;
    } else {
      if (previous?.value===value && previous.direct===direct) return;
      this.kits.set(channel,{value,direct});
    }
    this.node.port.postMessage({type:'drumClarity',channel,settings:value ? drumClarity(value,direct) : undefined});
  }

  setDrumClarity(trackId:string,value:number) {
    for (const [channel,kit] of this.kits)
      if (this.owners.get(channel)===trackId) this.kit(channel,value,kit.direct);
  }

  setDrumDistance(channel:number,direct:number) {
    const kit=this.kits.get(channel);
    if (kit) this.kit(channel,kit.value,direct);
  }

  // Only for the offline renderer, which has no real-time lookahead.
  flush(firstBatch=false) {
    const ready:Promise<unknown>[]=[flushWorklet(this.node)];
    if (firstBatch) for(const {effects} of this.inserts.values()) ready.push(effects.flush());
    return Promise.all(ready);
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
    this.kit(channel);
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
    retireProcessor(this.node);
    for (const channel of this.owners.keys()) this.release(channel);
  }
}
