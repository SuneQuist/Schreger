import type { Contour } from './contour';
import { FAMILIES, type Family } from './families';
import { familyOf } from './modelling';
import { patchId, type Note, type Track } from './project';

// This profile describes the dry sampler. Keep the renderer, clock, probe
// policy and measurements together in the revision, including saved scores.
export const INSTRUMENT_REVISION = 'dry-420-620/spessa-4.4.16/1';
export const MAX_REGIONS = 24;
export interface InstrumentRegion {
  key:number; firstKey:number; lastKey:number;
  velocity:number; low:number; high:number;
  voices:number; loops:number; root:number; stretch:number;
  level:number; crest:number; attackMs:number; decayDb:number; releaseDb:number;
  centroid:number; texture:number; harmonics:number[]; motion:number;
  width:number; phase:number; repeat:number; pitchSpan:number; deviation:number;
  // Accepted only after rendering and measuring the processed probe.
  body:boolean; strike:boolean; confidence:number;
}
export interface InstrumentProfile {
  version:1; revision:string; digest:string; patch:string; rate:number;
  family:Family; regions:InstrumentRegion[]; confidence:number; summary:string;
}

const range=(x:unknown,a:number,b:number):x is number=>
  typeof x==='number'&&Number.isFinite(x)&&x>=a&&x<=b;
const integer=(x:unknown,a:number,b:number)=>range(x,a,b)&&Number.isInteger(x);
const limits={
  key:[0,127],firstKey:[0,127],lastKey:[0,127],velocity:[1,127],low:[1,127],high:[1,127],
  voices:[1,512],loops:[0,512],root:[-1,127],stretch:[0,127],
  level:[-80,48],crest:[0,60],attackMs:[0,420],decayDb:[-90,90],releaseDb:[-80,30],
  centroid:[0,15000],texture:[0,1],motion:[0,1],width:[0,1],phase:[-1,1],repeat:[-1,1],
  pitchSpan:[-1,300],deviation:[-1,300],confidence:[0,1]
} as const;

function readRegion(raw:unknown) {
  const x=raw as InstrumentRegion;
  if(!x||typeof x!=='object'||Array.isArray(x))return;
  const r={} as InstrumentRegion;
  for(const name of Object.keys(limits) as Array<keyof typeof limits>){
    const [min,max]=limits[name];
    if(!range(x[name],min,max))return;
    r[name]=x[name];
  }
  if(![r.key,r.firstKey,r.lastKey,r.velocity,r.low,r.high,r.voices,r.loops,r.root,r.stretch].every(Number.isInteger)||
    r.low>r.velocity||r.velocity>r.high||r.firstKey>r.key||r.key>r.lastKey||
    r.key-r.firstKey>4||r.lastKey-r.key>4||r.loops>r.voices||
    !Array.isArray(x.harmonics)||x.harmonics.length!==6||![...x.harmonics].every(v=>range(v,0,1))||
    typeof x.body!=='boolean'||typeof x.strike!=='boolean'||(x.body&&x.strike))return;
  r.harmonics=[...x.harmonics];
  r.body=x.body;
  r.strike=x.strike;
  return r;
}

// Cache and project data are equally untrusted. Never read arbitrary filter
// coefficients, gains, descriptions, typed arrays or audio from either one.
export function readInstrumentProfile(raw:unknown):InstrumentProfile|undefined {
  const x=raw as InstrumentProfile;
  if(!x||x.version!==1||x.revision!==INSTRUMENT_REVISION||
    typeof x.patch!=='string'||!/^(generaluser|[a-f0-9]{64}):[01]:\d{1,3}:\d{1,3}:\d{1,3}$/.test(x.patch)||
    x.patch.split(':').slice(2).some(k=>!integer(+k,0,127)||String(+k)!==k)||
    typeof x.digest!=='string'||!/^[a-f0-9]{64}$/.test(x.digest)||
    !(x.patch.startsWith('generaluser:')||x.patch.startsWith(x.digest+':'))||
    !integer(x.rate,8000,192000)||!FAMILIES.some(f=>f.id===x.family)||
    !Array.isArray(x.regions)||!x.regions.length||x.regions.length>MAX_REGIONS)return;
  const regions:InstrumentRegion[]=[];
  for(const item of x.regions) {
    const r=readRegion(item);
    if(!r||regions.some(p=>p.key===r.key&&p.velocity===r.velocity))return;
    if(x.patch.split(':')[1]==='1'&&(r.firstKey!==r.key||r.lastKey!==r.key))return;
    regions.push(r);
  }
  const confidence=Math.round(100*regions.reduce((s,r)=>s+r.confidence,0)/Math.max(6,regions.length))/100;
  const keys=new Set(regions.map(r=>r.key)).size;
  const changed=regions.filter(r=>r.strike||r.body).length;
  const summary=regions.length+' samples across '+keys+' pitches. '+
    (confidence>=.6&&changed?changed+' passed the local adjustment checks.':'Original tone retained.');
  const {version,revision,digest,patch,rate,family}=x;
  return {version,revision,digest,patch,rate,family,regions,confidence,summary};
}

export function profileFor(t:Track,bundledDigest?:string,rate?:number):InstrumentProfile|undefined {
  const p=t.intelligence?.profile,bank=t.instrument.bankId;
  if(!p||p.version!==1||p.revision!==INSTRUMENT_REVISION||p.patch!==patchId(t.instrument)||
    p.digest!==(!bank||bank==='generaluser'?(bundledDigest??p.digest):bank)||
    (rate!==undefined&&rate!==p.rate)||p.family!==familyOf(t))return;
  return p;
}

// A map of verified local rectangles, never a global interpolation surface.
// Even inside one layer, prefer a closer probe and limit velocity transfer.
export function regionFor(profile:InstrumentProfile|undefined,key:number,velocity:number) {
  if(!profile||!integer(key,0,127)||!integer(velocity,1,127))return;
  let best:InstrumentRegion|undefined, distance=Infinity;
  for(const r of profile.regions) {
    if(key<r.firstKey||key>r.lastKey||velocity<r.low||velocity>r.high||Math.abs(r.velocity-velocity)>32)continue;
    const d=Math.abs(r.key-key)*9+Math.abs(r.velocity-velocity);
    if(d<distance){best=r;distance=d;}
  }
  return best;
}

export function sampleContour(profile:InstrumentProfile|undefined,note:Note,repeatIndex=0,track?:Track,durationMs=0):Contour|undefined {
  if(track&&(track.intelligence?.enabled===false||track.intelligence?.enhancement===false||
    track.enhancement?.enabled||track.contour||track.excitation||track.fingerprint||track.gestureTones))return;
  if(!profile||profile.confidence<.6||['drums','metal','other','synth'].includes(profile.family)||
    note.protected||note.autoHold||note.autoKept||note.contour||note.excitation||note.fingerprint||
    note.pianoBalance||note.actions||note.noteColour||note.notation?.articulation||
    note.articulation&&note.articulation!=='normal')return;
  const r=regionFor(profile,note.key,note.velocity);
  if(!r||r.confidence<.7||r.phase<.2||r.texture>.68)return;
  if(!Number.isFinite(durationMs)||durationMs<(r.body?320:20))return;
  // A large transposition may reflect a bank's encoding. Use direct
  // measurements locally, but restrict extrapolation around those keys.
  if(r.stretch>18&&(Math.abs(note.key-r.key)>1||Math.abs(note.velocity-r.velocity)>16))return;
  return localContour(r,repeatIndex);
}

// Keep the proposal tested in the isolated sampler and the gains sent to a
// live voice on the same path.
export function localContour(r:InstrumentRegion,repeatIndex:number):Contour|undefined {
  const result:Contour={};
  if(r.strike&&repeatIndex>0&&r.repeat>.995&&r.attackMs<=30)
    result.impactTrim=repeatIndex%2===1?-.8:-.35;
  if(r.body&&r.motion<.13&&r.loops&&r.decayDb>-10&&r.pitchSpan>=0&&r.pitchSpan<14){
    // Touch only persistent upper partials. The existing arc returns to
    // unity at 300 ms, well before the release in the verification probe.
    for(let i=1;i<4;i++){
      const power=r.harmonics[i];
      if(power>=.025)result['arcEnd'+(i+1)]=-Math.round((6+1.5*i)*Math.min(1,Math.sqrt(power/.09)))/10;
    }
  }
  return Object.keys(result).length?result:undefined;
}
