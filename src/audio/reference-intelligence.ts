import { familyOf } from '../core/modelling';
import type { Family } from '../core/families';
import type { Project } from '../core/project';
import type { ReferenceGuidance } from '../core/reference-guidance';
import { analyse, type Clip } from './reference';
import { attackVelocity, buildPlan } from './plan';

type Gesture={key:number; at:number; end:number};
export type RecordedExample={reference:Clip;before:Clip;gestures:Gesture[];validation?:boolean};
export type Learned={message:string;guidance?:ReferenceGuidance};
export type RecordingKind='phrase'|'takes'|'mixed'|'unknown';
const median=(x:number[])=>{
  const y=x.slice().sort((a,b)=>a-b);
  return .5*(y[Math.floor((y.length-1)/2)]+y[Math.floor(y.length/2)]);
};
const limit=(v:number)=>Math.max(-1,Math.min(1,v));
const spread=(x:number[])=>{const center=median(x);return median(x.map(a=>Math.abs(a-center)));};
const unknown='Choose a direct solo recording. Mixed or unidentified sources cannot teach a playing style.';
const align='Check that every pitch and start matches the written line. Use a clean solo take without accompaniment.';
const sparse='Use at least three pitched notes lasting 200 ms each, one at a time.';
const short='Include the entire phrase and trim the first attack to the start of the clip.';

export function recordedExample(session:Project,reference:Clip,before:Clip):RecordedExample {
  const events=buildPlan(session).events;
  const gestures=events.filter(e=>e.on&&!e.companion&&attackVelocity(e)).slice(0,65).map(e=>{
    const off=events.find(o=>!o.on&&!o.control&&o.key===e.key&&o.lane===e.lane&&o.time>e.time);
    return {key:e.key,at:e.time,end:off?.time??e.time};
  });
  return {reference,before,gestures};
}

function slice(c:Clip,a:number,b:number) {
  const sub=(v:Float32Array)=>v.subarray(Math.max(0,Math.round(a*c.rate)),Math.round(b*c.rate));
  return {...c,left:sub(c.left),right:sub(c.right)};
}
function db(c:Clip,a:number,b:number){
  const first=Math.round(a*c.rate),end=Math.round(b*c.rate);
  if(first<0||end>c.left.length||end<=first)return NaN;
  let p=0;
  for(let i=first;i<end;i++)p+=c.left[i]**2+c.right[i]**2;
  return 10*Math.log10(Math.max(1e-12,p/(2*(end-first))));
}
function evidence(c:Clip,key:number,hold:number,gap?:number) {
  if(c.left.length!==c.right.length||c.left.length<c.rate*.19)return;
  // Determine attack relative to this note's early level, independently
  // on A and B. Never move key lifts to maximize agreement.
  const peak=Math.max(...Array.from({length:24},(_,i)=>db(c,i*.005,(i+1)*.005)));
  if(!Number.isFinite(peak)||peak< -60)return;
  let onset=0;
  while(onset<.065&&db(c,onset,onset+.005)<peak-20)onset+=.005;
  if(onset>=.065)return;
  const row=analyse(slice(c,onset+.025,Math.min(hold-.01,onset+.29)));
  const cents=Math.abs(1200*Math.log2(row.hz/(440*2**((key-69)/12))));
  if(row.confidence<.60||cents>55||row.frames[0].offGrid>.22||row.width>55)return;
  const body=db(c,onset+.055,onset+.13);
  const attack=db(c,onset,onset+.035)-body;
  // Only measure the approach to a nearby *written* next start. No
  // extrapolation into absent audio and no release estimate is involved.
  const tail=gap!==undefined&&gap<=.85&&gap>=.25&&Math.abs(hold-gap)<.12
    ?Math.max(-32,db(c,gap-.075,gap-.02)-body):undefined;
  return {attack,body,tail,confidence:row.confidence};
}

// Absolute loudness, reverb, EQ and release markers never transfer. Separate
// files have unrelated gains and no shared clock, so they teach attack only.
export function learnGuidance(kind:RecordingKind,family:Family,examples:RecordedExample[]):Learned {
  if(kind==='mixed'||kind==='unknown'||family==='drums')return {message:unknown};
  const train=examples.filter(e=>!e.validation);
  if(kind==='phrase'&&train.length!==1||kind==='takes'&&train.some(e=>e.gestures.length!==1))
    return {message:'Choose one written phrase or separate single-note training takes.'};
  const count=train.reduce((s,e)=>s+e.gestures.length,0);
  if(count<3)return {message:sparse};
  if(count>(kind==='phrase'?64:10))return {message:'Use a shorter passage.'};
  const touch:number[]=[],link:number[]=[],confidence:number[]=[],target:number[]=[],source:number[]=[];
  for(const {gestures,reference,before} of train){
    let clipped=0;
    for(let i=0;i<reference.left.length;i++)
      if(Math.max(Math.abs(reference.left[i]),Math.abs(reference.right[i]))>=.999)clipped++;
    if(clipped>reference.rate*.001)return {message:'The reference is clipping. Use a clean recording.'};
    for(const [i,n] of gestures.entries()){
      const next=gestures[i+1];
      const gap=next?next.at-n.at:undefined;
      const hold=n.end-n.at;
      if(!Number.isFinite(hold)||hold<.199||(gap!==undefined&&gap<hold-.012))return {message:sparse};
      const start=n.at-gestures[0].at;
      const end=start+(gap??hold);
      if(!Number.isFinite(end)||start<0||[reference,before].some(c=>c.left.length/c.rate<start+Math.min(.25,hold)-.005))return {message:short};
      const read=(clip:Clip)=>evidence(slice(clip,start,end),n.key,hold,gap);
      let a,b;
      try{a=read(reference); b=read(before);}catch{return {message:align};}
      if(!a||!b)return {message:align};
      confidence.push(Math.min(a.confidence,b.confidence));
      touch.push(a.attack-b.attack);
      source.push(b.body);target.push(a.body);
      if(a.tail!==undefined&&b.tail!==undefined&&Number.isFinite(a.tail-b.tail))link.push(a.tail-b.tail);
    }
  }
  const reliability=Math.min(kind==='takes'?.75:.85,median(confidence))-
    Math.min(.25,spread(touch)/24)-(count<5?.04:0);
  if(!Number.isFinite(reliability)||reliability<.55)return {message:'The attacks vary too much to share one setting. Try a more consistent take.'};
  const scale=(x:number,range:number)=>Math.abs(x)<.4?0:limit(x/range);
  const attack=scale(median(touch),8);
  const dynamics=kind==='phrase'?scale(spread(target)-spread(source),5):0;
  const connection=link.length>=2&&spread(link)<6?scale(median(link),10):0;
  if(!attack&&!dynamics&&!connection)return {message:'These notes already agree closely on touch. No adjustment proposed.'};
  const guidance:ReferenceGuidance={version:1,family,source:kind,examples:count,
    confidence:reliability,attack,dynamics,connection};
  return {guidance,message:describeGuidance(guidance)};
}

export function describeGuidance(g:ReferenceGuidance){
  const terms=[g.attack?(g.attack>0?'firmer attacks':'softer attacks'):'',
    g.dynamics?(g.dynamics>0?'more dynamic contrast':'more even levels'):'',
    g.connection?(g.connection>0?'smoother connections':'more separation'):''].filter(Boolean);
  return g.examples+' notes · '+(g.confidence>=.72?'moderate':'limited')+' confidence · '+terms.join(', ');
}

export function applyGuidance(score:Project,trackId:string,reference?:ReferenceGuidance):Project {
  return {...score,tracks:score.tracks.map(t=>{
    if(t.id!==trackId||reference&&reference.family!==familyOf(t))return t;
    if(!reference&&!t.intelligence?.reference)return t;
    const state=t.intelligence??{version:1 as const,mode:'natural' as const};
    const intelligence=reference?{...state,enabled:true,performance:true,reference}:{...state,reference:undefined};
    return {...t,intelligence};
  })};
}
