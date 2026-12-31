// Source-only checkout fallback for the live WAV capture path. The audible
// bus already reaches the speakers separately, so this tap must stay silent.
class StudioCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.waiting = true;
    this.port.onmessage = ({ data }) => {
      if (!this.waiting || !Number.isSafeInteger(data?.firstFrame) ||
          !Number.isSafeInteger(data.frames) || data.frames < 1) return;
      this.waiting = false;
      this.next = data.firstFrame;
      this.limit = data.firstFrame + data.frames;
      this.allocate();
    };
  }
  allocate() {
    this.block = new DataView(new ArrayBuffer(4 * Math.min(16384, this.limit - this.next)));
    this.offset = 0;
  }
  process(inputs, outputs) {
    const output = outputs[0][0];
    output.fill(0);
    if (this.waiting) return true;
    if (this.next >= this.limit) return false;
    const [left, right = left] = inputs[0];
    const end = Math.min(this.limit, currentFrame + output.length);
    // If a message arrives late, pad the lost prefix without moving the lift.
    while (this.next < end) {
      const i = this.next++ - currentFrame;
      const l = Math.round((left?.[i] ?? 0) * 32768);
      const r = Math.round((right?.[i] ?? 0) * 32768);
      this.block.setInt16(this.offset, Math.max(-32768, Math.min(32767, l)), true);
      this.block.setInt16(this.offset + 2, Math.max(-32768, Math.min(32767, r)), true);
      this.offset += 4;
      if (this.offset === this.block.byteLength) {
        const chunk = this.block.buffer;
        this.port.postMessage({ chunk }, [chunk]);
        if (this.next === this.limit) {
          this.port.postMessage({ done: true });
          return false;
        }
        this.allocate();
      }
    }
    return true;
  }
}
registerProcessor('studio-pcm-recorder', StudioCapture);
