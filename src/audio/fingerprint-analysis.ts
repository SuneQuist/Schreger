import type { Fingerprint, Resonance } from '../core/fingerprint';
import type { Clip } from './reference';
import { spectrumFrames } from './spectrum';

const clamp = (x:number,lo:number,hi:number) => Math.min(hi,Math.max(lo,x));
const round = (x:number) => Math.round(x*100)/100;
const octaves = (x:number,y:number) => Math.abs(Math.log2(x/y));

// Keep only power, attack energy and the first time moment per FFT bin.
// The energy centroid of a short impact precedes that of a ringing string
// even at the same integrated level. Stereo cancellation is avoided.
function measure(clip:Clip) {
  const {left,right,rate} = clip;
  if (!Number.isFinite(rate) || rate<8000 || rate>192000 || left.length!==right.length || left.length<16)
    throw Error('Choose a longer, valid recording for the fingerprint.');
  let time!:Float64Array, attack!:Float64Array;
  const duration=1000*left.length/rate;
  const strike=Math.min(40,duration/3);
  const {power,step}=spectrumFrames(left,right,rate,(bins,ms)=>{
    time ??= new Float64Array(bins.length);
    attack ??= new Float64Array(bins.length);
    for(let i=1;i<bins.length;i++){
      time[i]+=bins[i]*ms;
      if(ms<=strike)attack[i]+=bins[i];
    }
  },96);
  const total=power.reduce((sum,p)=>sum+p,0);
  if (!Number.isFinite(total)||total<1e-12)
    throw new SilentFingerprintError('Both recordings need audible signal to capture a fingerprint.');
  return {power,step,time,attack,duration,strike,total};
}
type Spectrum=ReturnType<typeof measure>;
export class SilentFingerprintError extends Error {}

function band(s:Spectrum, hz:number, width:number) {
  const end=Math.min(s.power.length,Math.ceil((hz+width)/s.step));
  let sum=0, time=0, attack=0;
  for(let i=Math.max(1,Math.floor((hz-width)/s.step));i<end;i++){
    const weight=clamp(2-2*Math.abs(i*s.step-hz)/width,0,1);
    sum+=weight*s.power[i];
    time+=weight*s.time[i];
    attack+=weight*s.attack[i];
  }
  return {level:sum/s.total, mean:time/(sum||1), early:attack/(sum||1)};
}

// For amplitude exp(-t/T) observed over D milliseconds the energy centroid
// is T/2 - D/(exp(2D/T)-1). Inverting that relation also handles notes cut
// off while they are ringing, where a raw energy centroid is biased low.
function decay(mean:number,duration:number) {
  let lo=5, hi=1200;
  for(let i=0;i<17;i++){
    const t=(lo+hi)/2;
    if(t/2-duration/Math.expm1(2*duration/t)<mean) lo=t;
    else hi=t;
  }
  return round((lo+hi)/2);
}

function peaks(s:Spectrum, other:Spectrum, key:number, boost:boolean) {
  const list:{mode:Resonance;score:number}[]=[];
  const {power,step}=s;
  const limit=Math.min(18000,step*power.length*.98,other.step*other.power.length*.98);
  const root=440*2**((key-69)/12);
  for(let i=1;i<power.length-1 && i*step<=limit+step;i++){
    const p=power[i];
    if(p<s.total*1e-5 || p<=power[i-1] || p<power[i+1])continue;
    // Refine a spectral peak to a fraction of a bin. Use the measured
    // half-power bandwidth for Q, limited to a stable, playable range.
    const delta=.5*(power[i-1]-power[i+1])/(power[i-1]-2*p+power[i+1]);
    const hz=(i+delta)*step;
    if(hz<35 || hz>limit)continue;
    let low=i,high=i;
    while(low>1 && power[low-1]>p*.5)low--;
    while(high<power.length-1 && power[high+1]>p*.5)high++;
    const q=clamp(hz/(step*(high-low+1)),.4,50);
    const width=Math.max(step*2,other.step*2,hz/q);
    const a=band(s,hz,width), b=band(other,hz,width);
    // Compare fractions of the entire recording's power. A recording
    // gain or polarity change alone must never create a resonance.
    const excess=10*Math.log10((a.level+1e-5)/(b.level+1e-5));
    if(excess<1 || a.level<1e-4)continue;
    const db=clamp(excess*.9,0,12)*(boost?1:-1);
    const harmonic=Math.max(1,Math.round(hz/root));
    const distance=Math.abs(hz/root-harmonic);
    const follow=clamp(100*(1-2.5*distance),0,100);
    const sensitivity=clamp(100*(a.early-s.strike/s.duration)/(1-s.strike/s.duration),0,100);
    const mode:Resonance={hz:round(hz),q:round(q),db:round(db),key,
      decay:decay(a.mean,s.duration),sensitivity:round(sensitivity),follow:round(follow)};
    list.push({mode,score:Math.abs(db)*a.level**.32});
  }
  return list;
}

export function captureFingerprint(reference:Clip,before:Clip,key:number):Fingerprint {
  if(!Number.isInteger(key)||key<0||key>127)throw Error('Choose a valid note for the fingerprint.');
  const a=measure(reference), b=measure(before);
  const candidates=[...peaks(a,b,key,true),...peaks(b,a,key,false)];
  candidates.sort((x,y)=>y.score-x.score);
  const modes:Resonance[]=[];
  for(const {mode} of candidates){
    // Avoid stacking several filters over one broad peak or offsetting
    // a small tuning difference with a closely spaced boost and cut.
    if(modes.some(m=>Math.abs(mode.hz-m.hz)<Math.max(mode.hz/mode.q,m.hz/m.q,mode.hz*.035)))continue;
    modes.push(mode);
    if(modes.length===10)break;
  }
  return {blend:100,count:1,keys:[key],modes:modes.sort((x,y)=>x.hz-y.hz)};
}

// A fixed resonance repeats at the same frequency. A string partial moves
// with MIDI pitch. Compare both hypotheses and allow each spectral peak to
// support just one pair, even for notes separated by an octave.
export function mergeFingerprints(a:Fingerprint,b:Fingerprint):Fingerprint {
  const count=a.count+b.count;
  if(count>1_000_000) throw Error('Start a new fingerprint after one million captures.');
  const mean=(x:number,y:number)=>round((x*a.count+y*b.count)/count);
  const matches:{i:number;j:number;follow:number;hz:number;cost:number}[]=[];
  for(const [i,x] of a.modes.entries())for(const [j,y] of b.modes.entries()){
    const shift=(y.key-x.key)/12;
    const fixed=octaves(x.hz,y.hz), moving=octaves(x.hz,y.hz/2**shift);
    const distance=Math.min(fixed,moving);
    if(distance>clamp(.65/Math.min(x.q,y.q),.035,.10))continue;
    const follow=shift===0 ? mean(x.follow,y.follow) : moving<fixed ? 100 : 0;
    // Prefer consistent evidence. An opposing measurement at the same
    // peak should cancel its gain instead of adding a second filter.
    const conflict=Math.sign(x.db)!==Math.sign(y.db);
    if(conflict && distance>.015)continue;
    const cost=distance+.0001*Math.abs(follow-mean(x.follow,y.follow))+.0005*Math.abs(x.db-y.db)+(conflict ? .05 : 0);
    matches.push({i,j,follow,hz:y.hz/2**(shift*follow/100),cost});
  }
  const usedA=new Set<number>(), usedB=new Set<number>();
  const modes:Resonance[]=[];
  for(const {i,j,follow,hz} of matches.sort((x,y)=>x.cost-y.cost)){
    if(usedA.has(i)||usedB.has(j))continue;
    usedA.add(i); usedB.add(j);
    const x=a.modes[i],y=b.modes[j],db=mean(x.db,y.db);
    if(Math.abs(db)<.1)continue;
    modes.push({key:x.key,hz:clamp(mean(x.hz,hz),35,18000),follow,db,q:mean(x.q,y.q),
      sensitivity:mean(x.sensitivity,y.sensitivity),decay:mean(x.decay,y.decay)});
  }
  // An isolated feature has less evidence than a recurring one. Average
  // its gain against zero without discarding every note-specific detail.
  const unpaired=(f:Fingerprint,used:Set<number>)=>f.modes.flatMap((m,i)=>
    used.has(i)?[]:[{...m,db:round(m.db*f.count/count)}]);
  const rest=[...unpaired(a,usedA),...unpaired(b,usedB)].filter(m=>Math.abs(m.db)>=.1);
  modes.push(...rest.sort((x,y)=>Math.abs(y.db)-Math.abs(x.db)).slice(0,10-modes.length));
  return {count,keys:[...new Set([...a.keys,...b.keys])],blend:a.blend,modes:modes.sort((x,y)=>x.hz-y.hz)};
}
