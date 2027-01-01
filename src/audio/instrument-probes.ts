import { isFretted, type Family } from '../core/families';
import { INSTRUMENT_REVISION, MAX_REGIONS, localContour, readInstrumentProfile, type InstrumentRegion } from '../core/instrument-profile';
import { patchId, type Patch } from '../core/project';
import { preservesOriginal } from './enhancement';
import { presetDetail, profileSignal, type Signal } from './preset-profile';
import type { openPresetSampler } from './preset-sampler';
import { frameMeter } from './spectrum';

type Sampler=Awaited<ReturnType<typeof openPresetSampler>>;
type Point={key:number;velocity:number};
type Progress=(stage:'sampling'|'refining',done:number,total:number)=>void;
const gate=420,duration=620;
const clip=(x:number)=>Math.min(1,Math.max(0,x));
const round=(x:number)=>Math.round(x*10000)/10000;
const distance=(a:number[],b:number[])=>Math.sqrt(.5*a.reduce((s,x,i)=>s+(x-b[i])**2,0));
const meter=new Map<number,ReturnType<typeof frameMeter>>();

// Estimate the strongest partial in three overlapping Hann windows. A pitch
// span is evidence of movement. It cannot distinguish playing vibrato from
// beating, detuning or modulation in the recording. -1 means unmeasurable.
export function pitchMovement(signal:Signal,key:number,harmonics:number[]) {
  const unknown={pitchSpan:-1,deviation:-1};
  const {rate,left,right}=signal;
  const root=440*2**((key-69)/12);
  const length=Math.round(rate*.13),size=2**Math.ceil(Math.log2(length*2));
  if(!meter.has(size))meter.set(size,frameMeter(size));
  const transform=meter.get(size)!;
  const index=harmonics.indexOf(Math.max(...harmonics));
  if(harmonics[index]<.045||root*(index+1)<60||root*(index+1)>.42*rate)return unknown;
  const offsets=[.085,.18,.275].map(t=>{
    const power=transform(left,right,Math.round(rate*t),length);
    return harmonics.map((v,i)=>{
      const hz=root*(i+1),radius=Math.min(root*.33,Math.max(10,hz*.034));
      if(v<.025||hz<60||hz>.42*rate)return;
      const lo=Math.max(2,Math.floor((hz-radius)*size/rate));
      const hi=Math.ceil((hz+radius)*size/rate);
      let k=lo;
      for(let j=lo+1;j<=hi;j++)if(power[j]>power[k])k=j;
      if(k===lo||k===hi||power[k]<=1e-10)return;
      const a=Math.log(Math.max(1e-16,power[k-1])),b=Math.log(power[k]),c=Math.log(Math.max(1e-16,power[k+1]));
      if(2*b-a-c<=1e-8)return;
      const f=(k+.5*(c-a)/(2*b-a-c))*rate/size;
      const cents=1200*Math.log2(f/hz);
      if(Math.abs(cents)<90)return cents;
    });
  });
  const primary=offsets.flatMap(o=>o[index]??[]);
  if(primary.length!==3)return unknown;
  const errors=offsets.flatMap((o,i)=>o.flatMap((c,j)=>c===undefined||index===j?[]:[Math.abs(c-primary[i])]));
  return {pitchSpan:round(Math.max(...primary)-Math.min(...primary)),
    deviation:errors.length>=3?round(errors.reduce((a,b)=>a+b)/errors.length):-1};
}

// Representative probes span several registers. Kit sounds remain exact-key.
export function initialProbes(family:Family,drum:boolean):Point[] {
  const center=drum?38:family==='bass'?43:isFretted(family)?55:family==='flute'?72:family==='bowed'?62:60;
  const keys=drum?[36,38,42,46,49,51,45,41,37,44]:
    [0,-12,12,-7,7,-4,4,1,-17,17].map(n=>center+n);
  return [...keys.map(key=>({key,velocity:88})),...[48,116].map(velocity=>({key:center,velocity}))];
}

// Rank candidate pairs by observed layer edges, register changes, and
// differences in rendered tone. At most half the budget goes to refinement.
export function refineProbes(initial:Point[],regions:InstrumentRegion[],drum:boolean):Point[] {
  const found:{point:Point;score:number}[]=[];
  const point=(key:number,velocity:number,score:number)=>{
    if(key<0||key>127||velocity<1||velocity>127||initial.some(p=>p.key===key&&p.velocity===velocity))return;
    const existing=found.find(e=>e.point.key===key&&e.point.velocity===velocity);
    if(existing)existing.score=Math.max(existing.score,score);
    else found.push({point:{key,velocity},score});
  };
  const sorted=regions.filter(r=>r.velocity===88).sort((a,b)=>a.key-b.key);
  for(const [i,r] of sorted.entries()) {
    // Listen directly on the other side of a velocity boundary.
    const central=r.key===initial[0].key;
    if(r.low>1)point(r.key,r.low-1,central?5:3);
    if(r.high<127)point(r.key,r.high+1,central?5:3);
    const prior=sorted[i-1];
    if(drum||!prior||r.key-prior.key<2)continue;
    const contrast=Math.abs(r.attackMs-prior.attackMs)/45+Math.abs(r.level-prior.level)/8+
      Math.abs(r.releaseDb-prior.releaseDb)/24+distance(r.harmonics,prior.harmonics);
    const gap=r.firstKey-prior.lastKey;
    if(gap>1||contrast>.8)point(Math.round((r.key+prior.key)/2),88,Math.min(4,contrast)+gap*.15);
    if(r.firstKey>r.key-4&&r.firstKey>prior.key)point(r.firstKey-1,88,1+Math.min(3,contrast));
  }
  if(sorted.length) {
    // Confirm behavior away from the central velocity even on static presets.
    for(const i of [1,Math.floor(sorted.length*.6),sorted.length-2]){
      const r=sorted[i];if(!r)continue;
      point(r.key,54,1.3);point(r.key,114,1.2);
    }
  }
  return found.sort((a,b)=>b.score-a.score).slice(0,MAX_REGIONS-initial.length).map(x=>x.point);
}

function power(s:Signal,start:number,end:number) {
  let total=0;
  for(let i=Math.round(s.rate*start/1000);i<Math.round(s.rate*end/1000);i++)
    total+=s.left[i]**2+s.right[i]**2;
  return total;
}

// Measure the local change, not the overall RMS alone. A strike has to
// differentiate the leading edge and preserve the subsequent sustain. A
// harmonic adjustment must move measured partial balance without a gain
// jump or a change to the original key release.
export function passesComparison(dry:Signal,trial:Signal,key:number,strike:boolean) {
  const change=(a:number,b:number)=>10*Math.log10((1e-14+power(trial,a,b))/(1e-14+power(dry,a,b)));
  if(Math.abs(change(0,gate))>.35||Math.abs(change(gate,duration))>.05)return false;
  if(strike){
    const edge=change(0,13);
    return edge<-.14&&edge>=-1.05&&Math.abs(change(40,gate))<.03;
  }
  if(Math.abs(change(0,25))>.03||Math.abs(change(115,230))>.55)return false;
  const before=profileSignal(dry,key),after=profileSignal(trial,key);
  if(!before||!after||before.frames.length<4||after.frames.length<4)return false;
  const movement=(p:typeof before)=>distance(p.frames[1].harmonics,p.frames[3].harmonics);
  return movement(after)>movement(before)+.0015&&Math.abs(after.attack-before.attack)<=5;
}

export function probeInstrument(sampler:Sampler,patch:Patch,family:Family,digest:string,rate:number,
  progress:Progress=()=>{}) {
  const initial=initialProbes(family,patch.isDrum),regions:InstrumentRegion[]=[];
  const original=preservesOriginal(patch);
  function probe({key,velocity}:Point) {
    const zone=sampler.zoneAt(patch,key,velocity);
    if(!zone)return;
    const dry={...sampler.render(patch,key,velocity,duration,gate),rate};
    const p=profileSignal(dry,key);
    if(!p||p.frames.length<4||p.attack>gate)return;
    const repeat={...sampler.render(patch,key,velocity,120),rate};
    const detail=presetDetail(dry,repeat,gate,{voices:zone.voices,loops:zone.loops,adjacent:false,changes:0});
    const [,early,,late]=p.frames;
    const harmonics=late.harmonics.slice(0,6).map(x=>round(clip(x*x)));
    const pitch=late.level>-42&&!patch.isDrum?pitchMovement(dry,key,harmonics):{pitchSpan:-1,deviation:-1};
    const r:InstrumentRegion={
      ...zone,...pitch,attackMs:p.attack,level:round(p.level),crest:round(p.crest),
      decayDb:round(late.level-early.level),releaseDb:round(detail.releaseDb),
      repeat:round(detail.repeat),width:round(clip(early.width)),phase:round(detail.phase),
      centroid:round(early.centroid),texture:round(clip(late.texture)),harmonics,
      motion:round(clip(distance(early.harmonics,late.harmonics))),
      confidence:round(clip((p.level+65)/22)*clip((late.level+60)/25)*clip(1.08-zone.stretch/100)),
      body:false,strike:false
    };
    regions.push(r);
    if(original||r.confidence<.7||r.phase<.2||r.texture>.68||r.repeat<=.995||late.level< -32)return;
    const verify=(strike:boolean)=>{
      const settings=localContour({...r,strike,body:!strike},strike?1:0);
      if(!settings)return false;
      const trial={...sampler.render(patch,key,velocity,duration,gate,settings),rate};
      return passesComparison(dry,trial,key,strike);
    };
    // Never stack two separately verified interventions on one voice.
    r.body=verify(false);
    if(!r.body&&p.attack<=30&&power(dry,0,13)>power(dry,0,120)*.025)r.strike=verify(true);
  }
  for(const [i,p] of initial.entries()){
    probe(p);progress('sampling',i+1,initial.length);
  }
  const refine=refineProbes(initial,regions,patch.isDrum);
  for(const [i,p] of refine.entries()){
    probe(p);progress('refining',i+1,refine.length);
  }
  return readInstrumentProfile({version:1,revision:INSTRUMENT_REVISION,digest,patch:patchId(patch),rate,family,regions});
}
