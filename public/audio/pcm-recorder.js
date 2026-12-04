// This worklet taps the mixed audio stream. Its output is silent, so it never
// adds a second copy of the signal to the speakers.
const CHUNK_FRAMES = 16384;

class StudioPcmRecorder extends AudioWorkletProcessor {
  constructor() {
    super();

    this.firstFrame = 0;
    this.endFrame = 0;
    this.active = false;
    this.written = 0;
    this.buffer = new ArrayBuffer(CHUNK_FRAMES * 4);
    this.samples = new DataView(this.buffer);

    this.port.onmessage = ({ data }) => {
      this.firstFrame = data.firstFrame;
      this.endFrame = data.firstFrame + data.frames;
      this.active = true;
    };
  }

  flush() {
    if (!this.written)
      return;

    const chunk = this.written === CHUNK_FRAMES
      ? this.buffer
      : this.buffer.slice(0, this.written * 4);

    this.port.postMessage({ chunk }, [chunk]);

    this.buffer = new ArrayBuffer(CHUNK_FRAMES * 4);
    this.samples = new DataView(this.buffer);
    this.written = 0;
  }

  toPcm(value) {
    const sample = Math.max(-1, Math.min(1, value || 0));

    return Math.round(sample * (sample < 0 ? 32768 : 32767));
  }

  process(inputs, outputs) {
    if (!this.active)
      return true;

    const left = inputs[0]?.[0];
    const right = inputs[0]?.[1] ?? left;
    const frameCount = outputs[0][0].length;
    const start = Math.max(0, this.firstFrame - currentFrame);
    const end = Math.min(frameCount, this.endFrame - currentFrame);

    for (let frame = start; frame < end; frame++) {
      const offset = this.written * 4;

      this.samples.setInt16(offset, this.toPcm(left?.[frame]), true);
      this.samples.setInt16(offset + 2, this.toPcm(right?.[frame]), true);
      this.written++;

      if (this.written === CHUNK_FRAMES)
        this.flush();
    }

    if (currentFrame + frameCount >= this.endFrame) {
      this.flush();
      this.active = false;
      this.port.postMessage({ done: true });
    }

    return true;
  }
}

registerProcessor('studio-pcm-recorder', StudioPcmRecorder);
