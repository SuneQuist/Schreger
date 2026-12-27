// The output is always silent. Microphone samples go only to the owner's
// message port, in batches independent of animation and rendering speed.
declare const currentFrame: number;
declare class AudioWorkletProcessor { readonly port: MessagePort }
declare function registerProcessor(name: string, processor: typeof VoiceInput): void;

class VoiceInput extends AudioWorkletProcessor {
  private start = Infinity;
  private remaining = Infinity;
  private data = new Float32Array(4096);
  private used = 0;
  private peak = 0;
  private finished = false;

  constructor() {
    super();
    this.port.onmessage = ({ data }) => {
      if (data.stop) this.finish();
      else {
        this.start = data.firstFrame;
        this.remaining = data.frames;
      }
    };
  }

  private send() {
    const block = this.data.slice(0, this.used);
    this.port.postMessage({ block, peak: this.peak }, [block.buffer]);
    this.used = this.peak = 0;
  }

  private finish() {
    if (this.finished) return;
    if (this.used) this.send();
    this.port.postMessage({ done: true });
    this.finished = true;
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]) {
    if (this.finished) return false;
    const input = inputs[0]?.[0];
    const frames = outputs[0][0].length;
    for (let i = Math.max(0, this.start - currentFrame); i < frames; i++) {
      const sample = input?.[i] ?? 0;
      this.data[this.used++] = sample;
      this.peak = Math.max(this.peak, Math.abs(sample));
      if (this.used === this.data.length) this.send();
      if (--this.remaining <= 0) { this.finish(); break; }
    }
    return !this.finished;
  }
}
registerProcessor('schreger-voice-input', VoiceInput);
export {};
