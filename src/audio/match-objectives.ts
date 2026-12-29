import type { Clip } from './reference';
import type { MatchWindow } from './match-distance';
import { compareWave, type WaveComparison } from './match-wave';
import { frameMeter } from './spectrum';

export const objectiveKeys = ['attack','fundamental','harmonics','decay','noise','brightness','waveform','envelope'] as const;
export type Objective = typeof objectiveKeys[number];
export type Priorities = Record<Objective, number>;
function levels(value: number): Priorities {
  return { attack:value, fundamental:value, harmonics:value, decay:value,
    noise:value, brightness:value, waveform:value, envelope:value };
}
export const defaultPriorities = levels(50);

type Window = MatchWindow & { notes?: readonly { key: number }[] };
const edges = [250, 1000, 2000, 4000, 10000, 16000];
const unit = (value: number) => Math.min(1, Math.max(0, value));
const silence = 1e-6;

// Express all comparisons as ratios of powers. The -55 dB floor relative
// to the frame prevents a near-empty bin from dominating a log distance.
const floor = 10 ** -5.5;
const logRatio = (a: number, b: number) => 10 * Math.log10((a + floor) / (b + floor));
const gap = (a: number, b: number) => unit(Math.abs(logRatio(a,b)) / 30);

function makeMeter(rate: number) {
  const transforms = new Map<number, ReturnType<typeof frameMeter>>();
  return (clip: Clip, centre: number, duration: number) => {
    const length = Math.max(4, Math.round(rate * duration));
    const size = 2 ** Math.ceil(Math.log2(length));
    let meter = transforms.get(size);
    if (!meter) transforms.set(size, meter = frameMeter(size));
    const first = Math.round(centre * rate - length / 2);
    const bins = meter(clip.left,clip.right,first,length);
    const step = rate / size;
    const bands = new Float64Array(edges.length);
    const noise = new Float64Array(edges.length);
    const counts = new Uint32Array(edges.length);
    let sum = 0, peak = 0;
    for (let i=1, band=0; i<bins.length; i++) {
      const hz = step * i;
      while (band < edges.length && hz >= edges[band]) band++;
      if (band === edges.length) break;
      bands[band] += bins[i];
      sum += bins[i];
      // The geometric mean measures the broad floor between peaks.
      // A few very bright partials should not count as pick noise.
      if (band >= 2) {
        counts[band]++;
        noise[band] += Math.log(Math.max(1e-100,bins[i]));
      }
      if (hz >= 30 && hz < 2400 && bins[i] > bins[peak]) peak = i;
    }
    const scale = 1 / (sum || 1);
    for (let i=0; i<bands.length; i++) {
      bands[i] *= scale;
      if (counts[i] && sum) noise[i] = Math.exp(noise[i] / counts[i]) * counts[i] * scale;
      else noise[i] = 0;
    }
    // Normalize the underlying FFT once, including for the reference.
    for (let i=0; i<bins.length; i++) bins[i] *= scale;
    return { bands, noise, bins, step, hz:peak*step, power:sum/(length*size) };
  };
}

function observe(clip: Clip, window: Window, measure: ReturnType<typeof makeMeter>) {
  const {rate} = clip;
  const start = Math.max(0, Math.round(window.start * rate));
  const end = Math.max(start, Math.round(window.end * rate));
  const part = {rate,left:clip.left.subarray(start,end),right:clip.right.subarray(start,end)};
  const duration = Math.max(0,window.end-window.start);
  let energy = 0;
  for (let i=0; i<part.left.length; i++) energy += part.left[i]**2 + part.right[i]**2;
  if (!Number.isFinite(energy)) throw Error('The comparison contains invalid audio.');
  const rms = Math.sqrt(energy / (2 * Math.max(1,end-start)));
  // Short transforms resolve successive contacts at the attack. Longer
  // transforms separate the string partials. Keep both inside this note.
  const strike = Math.min(.036,duration*.5);
  const attack = Array.from({length:5}, (_,i) => measure(part,(i+.5)*strike/5,.012));
  const width = Math.min(.064,duration*.72);
  const count = Math.max(2,Math.min(7,Math.ceil(duration/.04)));
  const body = Array.from({length:count}, (_,i) =>
    measure(part,width/2 + i*(duration-width)/(count-1),width));
  const keys = [...new Set(window.notes?.map(n=>n.key).filter(k=>Number.isFinite(k) && k>=0 && k<=127))];
  const pitches = keys.slice(0,6).map(k=>440 * 2 ** ((k-69)/12));
  if (!pitches.length) pitches.push(body[Math.floor(count/2)].hz || body[0].hz || 110);
  return { rms, part, attack, body, pitches };
}

export function describeObjectives(clip: Clip, windows: readonly Window[]) {
  if (!Number.isFinite(clip.rate) || clip.rate<8000 || clip.rate>192000 ||
      clip.left.length!==clip.right.length) throw Error('Invalid comparison audio.');
  const measure = makeMeter(clip.rate);
  const features = windows.map(w=>observe(clip,w,measure));
  return { clip,features,loudest:features.reduce((max,f)=>Math.max(max,f.rms),0) };
}
type Analysis = ReturnType<typeof describeObjectives>;
type Observation = Analysis['features'][number];
type Frame = Observation['body'][number];

function partial(frame:Frame, hz:number, radius:number) {
  const {step,bins} = frame;
  let sum = 0;
  const end = Math.min(bins.length,Math.ceil((hz+radius)/step));
  for (let i=Math.max(1,Math.floor((hz-radius)/step));i<end;i++) {
    sum += bins[i] * unit(2 - 2*Math.abs(i*step-hz)/radius);
  }
  return sum;
}

function meanGap(a:Float64Array, b:Float64Array, first:number) {
  let total = 0;
  for (let i=first;i<a.length;i++) total += gap(a[i],b[i]);
  return total / (a.length-first);
}

function partialErrors(a: Frame, b: Frame, startA: Frame, startB: Frame, pitches:number[]) {
  let fundamental=0, harmonics=0, decay=0, weights=0;
  for (const pitch of pitches) {
    // Limit overlap between neighbours while allowing secondary partials
    // to be slightly sharp. Short notes have lower spectral resolution.
    const radius = Math.max(pitch*.48, 1.65*Math.max(a.step,b.step));
    const limit = Math.min(160,Math.floor(16000/pitch));
    for (let n=1;n<=limit;n++) {
      const hz = pitch*n;
      const x = partial(a,hz,radius), y = partial(b,hz,radius);
      if (n===1) { fundamental+=gap(x,y); continue; }
      const x0 = partial(startA,hz,radius), y0 = partial(startB,hz,radius);
      // A fourth-root weighting gives quieter but audible upper harmonics
      // some leverage. Keep the weights fixed to the target recording.
      const weight = Math.max(x,x0) ** .25;
      harmonics += weight * gap(x,y);
      decay += weight * unit(Math.abs(logRatio(x,x0)-logRatio(y,y0))/30);
      weights += weight;
    }
  }
  return {fundamental:fundamental/pitches.length, harmonics:harmonics/(weights||1), decay:decay/(weights||1)};
}

function compareWindow(a:Observation, b:Observation):Priorities {
  if (a.rms<silence || b.rms<silence) return levels(a.rms<silence && b.rms<silence ? 0 : 1);
  const out = levels(0);
  const aMax = Math.max(...a.attack.map(f=>f.power), ...a.body.map(f=>f.power)) || 1;
  const bMax = Math.max(...b.attack.map(f=>f.power), ...b.body.map(f=>f.power)) || 1;
  let attackWeight=0, contactNoise=0, bodyWeight=0, tailWeight=0;
  a.attack.forEach((f,i)=>{
    const g=b.attack[i];
    const weight = Math.sqrt(f.power/aMax);
    const dynamics = gap(f.power/aMax,g.power/bMax);
    const noise = meanGap(f.noise,g.noise,2);
    contactNoise += weight*noise;
    out.attack += weight*(.55*meanGap(f.bands,g.bands,0)+.25*noise+.2*dynamics);
    attackWeight += weight;
  });
  out.attack /= attackWeight || 1;
  a.body.forEach((f,i)=>{
    const g=b.body[i];
    const weight = Math.sqrt(f.power/aMax);
    if (!weight) return;
    const p = partialErrors(f,g,a.body[0],b.body[0],a.pitches);
    out.fundamental += weight*p.fundamental;
    out.harmonics += weight*p.harmonics;
    out.noise += weight*meanGap(f.noise,g.noise,2);
    bodyWeight += weight;
    // Keep the 2–4, 4–10 and 10–16 kHz ratios separate across the body.
    // A brighter transient alone cannot compensate for a dull release.
    if (i) {
      out.brightness += weight*meanGap(f.bands,g.bands,3);
      let fade = 0;
      for (let k=3;k<6;k++) {
        const x=logRatio(f.bands[k],a.body[0].bands[k]);
        const y=logRatio(g.bands[k],b.body[0].bands[k]);
        fade += unit(Math.abs(x-y)/30)/3;
      }
      out.decay += weight*(.6*p.decay+.4*fade);
      tailWeight += weight;
    }
  });
  for (const key of ['fundamental','harmonics','noise'] as const) out[key] /= bodyWeight || 1;
  if (attackWeight) out.noise = .7*out.noise + .3*contactNoise/attackWeight;
  out.brightness /= tailWeight || 1;
  out.decay /= tailWeight || 1;
  return out;
}

function addWave(scores: Priorities, wave: WaveComparison) {
  scores.waveform = unit(1-Math.abs(wave.correlation));
  scores.envelope = unit(wave.envelopeError);
}

// All components are errors in [0,1]. Weights are a separate operation so
// the same measurements can be used to inspect any matching priority.
export function compareObjectives(ref:Analysis, trial:Analysis, priorities:Partial<Priorities>={},
  wave?: WaveComparison, perWave?: readonly WaveComparison[]) {
  if (ref.features.length!==trial.features.length) throw Error('Use the same note windows for both recordings.');
  const weights = levels(0);
  let sum=0;
  for (const key of objectiveKeys) {
    const v=priorities[key] ?? defaultPriorities[key];
    weights[key]=Number.isFinite(v) ? unit(v/100) : 0;
    sum+=weights[key];
  }
  const score = (values:Priorities) => unit(objectiveKeys.reduce((n,k)=>n+values[k]*weights[k],0)/(sum||1));
  if (!wave && (weights.waveform || weights.envelope)) wave=compareWave(ref.clip,trial.clip);
  const components=levels(0);
  let total=0;
  const perComponent = ref.features.map((a,i)=>{
    const b=trial.features[i];
    const values=compareWindow(a,b);
    const silent=a.rms<silence || b.rms<silence;
    const local=perWave?.[i] ?? (ref.features.length===1 ? wave : undefined);
    if (!silent && (local || weights.waveform || weights.envelope))
      addWave(values,local??compareWave(a.part,b.part));
    for (const k of objectiveKeys) values[k]=values[k]<1e-10 ? 0 : unit(values[k]);
    const weight=Math.max(a.rms/(ref.loudest||1),b.rms/(trial.loudest||1));
    for (const k of objectiveKeys) components[k]+=weight*values[k];
    total+=weight;
    return values;
  });
  for (const k of objectiveKeys) components[k]=unit(components[k]/(total||1));
  if (wave && ref.loudest>=silence && trial.loudest>=silence) addWave(components,wave);
  for (const k of objectiveKeys) if (components[k]<1e-10) components[k]=0;
  return {error:score(components),perWindow:perComponent.map(score),components,perComponent};
}
