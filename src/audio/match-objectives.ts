import { describeRing,compareRing } from './ring-analysis';
import { comparePartials } from './partials-score';
import {scoreMotion} from './motion-score';
import {bindHarmonics} from './harmonic-fit';
import { attackWindow,describeMotion, compareMotion, type MotionReport } from './attack-motion';
import { detailScores } from './detail-fit';
import { compareSpectrum, describeSpectrum } from './match-spectrum';
import { comparePhases, describePhases, type PhaseFeature } from './rc37-phase';
import { measurePhase } from './rc37-meter';
import type { Clip } from './reference';
import type { MatchWindow } from './match-distance';
import { compareWave, type WaveComparison } from './match-wave';
import { frameMeter } from './spectrum';

export const motionKeys = ['lowPhase','energyTiming','contactWave','phaseEvolution','ringTexture'] as const;
export const objectiveKeys = ['attack','fundamental','harmonics','decay','noise','brightness','waveform','envelope','balance','temporal','ring','timing','contact','body','peaks',...motionKeys] as const;
export type Objective = typeof objectiveKeys[number];
export type Priorities = Record<Objective, number>;
function levels(value: number): Priorities {
  return { attack:value, fundamental:value, harmonics:value, decay:value,
    noise:value, brightness:value, waveform:value, envelope:value, balance:value, temporal:value,
    ring:value, timing:value, contact:value, body:value, peaks:value, lowPhase:value, energyTiming:value, contactWave:value, phaseEvolution:value, ringTexture:value };
}
export const defaultPriorities = levels(50);

type Window = MatchWindow & { release?: number; drum?: boolean; notes?: readonly { key: number }[] };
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

function observe(clip: Clip, window: Window, phase: PhaseFeature, measure: ReturnType<typeof makeMeter>) {
  const {rate} = clip;
  const start = Math.max(0, Math.round(window.start * rate));
  const end = Math.max(start, Math.round(window.end * rate));
  const part = {rate,left:clip.left.subarray(start,end),right:clip.right.subarray(start,end)};
  const duration = Math.max(0,window.end-window.start);
  let energy=0, peak=0;
  for (let i=0;i<part.left.length;i++) {
    const power=part.left[i]**2+part.right[i]**2;
    energy+=power;
    peak=Math.max(peak,power);
  }
  if (!Number.isFinite(energy)) throw Error('The comparison contains invalid audio.');
  const rms = Math.sqrt(energy / (2 * Math.max(1,end-start)));
  // Reuse the phase meter's exact anchor for isolated attacks. Keep the
  // score grid for chords and phrases, and the original PCM for lag and RMS.
  const onset=phase.aligned ? Math.round((phase.onsetMs??0)*rate/1000) : 0;
  const voice=onset ? {rate,left:part.left.subarray(onset),right:part.right.subarray(onset)} : part;
  const strike = Math.min(.036,duration*.5);
  const attack = Array.from({length:5}, (_,i) => measure(voice,(i+.5)*strike/5,.012));
  // Do not label short transients as resolved harmonics. Widen the body
  // window for low strings, then use band evidence if four cycles still won't fit.
  const keys = [...new Set(window.notes?.map(n=>n.key).filter(k=>Number.isFinite(k) && k>=0 && k<=127))];
  const expected = keys.slice(0,6).map(k=>440 * 2 ** ((k-69)/12));
  const width = Math.min(.16,duration,Math.max(Math.min(.064,duration*.72),...expected.map(hz=>4/hz)));
  const count = Math.max(2,Math.min(7,Math.ceil(duration/.04)));
  const body = Array.from({length:count}, (_,i) =>
    measure(voice,width/2 + i*(duration-width)/(count-1),width));
  if (!expected.length) expected.push(body[Math.floor(count/2)].hz || body[0].hz || 110);
  const quiet=(i:number)=>part.left[i]**2+part.right[i]**2<=peak*.0001;
  let first=0,last=Math.min(part.left.length,Math.round(((window.release??window.end)-window.start)*rate));
  while (first<last && quiet(first))first++;
  while (last>first && quiet(last-1))last--;
  const span=Math.min(width,(last-first)/rate);
  const pitches=window.drum ? [] : expected.filter(hz=>hz*span>=4-1e-8 && hz<rate/2);
  return { rms, part, attack, body, pitches };
}

export function describeObjectives(clip: Clip, windows: readonly Window[], eventAware=false) {
  if (!Number.isFinite(clip.rate) || clip.rate<8000 || clip.rate>192000 ||
      clip.left.length!==clip.right.length) throw Error('Invalid comparison audio.');
  const measure = makeMeter(clip.rate);
  const phases = describePhases(clip,windows,measurePhase);
  const features = windows.map((w,i)=>observe(clip,w,phases.features[i],measure));
  // The onset of a chord or a following note over another voice's tail is
  // ambiguous. Keep the existing score grid there. Separate isolated takes
  // each receive a full analysis, even in a multi-reference search.
  const motion=windows.length===1 && phases.features[0].aligned ? describeMotion(clip,windows[0],eventAware) : undefined;
  // Ringing is measured from the occupied strike, independent of how long
  // a soft preparatory sound precedes it. Keep the RC42 anchor in legacy mode.
  const strike=motion?.timing.strike;
  const ringing=motion?describeRing(strike?{...motion,start:strike.frame}:motion):undefined;
  return { clip,features,phases,motion,ringing,spectrum:describeSpectrum(clip,windows),loudest:features.reduce((max,f)=>Math.max(max,f.rms),0) };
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

// Truncate both transforms at the last complete common band and
// normalize the retained power. Never score unrecorded treble as missing.
function sharedBand(frame:Frame,count:number) {
  if(count===edges.length)return frame;
  const available=frame.bands.slice(0,count).reduce((s,x)=>s+x,0);
  const fraction=available||1;
  const bins=frame.bins.slice(0,Math.ceil(edges[count-1]/frame.step));
  return {...frame,bands:frame.bands.slice(0,count).map(x=>x/fraction),
    noise:frame.noise.slice(0,count).map(x=>x/fraction),power:frame.power*available,
    bins:bins.map(x=>x/fraction)};
}
function meanGap(a:Float64Array, b:Float64Array, first:number) {
  let total = 0;
  for (let i=first;i<a.length;i++) total += gap(a[i],b[i]);
  return total / (a.length-first);
}

function partialErrors(a: Frame, b: Frame, startA: Frame, startB: Frame, pitches:number[]) {
  let fundamental=0, harmonics=0, decay=0, weights=0;
  if (!pitches.length) return {
    fundamental:gap(a.bands[0]+a.bands[1],b.bands[0]+b.bands[1]),
    harmonics:meanGap(a.bands,b.bands,1), decay:0
  };
  for (const pitch of pitches) {
    // Limit overlap between neighbours while allowing secondary partials
    // to be slightly sharp. Short notes have lower spectral resolution.
    const radius = Math.max(pitch*.48, 1.65*Math.max(a.step,b.step));
    const limit = Math.min(160,Math.floor(Math.min(16000,a.bins.length*a.step,b.bins.length*b.step)/pitch));
    for (let n=1;n<=limit;n++) {
      const hz = pitch*n;
      const x = partial(a,hz,radius), y = partial(b,hz,radius);
      if (n===1) { fundamental+=gap(x,y); continue; }
      const x0 = partial(startA,hz,radius), y0 = partial(startB,hz,radius);
      // A fourth-root weighting gives quieter but audible upper harmonics
      // some leverage. Keep the weights fixed to the target recording.
      const weight = Math.max(x,x0) ** .25*(n<=6?2.5:1);
      harmonics += weight * gap(x,y);
      decay += weight * unit(Math.abs(logRatio(x,x0)-logRatio(y,y0))/30);
      weights += weight;
    }
  }
  return {fundamental:fundamental/pitches.length, harmonics:harmonics/(weights||1), decay:decay/(weights||1)};
}

function compareWindow(a:Observation, b:Observation):Priorities {
  if (a.rms<silence || b.rms<silence) return levels(a.rms<silence && b.rms<silence ? 0 : 1);
  const count=edges.filter(edge=>edge<=Math.min(a.part.rate,b.part.rate)/2).length;
  if(count<edges.length){
    const limit=(v:Observation)=>({...v,attack:v.attack.map(f=>sharedBand(f,count)),body:v.body.map(f=>sharedBand(f,count))});
    a=limit(a);
    b=limit(b);
  }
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
      for (let k=3;k<count;k++) {
        const x=logRatio(f.bands[k],a.body[0].bands[k]);
        const y=logRatio(g.bands[k],b.body[0].bands[k]);
        fade += unit(Math.abs(x-y)/30)/(count-3);
      }
      out.decay += weight*(a.pitches.length ? .6*p.decay+.4*fade : fade);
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
  wave?: WaveComparison, perWave?: readonly WaveComparison[], processorFrames=0,
  required?:MotionReport['errors'],requiredRing?:MotionReport['ringing'], fixed?:MotionReport['windows']['audible']) {
  if (ref.features.length!==trial.features.length) throw Error('Use the same note windows for both recordings.');
  const weights = levels(0);
  let sum=0;
  // Explicit legacy priority sets retain their previous denominator.
  const legacy=priorities.ring!==undefined && priorities.timing!==undefined &&
    motionKeys.every(k=>priorities[k]===undefined);
  for (const key of objectiveKeys) {
    const omitted=legacy&&motionKeys.some(k=>k===key) || key==='ringTexture'&&priorities.phaseEvolution!==undefined;
    const v=priorities[key] ?? (omitted?0:defaultPriorities[key]);
    weights[key]=Number.isFinite(v) ? unit(v/100) : 0;
    sum+=weights[key];
  }
  const score = (values:Priorities) => unit(objectiveKeys.reduce((n,k)=>n+values[k]*weights[k],0)/(sum||1));
  if (!wave && (weights.waveform || weights.envelope || (ref.motion && trial.motion))) wave=compareWave(ref.clip,trial.clip);
  const alignment=perWave?.[0]??wave;
  const motion=ref.motion && trial.motion && alignment
    ? compareMotion(ref.motion,trial.motion,Math.round(alignment.lagMs*ref.clip.rate/1000),
      alignment.correlation<0?-1:1) : undefined;
  if(motion&&ref.motion&&trial.motion&&fixed!==undefined){
    const marker=fixed??motion.windows.audible;
    if(marker){
      const {aFrame,bFrame}=marker;
      motion.fixed=attackWindow(ref.motion,trial.motion,bFrame-aFrame,bFrame)??undefined;
      bindHarmonics(motion,ref.motion,trial.motion);
    }
    scoreMotion(motion);
  }
  if(motion && ref.ringing && trial.ringing){
    const rows=motion.ringing=compareRing(ref.ringing,trial.ringing);
    // Compare the local spectral floor at the same pitch-relative regions.
    // Keep all target regions in the denominator when a trial loses one.
    for(const row of rows)if(row.a.bridge?.length){
      const texture=row.a.bridge.reduce((sum,x)=>{
        const y=row.b.bridge?.find(b=>b.ratio===x.ratio);
        return sum+(y?unit(Math.abs(x.flatnessDb-y.flatnessDb)/16):1);
      },0)/row.a.bridge.length;
      row.error=.7*row.error+.3*texture;
    }
    // Keep the baseline regions fixed. A candidate cannot lower its
    // cost by dropping the weaker band below the evidence threshold.
    const expected=requiredRing??rows;
    motion.errors.ringTexture=expected.length
      ? expected.reduce((sum,r)=>sum+(rows.find(row=>row.band===r.band)?.error??1),0)/expected.length
      : null;
  }
  if(motion?.a.strike && ref.motion && trial.motion) {
    motion.partialScore=comparePartials(ref.motion,trial.motion,motion);
  }
  // The renderer reports the nominal output delay separately. Only subtract
  // confirmed zero padding. Raw lag, onsets and the audio stay unchanged.
  // A reference exported through the same chain can carry the same pad.
  // Keep identical starts aligned when the delay is common to both takes.
  const latencyMs=motion && processorFrames>0 && (motion.b.firstFrame??0)>=processorFrames &&
    (motion.a.firstFrame??0)<processorFrames
    ? 1000*processorFrames/trial.clip.rate : 0;
  const correctedMs=motion && motion.a.quietMs!==null && motion.b.quietMs!==null
    ? motion.b.quietMs-motion.a.quietMs-latencyMs : null;
  const components=levels(0);
  let total=0;
  const spectral=compareSpectrum(ref.spectrum,trial.spectrum);
  const phases=comparePhases(ref.phases,trial.phases);
  const perComponent = ref.features.map((a,i)=>{
    const b=trial.features[i];
    const values=compareWindow(a,b);
    const silent=a.rms<silence || b.rms<silence;
    if (!silent) {
      const broad=spectral.perWindow[i], detail=phases.perWindow[i];
      values.balance=broad.balance;
      // Disabling both new priorities restores RC36's temporal weighting.
      // The independent attack objective always uses its original strike frames.
      values.temporal=weights.ring || weights.timing
        ? .4*broad.temporal + .6*detail.temporal : broad.temporal;
      values.ring=detail.ring;
      values.timing=correctedMs!==null && latencyMs ? unit(Math.abs(correctedMs)/20) : detail.timing;
      for(const key of motionKeys) {
        // Do not reward a trial for silencing a previously measurable band.
        values[key]=motion?.errors[key]??(required?.[key]!=null?1:0);
      }
      Object.assign(values,detailScores(detail,motion));
      // Subscores remain inside the user's original objective weights. Do
      // not dilute the broadband comparison for unresolved notes or drums.
      const local=motion?.partialScore;
      if(local){
        if(local.level!=null)values.harmonics=.55*values.harmonics+.45*local.level;
        if(local.phase!=null)values.phaseEvolution=.70*values.phaseEvolution+.30*local.phase;
        if(local.valley!=null)values.ringTexture=.82*values.ringTexture+.18*local.valley;
      }
    }
    const local=perWave?.[i] ?? (ref.features.length===1 ? wave : undefined);
    if (!silent && (local || weights.waveform || weights.envelope))
      addWave(values,local??compareWave(a.part,b.part));
    for (const k of objectiveKeys) values[k]=values[k]<1e-10 ? 0 : unit(values[k]);
    const weight=a.rms>=silence ? a.rms/(ref.loudest||1) : b.rms/(trial.loudest||1);
    for (const k of objectiveKeys) components[k]+=weight*values[k];
    total+=weight;
    return values;
  });
  for (const k of objectiveKeys) components[k]=unit(components[k]/(total||1));
  if (wave && ref.loudest>=silence && trial.loudest>=silence) addWave(components,wave);
  for (const k of objectiveKeys) if (components[k]<1e-10) components[k]=0;
  return {error:score(components),perWindow:perComponent.map(score),components,perComponent,phases,motion,latencyMs,correctedMs};
}

// Proposal previews share the objective's floor, normalization and
// complete-band rule. Window centres are supplied by the measured attack.
export function textureMeter(rate:number){
  const count=edges.filter(hz=>hz<=rate/2).length;
  const meter=makeMeter(rate);
  return (clip:Clip,centre:number,duration:number)=>{
    const x=sharedBand(meter(clip,centre,duration),count);
    if(!(x.power>1e-12)||count<=2)return;
    return {weight:Math.sqrt(x.power),gap:(other:Clip,at:number)=>{
      const y=sharedBand(meter(other,at,duration),count);
      return y.power>1e-12?meanGap(x.noise,y.noise,2):1;
    }};
  };
}
