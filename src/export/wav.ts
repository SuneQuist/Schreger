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
