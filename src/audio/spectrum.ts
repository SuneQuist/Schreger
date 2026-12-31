// Treat stereo as two equally weighted channels. Packing L + iR into one FFT
// saves a transform. The cross terms cancel when we add opposite bins, so
// even a recording with the two channels in opposite polarity retains power.
// The one-shot attack readout follows the studio measurements (symmetric
// Hann and all nonnegative FFT bins). The scoring and overlap-add meters
// keep the periodic Hann and existing bin weights.
export function frameMeter(size: number, convention:'periodic'|'readout'='periodic') {
  const readout=convention==='readout';
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  const cos = new Float64Array(size / 2);
  const sin = new Float64Array(size / 2);
  const index = new Uint32Array(size);
  let hann = new Float64Array();

  for (let i = 0; i < size; i++) {
    index[i] = (index[i >> 1] >> 1) | ((i & 1) * (size >> 1));
    if (i < size / 2) {
      cos[i] = Math.cos(-2 * Math.PI * i / size);
      sin[i] = Math.sin(-2 * Math.PI * i / size);
    }
  }

  return (left: Float32Array, right: Float32Array, start = 0, length = left.length) => {
    if (hann.length !== length) {
      const period=readout ? Math.max(1,length-1) : length;
      hann = Float64Array.from({ length }, (_, i) => .5 - .5 * Math.cos(2 * Math.PI * i / period));
    }

    re.fill(0);
    im.fill(0);
    const end = Math.min(length, left.length - start);
    for (let i = Math.max(0, -start); i < end; i++) {
      re[index[i]] = left[start + i] * hann[i];
      im[index[i]] = right[start + i] * hann[i];
    }

    for (let width = 2; width <= size; width *= 2) {
      const half = width / 2;
      for (let base = 0; base < size; base += width) {
        for (let j = 0; j < half; j++) {
          const a = base + j;
          const b = a + half;
          const angle = j * size / width;
          const x = re[b] * cos[angle] - im[b] * sin[angle];
          const y = im[b] * cos[angle] + re[b] * sin[angle];
          re[b] = re[a] - x;
          im[b] = im[a] - y;
          re[a] += x;
          im[a] += y;
        }
      }
    }

    const power = new Float64Array(size / 2 + (readout ? 1 : 0));
    if(readout){
      // DC and Nyquist are each their own mirror in the packed FFT.
      for(const i of [0,size/2])power[i]=re[i]**2+im[i]**2;
    }
    for (let i = 1; i < size/2; i++) {
      const other = size - i;
      power[i] = .5 * (re[i] ** 2 + im[i] ** 2 + re[other] ** 2 + im[other] ** 2);
    }
    return power;
  };
}

// Periodic Hann windows one quarter-frame apart have a constant squared
// sum of 3/2. Permit the edge frames to extend into silence so the first
// impact and release contribute with the same weight as the sustain.
// Each bin holds its contribution to stereo mean-square, excluding DC
// and Nyquist. Zero padding refines bin spacing, never true resolution.
export function spectrumFrames(
  left: Float32Array,
  right: Float32Array,
  rate: number,
  onFrame?: (power: Float64Array, centreMs: number) => void,
  maxFrameMs = 120
) {
  const hop = Math.max(1, Math.floor(Math.min(left.length, rate * maxFrameMs / 1000) / 4));
  const length = hop * 4;
  const size = 2 ** Math.ceil(Math.log2(length));
  const measure = frameMeter(size);
  const power = new Float64Array(size / 2);
  const scale = 1 / (1.5 * size * left.length);

  for (let start = -3 * hop; start < left.length; start += hop) {
    const current = measure(left, right, start, length);
    for (let bin = 1; bin < current.length; bin++) {
      current[bin] *= scale;
      power[bin] += current[bin];
    }
    if (onFrame) {
      const centre = Math.max(0, Math.min(start + length / 2, left.length));
      onFrame(current, 1000 * centre / rate);
    }
  }

  return { power, step: rate / size, frameMs: 1000 * length / rate };
}
