import type { Clip } from './reference';

export interface WaveComparison {
  /** Signed stereo correlation at the strongest absolute alignment. */
  correlation: number;
  /** Positive when the candidate plays later than the reference. */
  lagMs: number;
  /** Gain-independent distance of the aligned energy contours, 0 to 1. */
  envelopeError: number;
}

// Windowed sinc evaluated at the absolute source clock. This is analysis
// only, so both sides of the kernel are available without adding latency.
// Keep the full audible passband on 44.1/48 kHz conversions and widen the
// kernel on downsampling to reject images above the lower Nyquist limit.
function convert(clip:Clip,rate:number,limit:number):Clip {
  if(!Number.isFinite(limit)||limit<4000||clip.left.length!==clip.right.length)
    throw Error('Invalid comparison audio.');
  const ratio=clip.rate/rate;
  const length=Math.round(clip.left.length/ratio);
  const cutoff=.956*limit*2/clip.rate;
  const radius=Math.ceil(80/cutoff);
  // Most common rate pairs use only 147 or 160 distinct phases. Cap
  // storage on unusual ratios. The coefficients are shared by both ears.
  const phases=Math.min(4096,Math.max(32,Math.floor(524288/(radius*2))));
  const rows=new Map<number,Float64Array>();
  const row=(phase:number)=>{
    const weights=new Float64Array(2*radius);
    let sum=0;
    for(let k=0;k<weights.length;k++){
      const delta=k+1-radius-phase;
      const t=Math.PI*delta/radius;
      const window=.42+.5*Math.cos(t)+.08*Math.cos(2*t);
      const x=Math.PI*delta*cutoff;
      sum+=weights[k]=window*(Math.abs(x)<1e-12?1:Math.sin(x)/x);
    }
    for(let k=0;k<weights.length;k++)weights[k]/=sum;
    return weights;
  };
  const left=new Float32Array(length),mono=clip.left===clip.right;
  const right=mono?left:new Float32Array(length);
  for(let i=0;i<length;i++){
    const time=i*ratio,base=Math.floor(time);
    const key=Math.round((time-base)*phases);
    let w=rows.get(key);
    if(!w){w=row(key/phases);rows.set(key,w);}
    const offset=base+1-radius;
    // The part outside a recording is silence, never a repeated waveform.
    const lo=Math.max(0,-offset),hi=Math.min(w.length,clip.left.length-offset);
    let a=0,b=0;
    for(let j=lo;j<hi;j++){
      a+=w[j]*clip.left[offset+j];
      if(!mono)b+=w[j]*clip.right[offset+j];
    }
    left[i]=a;
    if(!mono)right[i]=b;
    if(!Number.isFinite(a+b))throw Error('The comparison contains invalid audio.');
  }
  return {left,right,rate,bandLimit:limit};
}

export function onRenderGrid(clip:Clip,rate:number):Clip {
  if(![clip.rate,rate].every(hz=>Number.isFinite(hz)&&hz>=8000&&hz<=192000))
    throw Error('Invalid comparison rate.');
  if(clip.rate===rate)return clip;
  return convert(clip,rate,Math.min(clip.bandLimit??Infinity,clip.rate/2,rate/2));
}

// A 16 kHz file does not establish that the instrument lacks energy
// above 8 kHz. Compare only the shared bandwidth. Leave playback intact.
export function matchBandwidth(clip:Clip,reference:Clip):Clip{
  const limit=reference.bandLimit??reference.rate/2;
  return limit>=Math.min(20000,clip.bandLimit??Infinity,clip.rate/2)
    ?clip:convert(clip,clip.rate,limit);
}

function atRate(clip:Clip,rate:number){
  const {left,right}=onRenderGrid(clip,rate),length=left.length;
  let power=0;
  for(let i=0;i<length;i++)power+=left[i]**2+right[i]**2;
  if(!Number.isFinite(power))throw Error('The comparison contains invalid audio.');
  return {left,right,length,power};
}

type Wave = ReturnType<typeof atRate>;

// Accumulate linear cross-correlation with fixed-size FFT blocks. Each
// reference frame belongs to one block, with a silent guard at both ends.
// The candidate extends into those guards, so lags never wrap at a seam.
// Memory stays bounded even on a full twelve-second reference.
function align(a: Wave, b: Wave, limit: number) {
  const size = Math.min(4096, 2 ** Math.ceil(Math.log2(a.length + 2 * limit)));
  const stride = size - 2 * limit;
  const cos = new Float64Array(size / 2), sin = new Float64Array(size / 2);
  const reverse = new Uint16Array(size);
  const ar = new Float64Array(size), ai = new Float64Array(size);
  const br = new Float64Array(size), bi = new Float64Array(size);
  const re = new Float64Array(size), im = new Float64Array(size);

  for (let i = 0; i < cos.length; i++) {
    cos[i] = Math.cos(-2 * Math.PI * i / size);
    sin[i] = Math.sin(-2 * Math.PI * i / size);
  }
  for (let i = 1; i < size; i++)
    reverse[i] = (reverse[i >> 1] >> 1) | ((i & 1) * (size >> 1));

  // Unlike the spectral meter, correlation needs complex phase and no
  // window. Inputs are loaded in bit-reversed order at the point of use.
  function transform(real: Float64Array, imag: Float64Array) {
    for (let width = 2; width <= size; width *= 2) {
      const half = width / 2, step = size / width;
      for (let start = 0; start < size; start += width) {
        for (let p = start, k = 0; p < start + half; p++, k += step) {
          const q = p + half;
          const x = cos[k] * real[q] - sin[k] * imag[q];
          const y = sin[k] * real[q] + cos[k] * imag[q];
          real[q] = real[p] - x;
          imag[q] = imag[p] - y;
          real[p] += x;
          imag[p] += y;
        }
      }
    }
  }

  for (let start = 0; start < a.length; start += stride) {
    for (let i = 0; i < size; i++) {
      const pos = start - limit + i, target = reverse[i];
      const inA = i >= limit && i < size - limit && pos < a.length;
      const inB = pos >= 0 && pos < b.length;
      ar[target] = inA ? a.left[pos] : 0;
      ai[target] = inA ? a.right[pos] : 0;
      br[target] = inB ? b.left[pos] : 0;
      bi[target] = inB ? b.right[pos] : 0;
    }
    transform(ar, ai);
    transform(br, bi);
    // Packing L+iR makes the real part of the correlation L·L + R·R.
    // Conjugate the cross-spectrum for one final inverse transform.
    for (let i = 0; i < size; i++) {
      const target = reverse[i];
      re[target] += ar[i] * br[i] + ai[i] * bi[i];
      im[target] += ai[i] * br[i] - ar[i] * bi[i];
    }
  }

  transform(re, im);
  // Normalize over the complete recordings. No lag gets to discard the
  // energy of an unmatched attack or release outside the overlap.
  const norm = size * Math.sqrt(a.power * b.power);
  let lag = 0, value = re[0];
  const better = (candidate: number) => Math.abs(candidate) > Math.abs(value) + norm * 1e-12;
  for (let k = 1; k <= limit; k++) {
    if (better(re[k])) { value = re[k]; lag = k; }
    if (better(re[size - k])) { value = re[size - k]; lag = -k; }
  }
  const score = value / norm;
  const correlation = Math.abs(score) < 1e-12 ? 0 : Math.abs(score) > 1 - 1e-12 ? Math.sign(score) : score;
  return { lag, correlation };
}

// Overlapping 6 ms triangular windows share the energy of each frame.
// Use the same time origin and include both edges after alignment.
function envelope(wave: Wave, offset: number, step: number, size: number) {
  const bins = new Float64Array(size);
  for (let i = 0; i < wave.length; i++) {
    const t = (i + offset) / step, j = Math.floor(t);
    const energy = wave.left[i] ** 2 + wave.right[i] ** 2;
    bins[j] += (1 - (t - j)) * energy;
    bins[j + 1] += (t - j) * energy;
  }
  return bins;
}

export function compareWave(reference: Clip, candidate: Clip): WaveComparison {
  for (const clip of [reference, candidate]) {
    if (!Number.isFinite(clip.rate) || clip.rate < 8000 || clip.rate > 192000 ||
        clip.left.length !== clip.right.length) throw Error('Invalid comparison audio.');
  }
  const rate = Math.min(48000, Math.max(reference.rate, candidate.rate));
  const a = atRate(reference, rate), b = atRate(candidate, rate);
  if (!a.power || !b.power) return { correlation: 0, lagMs: 0, envelopeError: a.power === b.power ? 0 : 1 };
  const limit = Math.floor(Math.min(.008 * rate, .1 * a.length, .1 * b.length));
  const { lag, correlation } = align(a, b, limit);
  const step = Math.round(rate * .003);
  const size = Math.ceil((Math.max(a.length, b.length) + Math.abs(lag)) / step) + 2;
  const first = envelope(a, Math.max(lag, 0), step, size);
  const second = envelope(b, Math.max(-lag, 0), step, size);
  let squared = 0;
  for (let i = 0; i < size; i++) {
    squared += (Math.sqrt(first[i] / a.power) - Math.sqrt(second[i] / b.power)) ** 2;
  }
  return { correlation, lagMs: 1000 * lag / rate, envelopeError: Math.min(1, Math.sqrt(squared / 2)) };
}
