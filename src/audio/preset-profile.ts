// Shared by the library worker and the final full-engine comparisons.
// Only these small measurements are persisted. They contain no audio or score data.
import { frameMeter } from './spectrum';
import type { Patch } from '../core/project';

export const PROBE_RATE = 32000;
export const PROFILE_VERSION = 'schreger-45.2/spessa-4.4.15/dry-held/' + PROBE_RATE;
export interface Probe { key:number; velocity:number; durationMs:number; releaseMs?:number }
export interface Regions {voices:number;loops:number;adjacent:boolean;changes:number;zones?:number[][]}
export interface PresetDetail extends Regions {
  phase:number; repeat:number; releaseDb:number;
}
export interface Frame {
  level:number; // Relative to the loudest 5 ms
  centroid:number;
  bands:number[];
  harmonics:number[];
  texture:number;
  width:number;
}
export interface PresetProfile {
  detail?:PresetDetail;
  level:number;
  crest:number;
  attack:number;
  envelope:number[];
  frames:Frame[];
}
export interface Signal {left:Float32Array;right:Float32Array;rate:number}
export interface BankSource {id:string;name:string;data:Blob;presets:Patch[]}
export type ProfileRow={patch:Patch;profiles:(PresetProfile|null)[]};
export interface BankJob {
  bank:BankSource;
  probes:Probe[];
  refresh:boolean;
}
export type BankReply =
  | {kind:'progress';done:number;total:number}
  | {kind:'error';message:string}
  | {kind:'complete';rows:ProfileRow[];cached:number;rendered:number;failed:number;stored:boolean;digest:string};

export function calibration(key:number,velocity:number,neighbor?:number):Probe[]{
  if(!Number.isInteger(key)||key<0||key>127||!Number.isInteger(velocity)||velocity<1||velocity>127)
    throw Error('A preset profile needs an audible MIDI note.');
  // A second register and a contrast in touch are diagnostics. Only gestures
  // actually supplied by the musician can influence the similarity score.
  const second=Number.isInteger(neighbor)&&neighbor!==key&&neighbor!==undefined&&neighbor>=0&&neighbor<=127
    ? neighbor : key+(key<=120?7:-7);
  return [{key,velocity,durationMs:420},{key,velocity:velocity>=84?56:112,durationMs:210},
    {key:second,velocity,durationMs:420}];
}
export const probeKey=(p:Probe)=>[p.key,p.velocity,p.durationMs].join(':')+
  (p.releaseMs===undefined?'':':detail2:'+p.releaseMs);
export function profileKey(hash:string,patch:Patch,p:Probe,version=PROFILE_VERSION) {
  return [hash,version,Number(patch.isDrum),patch.bankMSB,patch.bankLSB,patch.program,probeKey(p)].join(':');
}

const windows=[[0,35],[35,95],[95,180],[180,355]];
const edges=[85,160,280,500,900,1500,2500,4000,6800,11000,14500];
const meters=new Map<number,ReturnType<typeof frameMeter>>();
const db=(p:number)=>10*Math.log10(Math.max(1e-8,p));
function measure(input:Signal,first:number,end:number,key:number,top:number):Frame{
  const {left,right,rate}=input, count=end-first;
  const size=2**Math.ceil(Math.log2(count));
  if(!meters.has(size))meters.set(size,frameMeter(size));
  const spectrum=meters.get(size)!(left,right,first,count);
  const fundamental=440*2**((key-69)/12);
  let power=0,moment=0,between=0,energy=0,side=0,index=0;
  const bands=edges.map(()=>0),harmonics=Array<number>(12).fill(0);
  for(let i=first;i<end;i++){
    energy+=(left[i]**2+right[i]**2)/2;
    side+=((left[i]-right[i])*.5)**2;
  }
  // Integrate fractional bin overlap. Whole-bin assignment biases a
  // 32 kHz library probe against a 44.1/48 kHz reference near band edges.
  const step=rate/size;
  for(let i=1;i<spectrum.length;i++){
    const f=i*step,lo=Math.max(20,f-step/2),hi=Math.min(edges[edges.length-1],f+step/2);
    if(hi<=lo)continue;
    const density=spectrum[i]/step;
    const value=density*(hi-lo);
    power+=value;moment+=value*f;
    while(index<edges.length-1&&lo>=edges[index])index++;
    const split=Math.min(hi,edges[index]);
    bands[index]+=(split-lo)*density;
    if(split<hi)bands[index+1]+=(hi-split)*density;
    const radius=Math.min(.43*fundamental,Math.max(1.35*rate/count,.019*f));
    let inside=0;
    for(let n=Math.max(1,Math.ceil((lo-radius)/fundamental));n*fundamental<hi+radius;n++){
      const center=n*fundamental;
      const weight=density*Math.max(0,Math.min(hi,center+radius)-Math.max(lo,center-radius));
      if(n<=harmonics.length)harmonics[n-1]+=weight;
      inside+=weight;
    }
    between+=Math.max(0,value-inside);
  }
  const normalized=(x:number)=>Math.sqrt(x/(power||1));
  return {level:db(energy/count/top),centroid:moment/(power||1),width:Math.sqrt(side/(energy||1)),
    bands:bands.map(normalized),harmonics:harmonics.map(normalized),texture:between/(power||1)};
}
export function profileSignal(input:Signal,key:number):PresetProfile|null{
  const {left,right,rate}=input;
  if(left.length!==right.length||!Number.isFinite(rate)||rate<8000||rate>192000||
      !Number.isInteger(key)||key<0||key>127||left.length<.04*rate)return null;
  const hop=Math.round(rate*.005);
  const energy:number[]=[];
  let peak=0,top=0;
  for(let at=0;at+hop<=left.length;at+=hop){
    let value=0;
    for(let i=at;i<at+hop;i++){
      value+=(left[i]**2+right[i]**2)*.5;
      peak=Math.max(peak,Math.abs(left[i]),Math.abs(right[i]));
    }
    energy.push(value/hop);
    top=Math.max(top,value/hop);
  }
  if(!(top>1e-12)||!Number.isFinite(peak)||!Number.isFinite(top))return null;
  const start=energy.findIndex(e=>e>=top*.003);
  const envelope=energy.slice(start,start+76).map(v=>db(v/top));
  if(envelope.length<6)return null;
  const frames:Frame[]=[];
  for(const [a,b]of windows){
    const first=start*hop+Math.round(rate*a/1000);
    const end=Math.min(left.length,start*hop+Math.round(rate*b/1000));
    if(end-first<(b-a)*rate*.00075)break;
    frames.push(measure(input,first,end,key,top));
  }
  if(!frames.length)return null;
  return {level:db(top),crest:db(peak**2/top),attack:5*energy.slice(start).findIndex(x=>x>=top*.631),envelope,frames};
}
// Detailed probes are requested only for the selected preset. The repeated
// strike, release and stereo measurements share no PCM with the cache.
export function presetDetail(sample:Signal,repeated:Signal,offMs:number,regions:Regions):PresetDetail{
  const {left,right,rate}=sample;
  const off=Math.round(offMs*rate/1000);
  const end=Math.min(Math.round(rate*.12),off,repeated.left.length);
  let ll=0,rr=0,lr=0,aa=0,bb=0,ab=0,held=0,tail=0;
  const span=Math.round(.08*rate);
  for(let i=0;i<off;i++){
    const l=left[i],r=right[i];
    ll+=l*l; rr+=r*r; lr+=l*r;
    if(i<end){
      const x=repeated.left[i],y=repeated.right[i];
      aa+=l*l+r*r; bb+=x*x+y*y; ab+=x*l+y*r;
    }
    if(i>=off-span)held+=l*l+r*r;
  }
  for(let i=off+span;i<off+2*span;i++)tail+=left[i]**2+right[i]**2;
  const corr=(x:number,y:number,z:number)=>Math.max(-1,Math.min(1,z/Math.sqrt(Math.max(x*y,1e-28))));
  return {...regions,phase:corr(ll,rr,lr),repeat:corr(aa,bb,ab),
    releaseDb:Math.min(30,db(tail/Math.max(1e-16,held)))};
}

const finite=(x:unknown)=>typeof x==='number'&&Number.isFinite(x);
const vector=(v:unknown,n:number)=>Array.isArray(v)&&v.length===n&&v.every(finite);
export function validProfile(p:PresetProfile|null):boolean{
  const d=p?.detail;
  if(d?.zones!==undefined&&(!Array.isArray(d.zones)||d.zones.length>8||!d.zones.every(row=>
    vector(row,3)&&row.every(Number.isInteger)&&row[0]>=0&&row[0]<=7&&row[1]>=64&&row[1]<=96&&row[2]>=96&&row[2]<=120)))return false;
  if(d!==undefined&&(!d||![d.phase,d.repeat,d.releaseDb,d.voices,d.loops,d.changes].every(finite)||
    typeof d.adjacent!=='boolean'||Math.abs(d.phase)>1||Math.abs(d.repeat)>1||
    d.loops<0||d.voices<d.loops||d.changes<0))return false;
  return p===null || !!p && finite(p.level)&&finite(p.crest)&&finite(p.attack)&&
    Array.isArray(p.envelope)&&p.envelope.length>=6&&p.envelope.length<=76&&p.envelope.every(finite)&&
    Array.isArray(p.frames)&&p.frames.length>0&&p.frames.length<=4&&p.frames.every(f=>
      !!f&&finite(f.level)&&finite(f.centroid)&&finite(f.width)&&finite(f.texture)&&
      vector(f.bands,edges.length)&&vector(f.harmonics,12));
}

function distance(a:number[],b:number[]){
  let d=0;
  for(let i=0;i<a.length;i++)d+=(a[i]-b[i])**2;
  return Math.sqrt(d/2);
}
const clip=(x:number)=>Math.min(1,Math.abs(x));
// Bounded distance, lower is closer. No penalty for a different recording gain.
// Square-root power distances keep quieter overtones audible in the comparison.
export function compareProfiles(a:PresetProfile,b:PresetProfile){
  let sum=0,spectrum=0,harmonics=0,texture=0,space=0,decay=0,brightness=0;
  for(let i=0;i<a.frames.length;i++){
    const x=a.frames[i],y=b.frames[i];
    const weight=[1.35,1.15,1,.7][i];
    sum+=weight;
    if(!y){
      spectrum+=weight;harmonics+=weight;texture+=weight;space+=weight;decay+=weight;brightness+=weight;
      continue;
    }
    const audible=Math.max(0,Math.min(1,(Math.min(x.level,y.level)+54)/36));
    spectrum+=weight*audible*distance(x.bands,y.bands);
    harmonics+=weight*audible*distance(x.harmonics,y.harmonics);
    brightness+=weight*audible*clip(Math.log2((x.centroid+80)/(y.centroid+80))/2.5);
    texture+=weight*audible*Math.abs(x.texture-y.texture);
    space+=weight*audible*Math.abs(x.width-y.width);
    decay+=weight*clip((x.level-y.level)/22);
  }
  const envelope=a.envelope.reduce((s,v,i)=>s+clip((Math.max(-55,v)-Math.max(-55,b.envelope[i]??-80))/22),0)/a.envelope.length;
  const attack=.65*clip((a.attack-b.attack)/70)+.35*clip((a.crest-b.crest)/15);
  const parts={spectrum:spectrum/sum,harmonics:harmonics/sum,brightness:brightness/sum,
    texture:texture/sum,space:space/sum,decay:decay/sum,envelope,attack};
  const score=100*(.27*parts.spectrum+.2*parts.harmonics+.1*parts.brightness+.09*parts.texture+
    .035*parts.space+.09*parts.decay+.14*envelope+.075*attack);
  return {score,parts};
}
