import { cautiousOffset, intact } from './string-harmonics';
import { pickOffset, supportScores, verifySupport } from './string-support';
import { masterDelayFrames } from './stage-trace';

type Clip={rate:number;left:Float32Array;right:Float32Array};
type Part={start:number;duration:number;key:number};
type ProbeJob={type:'probes';sample:Clip;model:Clip;keys:number[]};
type PhraseJob={type:'phrase';sample:Clip;plain:Clip;candidate:Clip;parts:Part[]};
export type CheckJob=ProbeJob|PhraseJob;

// Four consecutive strokes per note. The sample and model share the same
// clock, seed and bank. A missing measurement only rules out this note.
function probe({sample,model,keys}:ProbeJob) {
  const rate=sample.rate;
  return keys.map((key,i)=>{
    const probes=[];
    for(let j=0;j<4;j++){
      const start=(Math.ceil((.25+1.25*(4*i+j))*rate-1e-7)+masterDelayFrames(rate))/rate;
      const rows=supportScores(sample,model,start,.9);
      if(!rows)return;
      probes.push({sample,model,start,rows});
    }
    const rows=probes.map(p=>p.rows);
    return {rows,standard:pickOffset(rows),frames48:cautiousOffset(probes,key)};
  });
}

// Partition the whole recording, including the leading silence, intervening
// protected notes and final release. verifySupport requires byte-for-byte
// equality outside each individual body. No gaps between partitions.
function verify({sample,plain,candidate,parts}:PhraseJob){
  const rate=plain.rate;
  if([sample,plain,candidate].some(x=>x.rate!==rate||x.left.length!==plain.left.length||
    x.right.length!==plain.left.length))return [];
  return parts.map(({start,duration,key},i)=>{
    const a=i?Math.round(rate*start):0;
    const b=i+1<parts.length?Math.round(rate*parts[i+1].start):plain.left.length;
    const segment=(x:Clip)=>({rate,left:x.left.subarray(a,b),right:x.right.subarray(a,b)});
    const ref=segment(sample),base=segment(plain),next=segment(candidate);
    const at=(Math.round(start*rate)-a)/rate;
    const measurement=verifySupport(ref,base,next,at,duration);
    return measurement&&intact(ref,base,next,at,duration,key)?measurement:undefined;
  });
}
export function runChecks(job:CheckJob){
  if(job.type==='probes')return {type:job.type,results:probe(job)};
  return {type:job.type,results:verify(job)};
}
export type CheckResult=ReturnType<typeof runChecks>;
