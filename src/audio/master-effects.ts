import { watchProcessor, retireProcessor } from './audio-readiness';
import { ProcessingStage, flushWorklet } from './processing-stage';
import { cleanMix, hasStudioFX, type MixEffects } from '../core/mix';

type Colour = Exclude<MixEffects['model'], 'clean'>;

// Smooth symmetrical saturation for tape, biased transfer for the amp.
// Subtract the bias at rest so silent input always produces exact zero.
export function transferCurve(model: Colour) {
  const curve = new Float32Array(4097);
  const bias = model === 'amp' ? .35 : 0;
  const zero = Math.tanh(bias);
  for (let i = 0; i < curve.length; i++) {
    const x = i / 2048 - 1;
    curve[i] = (Math.tanh(3 * x + bias) - zero) / (1 - zero * zero);
  }
  return curve;
}

// Stereo bus used by the master and by each active instrument insert.
// Allocate optional branches only when used. Crossfade without reconnecting
// worklets, resetting the transport or re-creating curves on every drag.
export class MasterEffects {
  readonly input: GainNode;
  private dry: GainNode;
  private sum: GainNode;
  readonly stage: ProcessingStage;
  private output: GainNode;
  private studio?: AudioWorkletNode;
  private transport?: { start: number; seed: number; volume: number };
  private body?: GainNode;
  private paths = new Map<Colour, { pre: GainNode; wet: GainNode }>();

  constructor(private context: BaseAudioContext, destination: AudioNode, mode: 'insert' | 'master' | 'monitor' = 'insert') {
    this.input = context.createGain();
    this.dry = context.createGain();
    this.sum = context.createGain();
    this.input.connect(this.dry).connect(this.sum);
    this.output = context.createGain();
    this.sum.connect(this.output);
    this.stage = new ProcessingStage(this.output, this.input, destination, mode);
  }

  get inspectionNodes() {
    return { colour:this.sum, studio:this.output, dynamics:this.stage.inspectionNode };
  }

  flush() {
    const nodes=[this.studio,this.stage.inspectionNode];
    return Promise.all(nodes.map(node=>node && flushWorklet(node)));
  }

  start(start: number, seed: number, volume: number) {
    this.stage.start(start);
    this.transport = { start, seed, volume: volume / 100 };
    this.studio?.port.postMessage({ transport: this.transport });
  }

  level(volume: number) {
    if (this.transport) this.transport.volume = volume / 100;
    this.studio?.port.postMessage({ volume: volume / 100 });
  }

  stop() {
    this.transport = undefined;
    this.studio?.port.postMessage({ stop: true });
  }

  close() {
    this.disconnectStudio();
    this.stage.close();
    this.output.disconnect();
  }

  private disconnectStudio() {
    if(this.studio)retireProcessor(this.studio);
    this.studio?.port.postMessage({ close: true });
    this.studio?.disconnect();
    this.studio = undefined;
    this.sum.disconnect();
  }

  private configureStudio(settings: MixEffects) {
    if (!hasStudioFX(settings)) {
      if (this.studio) {
        this.disconnectStudio();
        this.sum.connect(this.output);
      }
      return;
    }
    if (!this.studio) {
      this.studio = new AudioWorkletNode(this.context, 'schreger-studio-bus', {
        outputChannelCount: [2], channelCountMode: 'explicit', channelCount: 2
      });
      watchProcessor(this.studio,'Studio effects');
      this.sum.disconnect();
      this.sum.connect(this.studio).connect(this.output);
      if (this.transport) this.studio.port.postMessage({ transport: this.transport });
    }
    this.studio.port.postMessage({ settings });
  }

  private branch() {
    const sink = this.context.createGain();
    sink.gain.value = 0;
    sink.connect(this.sum);
    return sink;
  }

  private colour(model: Colour) {
    const pre = this.context.createGain();
    const shape = this.context.createWaveShaper();
    shape.curve = transferCurve(model);
    shape.oversample = '2x';
    const high = this.context.createBiquadFilter();
    high.type = 'highshelf';
    high.frequency.value = model === 'tape' ? 6500 : 3600;
    high.gain.value = model === 'tape' ? -3 : -7;
    const dc = this.context.createBiquadFilter();
    dc.type = 'highpass';
    dc.frequency.value = model === 'tape' ? 18 : 48;
    const wet = this.branch();
    this.input.connect(pre).connect(shape).connect(dc).connect(high).connect(wet);
    this.paths.set(model, { pre, wet });
  }

  private resonator() {
    const body = this.branch();
    // Parallel damped modes approximate a small hollow wooden body.
    // These are illustrative tunings, not measurements of a named instrument.
    for (const [hz, q, weight] of [[104, 13, .52], [207, 19, .45], [313, 15, .32], [462, 22, .21]]) {
      const mode = this.context.createBiquadFilter();
      mode.type = 'bandpass';
      mode.frequency.value = hz;
      mode.Q.value = q;
      const level = this.context.createGain();
      level.gain.value = weight;
      this.input.connect(mode).connect(level).connect(body);
    }
    this.body = body;
  }

  set(settings: MixEffects = cleanMix) {
    this.stage.set(settings.processing);
    this.configureStudio(settings);
    const { model, drive, blend, body } = settings;
    const mix = model === 'clean' ? 0 : blend / 100;
    const now = this.context.currentTime;
    const smooth = (node: GainNode, value: number) => {
      node.gain.setTargetAtTime(value, now, .008);
    };
    if (model !== 'clean' && mix && !this.paths.has(model)) this.colour(model);
    if (body && !this.body) this.resonator();
    smooth(this.dry, 1 - mix);
    if (this.body) smooth(this.body, body / 100);
    // Compensate drive at small amplitudes instead of adding a loudness jump.
    for (const [name, path] of this.paths) {
      const gain = Math.pow(10, drive / 100 * (name === 'tape' ? .9 : 1.2));
      smooth(path.pre, gain / 3);
      smooth(path.wet, name === model ? mix / gain : 0);
    }
  }
}
