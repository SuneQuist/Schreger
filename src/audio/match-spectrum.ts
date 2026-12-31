import type { Clip } from './reference';
import type { MatchWindow } from './match-distance';
import { bandPower } from './inspection-analysis';
import { spectrumFrames } from './spectrum';

export const spectrumEdges = [20,100,250,500,1000,2000,5000,10000,16000,20000] as const;
type Window = MatchWindow & { release?: number; notes?: readonly {key:number}[] };
type PhaseName = 'impact' | 'attack' | 'early' | 'sustain' | 'late' | 'release';
type Phase = {
  name: PhaseName;
  // Times relative to the detected onset. Power is stereo mean-square
  // per band, not the percentage of that frame's energy in each band.
  startMs:number;
  endMs:number;
  power:number[];
};

export type SpectrumProfile = {
  upperHz:number;
  centroidHz:number;
  rolloffHz:number;
  shares:number[];
  onsetMs:number;
  power:number;
  phases:Phase[];
  highChangeDb:number|null;
  highReliable:boolean;
};

const sum = (values:number[],count=values.length) => {
  let total=0;
  for(let i=0;i<count;i++) total+=values[i];
  return total;
};
const unit = (v:number)=>Math.max(0,Math.min(1,v));
const ratio = (x:number,y:number)=>10*Math.log10(x/y);

// Use Signal inspection's Parseval-normalized, overlapping stereo windows
// and fractional bin edges. A first-sample transient has full weight here.
function spectrum(clip: Clip) {
  const {left,right,rate}=clip;
  const {power,step}=spectrumFrames(left,right,rate);
  const bands=spectrumEdges.slice(1).map((end,i)=>bandPower(power,step,spectrumEdges[i],Math.min(end,clip.bandLimit??Infinity)));
  return {power,step,bands};
}

export function wholeSpectrum(clip: Clip) {
  const upperHz=Math.min(20000,clip.bandLimit??Infinity,clip.rate/2);
  const {bands,power,step}=spectrum(clip);
  const total=sum(bands);
  let centroid=0,cumulative=0,rolloffHz=0;
  for(let i=1;i<power.length && i-.5<upperHz/step;i++) {
    const low=Math.max(i-.5,20/step),high=Math.min(i+.5,upperHz/step);
    const v=power[i]*Math.max(0,high-low);
    centroid+=v*i*step;
    if(v>0 && !rolloffHz && cumulative+v>=.95*total)
      rolloffHz=step*(low+(high-low)*(.95*total-cumulative)/v);
    cumulative+=v;
  }
  return {upperHz,power:total,centroidHz:centroid/(total||1),rolloffHz,
    shares:bands.map(x=>x/(total||1))};
}

// Short FFT cuts through strong bass can masquerade as treble. As in
// Signal inspection, flag low readings near the two cut edges' leakage.
function reliable(clip:Clip, high:number) {
  const {left,right,rate}=clip;
  const edges=(x:Float32Array)=>x[0]**2+x[x.length-1]**2;
  const cot=(hz:number)=>1/Math.tan(Math.PI*hz/rate);
  const leak=(edges(left)+edges(right))*(cot(5000)-cot(20000))/(4*Math.PI*left.length);
  return high>10*leak && high>1e-8*sumSquares(clip);
}

function sumSquares({left,right}:Clip) {
  let energy=0;
  for(let i=0;i<left.length;i++) energy+=left[i]**2+right[i]**2;
  return energy/(2*left.length);
}

function describe(clip:Clip,window:Window):SpectrumProfile {
  const {rate}=clip;
  const first=Math.max(0,Math.round(window.start*rate));
  const end=Math.min(clip.left.length,Math.round(window.end*rate));
  const slice=(i:number,j:number):Clip=>({rate,bandLimit:clip.bandLimit,left:clip.left.subarray(i,j),right:clip.right.subarray(i,j)});
  const duration=Math.max(0,end-first);
  if(duration<4) return {upperHz:Math.min(20000,clip.bandLimit??Infinity,rate/2),power:0,centroidHz:0,rolloffHz:0,
    shares:Array(9).fill(0),onsetMs:0,phases:[],highChangeDb:null,highReliable:false};
  const part=slice(first,end);
  let peak=0;
  for(let i=0;i<duration;i++) peak=Math.max(peak,Math.abs(part.left[i]),Math.abs(part.right[i]));
  if(!Number.isFinite(peak)) throw Error('The comparison contains invalid audio.');
  let onset=first;
  while(onset<end && Math.max(Math.abs(clip.left[onset]),Math.abs(clip.right[onset]))<peak*.01) onset++;
  const onsetMs=(onset-first)*1000/rate;
  const base=wholeSpectrum(part);
  const release=window.release===undefined ? end : Math.min(end,Math.max(onset,Math.round(window.release*rate)));
  const phases:Phase[]=[];
  const samples=(ms:number)=>Math.round(rate*ms/1000);
  // Preserve the canonical windows whenever the note lasts 180 ms.
  // Compress earlier windows on shorter notes, and measure release apart.
  const scale=Math.min(1,(release-onset)/samples(180));
  function phase(name:PhaseName,start:number,stop:number) {
    if(stop-start<samples(3)) return;
    const c=slice(start,stop), {bands}=spectrum(c);
    phases.push({name,startMs:(start-onset)*1000/rate,endMs:(stop-onset)*1000/rate,power:bands});
    return {c,high:bands[6]+bands[7]+bands[8]};
  }
  const time=(ms:number)=>Math.min(release,onset+samples(ms*scale));
  phase('impact',onset,time(10));
  const attack=phase('attack',onset,time(40));
  phase('early',time(40),time(80));
  const sustain=phase('sustain',time(80),time(180));
  phase('late',time(180),release);
  phase('release',release,end);
  let highChangeDb:number|null=null, highReliable=false;
  // Only label this fixed diagnostic when BOTH intervals and the full
  // 5–20 kHz band exist. Short-note comparisons still use adapted phases.
  if(scale===1 && base.upperHz===20000 && attack?.high && sustain?.high) {
    highChangeDb=ratio(sustain.high,attack.high);
    highReliable=reliable(attack.c,attack.high) && reliable(sustain.c,sustain.high);
  }
  return {...base,onsetMs,phases,highChangeDb,highReliable};
}

export function describeSpectrum(clip:Clip, windows:readonly Window[]) {
  if(!Number.isFinite(clip.rate)||clip.rate<8000||clip.rate>192000||clip.left.length!==clip.right.length)
    throw Error('Invalid comparison audio.');
  const features=windows.map(w=>describe(clip,w));
  return {features,loudest:features.reduce((max,f)=>Math.max(max,f.power),0)};
}

type Description=ReturnType<typeof describeSpectrum>;

function compareWindow(a:SpectrumProfile,b:SpectrumProfile) {
  // Compare only complete shared bands across unlike recording rates.
  let count=spectrumEdges.length-1;
  while(count>0 && spectrumEdges[count]>Math.min(a.upperHz,b.upperHz)) count--;
  const fa=sum(a.shares,count), fb=sum(b.shares,count);
  if(!fa || !fb) {
    const error=fa===fb?0:1;
    return {balance:error,temporal:error};
  }
  let squared=0;
  for(let i=0;i<count;i++)
    squared+=(Math.sqrt(a.shares[i]/fa)-Math.sqrt(b.shares[i]/fb))**2;
  const distance=Math.sqrt(.5*squared);
  const pitchGap=(x:number,y:number)=>unit(Math.abs(Math.log2((x+20)/(y+20)))/2);
  const balance=a.upperHz===b.upperHz ?
    .68*distance+.22*pitchGap(a.centroidHz,b.centroidHz)+.10*pitchGap(a.rolloffHz,b.rolloffHz) : distance;

  // Normalize all phases by the SAME whole-note power for this take.
  // Compare the level relative to the note as well as each band's change
  // since attack. The target determines reliability and frequency weights.
  const pa=fa*a.power, pb=fb*b.power;
  const ref=a.phases.find(p=>p.name==='attack'), trial=b.phases.find(p=>p.name==='attack');
  const db=(power:number,base:number)=>10*Math.log10(power/base+1e-6);
  let cost=0,weight=0;
  for(const p of a.phases) {
    const q=b.phases.find(x=>x.name===p.name);
    if(!q) {cost+=1;weight+=1;continue;}
    const duration=Math.min(p.endMs-p.startMs,q.endMs-q.startMs);
    for(let i=0;i<count;i++) {
      // A 10 ms impact cannot resolve the lowest bands. Reduce those
      // terms instead of treating short-window leakage as a bass change.
      const resolution=unit(duration*(spectrumEdges[i+1]-spectrumEdges[i])/3000);
      const w=resolution*(a.shares[i]/fa)**.25;
      const level=db(p.power[i],pa)-db(q.power[i],pb);
      const delta=ref && trial && p.name!=='attack' && p.name!=='impact'
        ? level-db(ref.power[i],pa)+db(trial.power[i],pb) : level;
      cost+=w*(.55*unit(Math.abs(level)/24)+.45*unit(Math.abs(delta)/24));
      weight+=w;
    }
  }
  let temporal=weight?cost/weight:balance;
  if(a.highReliable && a.highChangeDb!==null && count===9) {
    const high=b.highChangeDb===null ? 1 : unit(Math.abs(a.highChangeDb-b.highChangeDb)/24);
    temporal=.8*temporal+.2*high;
  }
  return {balance:unit(balance),temporal:unit(temporal)};
}

export function compareSpectrum(target:Description,candidate:Description) {
  if(target.features.length!==candidate.features.length)
    throw Error('Use the same note windows for both recordings.');
  let balance=0, temporal=0, total=0;
  const perWindow=target.features.map((a,i)=>{
    const b=candidate.features[i];
    const value=compareWindow(a,b);
    const weight=Math.sqrt(Math.max(a.power/(target.loudest||1),b.power/(candidate.loudest||1)));
    balance+=weight*value.balance;
    temporal+=weight*value.temporal;
    total+=weight;
    return value;
  });
  return {balance:unit(balance/(total||1)),temporal:unit(temporal/(total||1)),perWindow};
}
