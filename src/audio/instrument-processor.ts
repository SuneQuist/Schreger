// Built as a standalone AudioWorklet by prepare-audio. Keep the public
// SpessaSynth message protocol, but group dry channels by instrument instead
// of folding the whole bank into 16 visualization channels.
import { BasicSynthesizerCore, type BasicSynthesizerMessage, type SynthCoreConfig } from 'spessasynth_lib';

declare class AudioWorkletProcessor { readonly port: MessagePort }
declare function registerProcessor(name: string, processor: typeof StudioProcessor): void;
type Route = { type: 'instrumentOutput'; channel: number; slot: number };

class StudioCore extends BasicSynthesizerCore {
  private slots = new Map<number, number>();
  private active = new Set<number>();
  private targets: Float32Array[][] = [];
  private discard = [new Float32Array(128), new Float32Array(128)];
  private stopped = false;

  constructor(config: SynthCoreConfig, port: MessagePort) {
    super(config, (messages, transfer) => port.postMessage(messages, transfer ?? []));
    void this.synthesizer.ready.then(() => {
      port.onmessage = ({ data }: MessageEvent<BasicSynthesizerMessage | Route>) => {
        if (data.type === 'instrumentOutput') {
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
    if (!this.slots.size) {
      this.synthesizer.process(left, right, 0, frames);
    } else {
      if (this.discard[0].length !== frames)
        this.discard = [new Float32Array(frames), new Float32Array(frames)];
      this.discard[0].fill(0);
      this.discard[1].fill(0);
      const count = this.synthesizer.midiChannels.length;
      for (let channel = 0; channel < count; channel++) {
        const slot = this.slots.get(channel);
        this.targets[channel] = slot ? outputs[slot] : this.discard;
      }
      this.synthesizer.process(left, right, 0, frames, this.targets);
      // The bank output already includes the dry signals. Remove each routed
      // stem exactly once, leaving the shared synth effect returns intact.
      for (const slot of this.active) {
        const stem = outputs[slot];
        for (let i = 0; i < frames; i++) {
          left[i] -= stem[0][i];
          right[i] -= stem[1][i];
        }
      }
    }
    this.finishBlock();
    return true;
  }
}

class StudioProcessor extends AudioWorkletProcessor {
  private core: StudioCore;
  constructor(options: { processorOptions: SynthCoreConfig }) {
    super();
    this.core = new StudioCore(options.processorOptions, this.port);
  }
  process(_inputs: Float32Array[][], outputs: Float32Array[][]) {
    return this.core.render(outputs);
  }
}

registerProcessor('schreger-synth', StudioProcessor);
