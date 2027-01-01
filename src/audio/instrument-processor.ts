import { installSampleContours } from './sample-contour';
import { drumHit, type DrumClarity } from './drum-clarity';
import { SynthTrace, finishProbe, pair, type ProbeRequest, type DynamicsProbe, type Pair } from './probe';
import './space-dsp';
import './voice-input';
// Built as a standalone AudioWorklet by prepare-audio. Keep the public
// SpessaSynth message protocol, but group dry channels by instrument instead
// of folding the whole bank into 16 visualization channels.
import { BasicSynthesizerCore, type BasicSynthesizerMessage, type SynthCoreConfig } from 'spessasynth_lib';

import { SustainedModel } from './sustained-model';
import { StruckModel } from './struck-model';
import { BassModel } from './bass-model';
import { activeStroke, replacesSample } from './articulation';
import { Mechanics } from './mechanics';
import { shapeVoices, type AttackShape, type VoiceSource } from './voice-touch';
import type { MixEffects } from '../core/mix';

declare const sampleRate: number;
declare class AudioWorkletProcessor { readonly port: MessagePort }
declare function registerProcessor(name: string, processor: typeof ProbeBus | typeof StudioProcessor | typeof StudioBus | typeof ProcessingBus): void;
type Route = ProbeRequest | { type: 'instrumentOutput'; channel: number; slot: number }
  | { type:'drumClarity'; channel:number; settings?:DrumClarity }
  | { type: 'mechanics'; slot: number; settings?: MixEffects }
  | { type: 'attackShape'; id: number; shape: AttackShape; time?: number }
  | FlushRequest
  | { type: 'stringBoundary'; time: number };

class StudioCore extends BasicSynthesizerCore {
  private readonly synthFrames: number;
  private slots = new Map<number, number>();
  private active = new Set<number>();
  private targets: Float32Array[][] = [];
  private discard = [new Float32Array(128), new Float32Array(128)];
  private trace?: SynthTrace;
  private stopped = false;
  private mechanics = new Map<number, Mechanics>();
  private strings = new BassModel(sampleRate);
  private struck?: StruckModel;
  private continuous?: SustainedModel;
  private boundaries: number[] = [];
  private pending = new Map<number, AttackShape[]>();
  private drums = new Map<number,DrumClarity>();

  // The getVoices and assignVoice adapters are version-specific. Apply offsets to a
  // private copy at note-on, before SpessaSynth initializes envelopes.
  private installTouch() {
    const synth = this.synthesizer as typeof this.synthesizer & Partial<VoiceSource>;
    const get = synth.getVoices?.bind(synth);
    let shape: AttackShape | undefined;
    let drums:DrumClarity|undefined;
    let activeKey=0, activeVelocity=0;
    installSampleContours(synth,sampleRate,()=>{
      const t=shape?.touch;
      const partner=shape?.companion;
      const companion=partner?.parent.settings.physical?.companion;
      const offsetFrames=partner&&companion?Math.round(sampleRate*(companion.offset+partner.index*.45)/1000):0;
      return drums || t?.gesture || t?.contour || t?.excitation || t?.fingerprint
        ? {gesture:t?.gesture,key:activeKey,velocity:activeVelocity,settings:t?.contour,excitation:t?.excitation,fingerprint:t?.fingerprint,drums,offsetFrames} : undefined;
    });
    if (get) synth.getVoices = (channel, key, velocity) => {
      const voices = get(channel, key, velocity);
      return shape ? shapeVoices(voices, shape, synth.midiChannels[channel].midiControllers[74] >> 7,drums?.amount) : voices;
    };
    const on = synth.noteOn.bind(synth);
    const off = synth.noteOff.bind(synth);
    const cc = synth.controllerChange.bind(synth);
    synth.controllerChange = (channel, controller, value) => {
      if (controller === 120 || controller === 123) {
        this.strings.clear(channel);
        this.struck?.clear(channel);
        this.continuous?.clear(channel);
        const slot = this.slots.get(channel);
        if (slot) this.mechanics.get(slot)?.clear(channel);
      }
      cc(channel, controller, value);
    };
    synth.noteOn = (channel, key, velocity) => {
      const id = channel * 128 + key;
      const queue = this.pending.get(id);
      activeKey=key; activeVelocity=velocity;
      drums=drumHit(key) ? this.drums.get(channel) : undefined;
      shape = queue?.shift();
      if (queue && !queue.length) this.pending.delete(id);
      const slot = this.slots.get(channel);
      try {
        const stroke = shape?.stroke;
        if (stroke && shape?.stem!=='sampleStem' && !synth.midiChannels[channel].systemParameters.isMuted) {
          if (stroke.sustained) {
            if (activeStroke(stroke) && !stroke.sampleOnly)
              (this.continuous ??= new SustainedModel(sampleRate)).press(channel,key,velocity,stroke,shape?.touch);
          } else if (stroke.struck) {
            if (activeStroke(stroke) && !stroke.sampleOnly)
              (this.struck ??= new StruckModel(sampleRate)).press(channel,key,velocity,stroke,shape?.touch,drums?.amount);
          } else this.strings.press(channel, key, velocity, stroke, shape?.touch, this.trace?.data);
        }
        // Suppress only the unwanted contribution. In particular keep
        // the existing sampled envelope and attenuation on sample solos.
        if(shape?.stem==='modelStem')return;
        if (activeStroke(stroke)) {
          // Modelled attacks supply their own contact, including hybrid notes.
          if (replacesSample(stroke)) return;
        } else if (slot && !shape?.companion) this.mechanics.get(slot)?.press(id, velocity, shape?.touch?.seed ?? 0);
        if(this.trace) this.trace.data.sampleAttacks++;
        on(channel, key, velocity);
      } finally { shape = undefined; drums=undefined; }
    };
    synth.noteOff = (channel, key) => {
      const slot = this.slots.get(channel);
      if (slot) this.mechanics.get(slot)?.lift(channel * 128 + key);
      this.strings.lift(channel, key);
      this.struck?.lift(channel,key);
      this.continuous?.lift(channel,key);
      off(channel, key);
    };
  }

  constructor(config: SynthCoreConfig, port: MessagePort) {
    super(config, (messages, transfer) => port.postMessage(messages, transfer ?? []));
    // The pinned synth has 128 frames of scratch space by default. Also
    // respect smaller explicit buffers without growing the normal DSP step.
    const limit = config.processorConfig?.maxBufferSize;
    this.synthFrames = limit && Number.isInteger(limit) && limit > 0 ? Math.min(128, limit) : 128;
    void this.synthesizer.ready.then(() => {
      this.installTouch();
      port.onmessage = ({ data }: MessageEvent<BasicSynthesizerMessage | Route>) => {
        if (data.type === 'inspect') {
          this.trace=new SynthTrace(data);
          return;
        }
        if (data.type === 'flush') {
          data.port.postMessage(true);
          data.port.close();
          return;
        }
        if (data.type === 'stringBoundary' || data.type === 'attackShape' && data.time !== undefined) {
          const time = data.time!;
          if (time > this.synthesizer.currentTime) {
            let i = this.boundaries.length;
            while (i && this.boundaries[i - 1] > time) i--;
            if (this.boundaries[i - 1] !== time) this.boundaries.splice(i, 0, time);
          }
          if (data.type === 'stringBoundary') return;
        }
        if (data.type === 'attackShape') {
          const queue = this.pending.get(data.id);
          if (queue) queue.push(data.shape);
          else this.pending.set(data.id, [data.shape]);
        } else if (data.type === 'drumClarity') {
          if (data.settings?.amount) this.drums.set(data.channel,data.settings);
          else this.drums.delete(data.channel);
        } else if (data.type === 'mechanics') {
          const noise = this.mechanics.get(data.slot);
          if (!data.settings) this.mechanics.delete(data.slot);
          else if (noise) noise.settings = data.settings;
          else this.mechanics.set(data.slot, new Mechanics(sampleRate, data.settings));
        } else if (data.type === 'instrumentOutput') {
          const previous = this.slots.get(data.channel);
          if (previous && previous !== data.slot) this.mechanics.get(previous)?.clear(data.channel);
          if (data.slot) this.slots.set(data.channel, data.slot);
          else this.slots.delete(data.channel);
          this.active = new Set(this.slots.values());
        } else {
          this.handleMessage(data);
          if (data.type === 'destroyWorklet') this.stopped = true;
        }
      };
      this.postReady('sf3Decoder', null);
    });
  }

  render(outputs: Float32Array[][]) {
    if (this.stopped) return false;
    this.startBlock();
    const [left, right] = outputs[0];
    const frames = left.length;
    if (this.slots.size) {
      if (this.discard[0].length !== frames)
        this.discard = [new Float32Array(frames), new Float32Array(frames)];
      this.discard[0].fill(0);
      this.discard[1].fill(0);
      const count = this.synthesizer.midiChannels.length;
      for (let channel = 0; channel < count; channel++) {
        const slot = this.slots.get(channel);
        this.targets[channel] = slot ? outputs[slot] : this.discard;
      }
    }
    // The host can deliver a larger quantum than the synth can consume.
    // Keep the original buffers and offsets for inserts, models and taps.
    // An articulation may split a step early. Return to the same step
    // boundary afterwards, just as in two consecutive 128-frame callbacks.
    for (let start = 0; start < frames;) {
      const now = this.synthesizer.currentTime;
      while (this.boundaries.length && this.boundaries[0] <= now) this.boundaries.shift();
      const step = Math.min(frames - start, this.synthFrames - start % this.synthFrames);
      const count = this.boundaries.length
        ? Math.min(step, Math.max(1, Math.ceil((this.boundaries[0] - now) * sampleRate)))
        : step;
      this.synthesizer.process(left, right, start, count, this.slots.size ? this.targets : undefined);
      this.trace?.soundfont(outputs[0],currentFrame,start,count);
      // The bank output already includes the dry signals. Remove each routed
      // stem exactly once, leaving the shared synth effect returns intact.
      for (const slot of this.active) {
        const stem = outputs[slot];
        for (let i = start; i < start + count; i++) {
          left[i] -= stem[0][i];
          right[i] -= stem[1][i];
        }
        this.mechanics.get(slot)?.process(stem[0], stem[1], start, count);
      }
      this.trace?.sum(outputs,this.active,currentFrame,start,count,false);
      if(this.continuous?.size) this.continuous.render(this.synthesizer.midiChannels,
        this.synthesizer.systemParameters.gain, this.slots, outputs, start, count);
      if (this.struck?.size) this.struck.render(this.synthesizer.midiChannels,
        this.synthesizer.systemParameters.gain, this.slots, outputs, start, count);
      if (this.strings.size) this.strings.render(this.synthesizer.midiChannels,
        this.synthesizer.systemParameters.gain, this.slots, outputs, start, count, this.trace?.data, currentFrame);
      this.trace?.sum(outputs,this.active,currentFrame,start,count,true);
      start += count;
    }
    if(this.trace && currentFrame+frames>=this.trace.request.end){
      finishProbe(this.trace.request,this.trace.data);
      this.trace=undefined;
    }
    this.finishBlock();
    return true;
  }
}

class StudioProcessor extends AudioWorkletProcessor {
  private core: StudioCore;
  constructor(options: { processorOptions: SynthCoreConfig }) {
    super();
    // AudioContext.currentTime on the main thread may predate creation by
    // several render quanta. Start every bank on its actual render clock.
    // Offline contexts start at zero. Retain the supplied time for hosts
    // without an AudioWorkletGlobalScope frame counter.
    const config = options.processorOptions;
    const initialTime = typeof currentFrame === 'number' && Number.isFinite(currentFrame)
      ? currentFrame / sampleRate : config.initialTime;
    this.core = new StudioCore({ ...config, initialTime }, this.port);
  }
  process(_inputs: Float32Array[][], outputs: Float32Array[][]) {
    return this.core.render(outputs);
  }
}

registerProcessor('schreger-synth', StudioProcessor);

import { StudioDSP, type StudioMessage } from './studio-dsp';
declare const currentFrame: number;

class StudioBus extends AudioWorkletProcessor {
  private dsp = new StudioDSP(sampleRate);
  private closed = false;
  private silence = new Float32Array(128);
  constructor() {
    super();
    this.port.onmessage = ({ data }: MessageEvent<StudioMessage | FlushRequest>) => {
      if ('type' in data) {
        data.port.postMessage(true);
        data.port.close();
        return;
      }
      if (data.close) this.closed = true;
      else this.dsp.update(data);
    };
  }
  process(inputs: Float32Array[][], outputs: Float32Array[][]) {
    if (this.closed) return false;
    const [l, r] = outputs[0];
    if (this.silence.length !== l.length) this.silence = new Float32Array(l.length);
    const a = inputs[0][0] ?? this.silence;
    this.dsp.process(a, inputs[0][1] ?? a, l, r, currentFrame);
    return true;
  }
}
registerProcessor('schreger-studio-bus', StudioBus);

import { StereoProcessor } from './processing';
import type { ProcessingMessage, FlushRequest } from './processing-stage';

class ProcessingBus extends AudioWorkletProcessor {
  private probe?:{request:ProbeRequest;data:DynamicsProbe};
  private processor = new StereoProcessor(sampleRate);
  private relaxed=false;
  private tick = 0;
  private resetAt = Infinity;
  private closed = false;
  private silence = new Float32Array(128);
  constructor() {
    super();
    this.port.onmessage = ({ data }: MessageEvent<ProcessingMessage | ProbeRequest | FlushRequest>) => {
      switch (data.type) {
        case 'flush': data.port.postMessage(true); data.port.close(); break;
        case 'inspect': this.probe={request:data,data:{eq:pair(data.end),compressor:pair(data.end)}}; break;
        case 'close': this.closed = true; break;
        case 'settings': this.processor.set(data.value); break;
        case 'relaxed': this.relaxed=data.value; break;
        case 'monitor': this.processor.monitoring = data.value; break;
        case 'truePeakDisplay': this.processor.truePeakDisplay = data.value; break;
        case 'compare': this.processor.compare(data.value); break;
        case 'start': this.resetAt = data.frame; break;
      }
    };
  }
  process(inputs: Float32Array[][], outputs: Float32Array[][]) {
    if (this.closed) return false;
    const [l, r] = outputs[0];
    if (this.silence.length !== l.length) this.silence = new Float32Array(l.length);
    if (currentFrame + l.length > this.resetAt) {
      this.processor.reset();
      this.resetAt = Infinity;
      this.tick = 0;
    }
    const a = inputs[0][0] ?? this.silence, dry = inputs[1][0] ?? this.silence;
    this.processor.process(a, inputs[0][1] ?? a, l, r, dry, inputs[1][1] ?? dry, this.probe?.data, currentFrame);
    if(this.probe && currentFrame+l.length>=this.probe.request.end){
      finishProbe(this.probe.request,this.probe.data);
      this.probe=undefined;
    }
    // Catch invalid output within the offending quantum, before it can
    // reach the device or poison a later meter/inspection report.
    for(let i=0;i<l.length;i++) {
      if(!(Math.abs(l[i])<=8 && Math.abs(r[i])<=8)) {
        l.fill(0);r.fill(0);
        throw Error('Invalid processing output');
      }
    }
    if (this.processor.monitoring && (this.tick += l.length) >= sampleRate / (this.relaxed?3:10)) {
      this.tick = 0;
      this.port.postMessage(this.processor.meters());
    }
    return true;
  }
}
registerProcessor('schreger-processing', ProcessingBus);

// A silent, parallel observer. Creating it leaves the original stereo
// destination, channel layout, processing and gains exactly as they were.
class ProbeBus extends AudioWorkletProcessor {
  private stages:Pair[];
  private end:number;
  constructor(options:{processorOptions:{end:number;count:number}}) {
    super();
    this.end=options.processorOptions.end;
    this.stages=Array.from({length:options.processorOptions.count},()=>pair(this.end));
  }
  process(inputs:Pair[], outputs:Pair[]) {
    if(currentFrame>=this.end)return false;
    for(let i=0;i<inputs.length;i++){
      const channel=inputs[i];
      if(!channel.length) continue;
      const remaining=this.end-currentFrame;
      for(let ch=0;ch<2;ch++){
        const samples=channel[ch]??channel[0];
        this.stages[i][ch].set(remaining<samples.length?samples.subarray(0,remaining):samples,currentFrame);
      }
    }
    if(currentFrame+outputs[0][0].length<this.end)return true;
    finishProbe({type:'inspect',end:this.end,port:this.port},this.stages);
    return false;
  }
}
registerProcessor('schreger-inspection', ProbeBus);
