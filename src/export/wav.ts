// Stereo little-endian 16-bit PCM. The worklet supplies interleaved frames.
export function pcmWav(chunks: ArrayBuffer[], sampleRate: number, frames: number): Blob {
  const dataBytes = frames * 4;
  const actualBytes = chunks.reduce((total, chunk) => total + chunk.byteLength, 0);

  if (actualBytes !== dataBytes || dataBytes > 0xffffffff - 36)
    throw Error('Incomplete or oversized PCM recording.');

  const header = new ArrayBuffer(44);
  const view = new DataView(header);

  function text(offset: number, value: string) {
    for (let index = 0; index < value.length; index++)
      view.setUint8(offset + index, value.charCodeAt(index));
  }

  text(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 2, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 4, true);
  view.setUint16(32, 4, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, dataBytes, true);

  return new Blob([header, ...chunks], { type: 'audio/wav' });
}

// Use the same interleaved little-endian PCM conversion as live capture.
// Discard only the setup lead-in, preserving intentional leading silence.
export function stereoWav(buffer: AudioBuffer, lead: number) {
  const chunks: ArrayBuffer[] = [];
  const left = buffer.getChannelData(0), right = buffer.getChannelData(1);
  const pcm = (value: number) => Math.round(Math.max(-1, Math.min(1, value)) * (value < 0 ? 32768 : 32767));
  for (let from = lead; from < buffer.length; from += 65536) {
    const n = Math.min(65536, buffer.length - from);
    const chunk = new ArrayBuffer(n * 4);
    const view = new DataView(chunk);
    for (let i = 0; i < n; i++) {
      view.setInt16(4 * i, pcm(left[from + i]), true);
      view.setInt16(4 * i + 2, pcm(right[from + i]), true);
    }
    chunks.push(chunk);
  }
  return pcmWav(chunks, buffer.sampleRate, buffer.length - lead);
}
