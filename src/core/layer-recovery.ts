import { DEFAULT_ARTICULATION, type ArticulationSettings, type Articulation } from './articulation';
import type { Track, Note } from './project';

// Stored in addition to the preset digest and address, never attached to
// a free-standing EQ or copied to another program.
export type Recovery={
  kind:'pop'|'pick'; context:string; center:number;
  // Three measured registers, each with a body and a tail estimate in dB.
  body:number[]; tail:number[];
  // Absent on RC54 profiles. Values are measured dB targets, never
  // executable coefficients. Each positional row covers one register.
  partials?:{
    body:number[][];tail:number[][];start:number[];mix:number[];sustainMix:number[];trim:number[];
    zones:number[][];
    // Optional RC56 decision per local sample group. 0 retains normal
    // recovery. 2, 3 or 4 neutralizes only that modeled sustain boost.
    neutralV1?:number[];
  };
};
export type PlayedStroke={kind:Articulation; settings:ArticulationSettings; mute?:string;
  transition?:string; from?:number; sampleOnly?:boolean; noteOffsets?:unknown};
export function layerContext(t:Track){
  const a=t.articulation??DEFAULT_ARTICULATION,s=t.sound;
  return JSON.stringify([a.enabled,a.blend,a.strength,a.stiffness,a.damping,a.buzz,a.contact,a.friction,
    a.position,a.legato,a.variation,!!a.physical?.enabled,s.tone,s.resonance,s.pitch,s.attack,s.decay,s.softPedal,
    t.modelling?.override]);
}
export function readRecovery(r:Recovery):Recovery{
  const valid=(arr:number[])=>Array.isArray(arr)&&arr.length===3&&
    arr.every(x=>Number.isFinite(x)&&x>=0&&x<=4);
  if(!r||!['pop','pick'].includes(r.kind)||!Number.isInteger(r.center)||r.center<12||r.center>115||
    typeof r.context!=='string'||r.context.length>400||!valid(r.body)||!valid(r.tail))
    throw Error('Invalid layer measurement.');
  const p=r.partials;
  const base={kind:r.kind,center:r.center,context:r.context,body:[...r.body],tail:[...r.tail]};
  if(p===undefined)return base;
  const bands=(a:number[][])=>Array.isArray(a)&&a.length===3&&a.every(row=>
    Array.isArray(row)&&row.length===3&&row.every((v,i)=>Number.isFinite(v)&&v>=0&&v<=[4,6,5][i]));
  if(!p||!Array.isArray(p.start)||p.start.length!==3||!p.start.every(v=>Number.isInteger(v)&&v>=13&&v<=48)||
    !bands(p.body)||!bands(p.tail)||!valid(p.mix)||!valid(p.sustainMix)||!valid(p.trim)||
    [...p.mix,...p.sustainMix,...p.trim].some(x=>x>1.5)||[...r.body,...r.tail].some(x=>x>3)||
    !Array.isArray(p.zones)||p.zones.length!==8||!p.zones.every(row=>Array.isArray(row)&&row.length===3&&
      row.every(Number.isInteger)&&row[0]>=0&&row[0]<8&&row[1]>=64&&row[1]<=96&&row[2]>=96&&row[2]<=120))
    throw Error('Invalid layer measurement.');
  const neutral=p.neutralV1;
  if(neutral!==undefined&&(!Array.isArray(neutral)||neutral.length!==8||
    !neutral.every((h,i)=>h===0||([2,3,4].includes(h)&&p.zones.filter(z=>z[0]===i).length>=2))))
    throw Error('Invalid layer interaction.');
  return {...base,partials:{start:[...p.start],body:p.body.map(a=>[...a]),tail:p.tail.map(a=>[...a]),mix:[...p.mix],
    sustainMix:[...p.sustainMix],trim:[...p.trim],zones:p.zones.map(a=>[...a]),
    ...(neutral&&{neutralV1:[...neutral]})}};
}
export function recoveryAt(r:Recovery,t:Track,note:Note|undefined,s:PlayedStroke|undefined,key:number,velocity:number){
  if(!s||s.kind!==r.kind||s.from!==undefined||s.mute||s.transition||s.sampleOnly||s.noteOffsets||
    !s.settings.enabled||s.settings.physical?.enabled||t.variation||t.contour||note?.contour||note?.noteColour||
    note?.fingerprint||note?.excitation||t.fingerprint||t.excitation||t.gestureTones?.[s.kind]||
    t.sound.repetition.voices!==1||layerContext(t)!==r.context)return;
  // Confidence falls outside the measured span. Avoid drawing a response
  // curve across unmeasured soft layers or a distant sampled register.
  const x=key-r.center;
  if(r.partials){
    const p=r.partials,zone=p.zones[x+4];
    if(!zone||velocity<zone[1]||velocity>zone[2])return;
    // Never cross a SoundFont zone to interpolate an unseen key.
    const side=x<0?0:2,other=side===0?0:7;
    const central=p.zones[4][0]===zone[0],outer=p.zones[other][0]===zone[0];
    if(!central&&!outer)return;
    const f=!central?1:!outer?0:Math.abs(x)/(x<0?4:3);
    const strength=Math.max(0,Math.min(1,(velocity-64)/14,(121-velocity)/7));
    const at=(a:number[])=>strength*(a[1]+(a[side]-a[1])*f);
    const band=(m:number[][])=>[0,1,2].map(i=>at(m.map(row=>row[i])));
    const neutral=p.neutralV1?.[zone[0]];
    return {...(neutral&&{neutral}),start:p.start[central?1:side],body:at(r.body),tail:at(r.tail),h:band(p.body),end:band(p.tail),
      mix:at(p.mix),sustainMix:at(p.sustainMix),trim:at(p.trim)};
  }
  const weight=Math.max(0,Math.min(1,(x+8)/4,(7-x)/4,(velocity-52)/26,(132-velocity)/18));
  if(!weight)return;
  const at=(a:number[])=>weight*(a[1]+(x<0?a[0]-a[1]:a[2]-a[1])*Math.min(1,Math.abs(x)/(x<0?4:3)));
  return {body:at(r.body),tail:at(r.tail)};
}
