// Feed these proposals back through the normal renderer, scores, locks and
// naturalness checks. The envelope approximation only picks useful trials.
type Values = Record<string,number>;
export type JointField = { id:string; min:number; max:number; step:number };
export type RingErrors = {
  // Signed simulation minus reference, in dB after whole-note level matching.
  attack?:number|null; early?:number|null; sustain?:number|null;
  // Actual contiguous lengths in ms, for notes with compressed analysis windows.
  durations?:readonly [number,number,number];
};
export type JointProposal = {label:string; values:Values[]};
export const JOINT_LIMIT=14;

const keys=['strike','fast','ring','air','transition','slow','sampleAttack','sampleSustain','modelAttack','modelSustain'] as const;
type Key=typeof keys[number];
const id=(key:Key)=>'contour.'+key;
const clamp=(x:number,lo:number,hi:number)=>Math.max(lo,Math.min(hi,x));

// The two control envelopes from ContourVoice, averaged over a phase.
// A shorter release also reduces the peak because the fade-in and decay
// run concurrently. Midpoint integration handles the squared rise time.
function basis(start:number,end:number,fast:number,onset:number,slow:number){
  const step=(end-start)/8;
  const attack=Math.exp(-start/fast)*-Math.expm1(-(end-start)/fast)*fast/(end-start);
  let ring=0;
  for(let i=0;i<8;i++){
    const t=start+step*(i+.5);
    ring+=-Math.expm1(-((t/onset)**2))*Math.exp(-t/slow);
  }
  return [attack,ring/8];
}

function proposalsForRow(row:Values,lookup:Map<string,JointField>,error:RingErrors|undefined,
  scale:number,context?:Values):Values[] {
  if(!error)return [];
  const observed=[error.attack,error.early,error.sustain];
  const desired=observed.map(x=>typeof x==='number'&&Number.isFinite(x)?-clamp(x,-8,8)*scale:0);
  const amplitude=Math.max(...desired.map(Math.abs));
  if(amplitude<.06)return [];
  const read=(k:Key,fallback=0)=>{
    const x=row[id(k)]??context?.[id(k)];
    return Number.isFinite(x)?x:fallback;
  };
  const enabled=(k:Key)=>lookup.has(id(k)) && Object.hasOwn(row,id(k)) && Number.isFinite(row[id(k)]);
  const snap=(k:Key,v:number)=>{
    const field=lookup.get(id(k));
    if(!field||!enabled(k)||!Number.isFinite(v))return read(k);
    const {min,max,step}=field;
    return clamp(Number((min+Math.round((v-min)/step)*step).toFixed(6)),min,max);
  };
  const change=(patch:Partial<Record<Key,number>>)=>{
    const next:Values={};
    for(const k of keys) {
      const v=patch[k];
      if(v!==undefined&&enabled(k)&&v!==read(k))next[id(k)]=v;
    }
    return next;
  };
  const [a,e,s]=[40,40,100].map((fallback,i)=>{
    const ms=error.durations?.[i];
    return ms&&Number.isFinite(ms)?clamp(ms,1,1000):fallback;
  });
  const ends=[a,a+e,a+e+s];
  const fast=read('fast',22), onset=read('transition',29), slow=read('slow',480);
  const strike=read('strike'), tail=read('air')+read('ring');
  const shaped=ends.map((end,i)=>{
    const start=i?ends[i-1]:0;
    const [x,y]=basis(start,end,fast,onset,slow);
    return {start,end,goal:x*strike+y*tail+desired[i],
      weight:Number.isFinite(observed[i])?(i===1?1.5:1):.15};
  });
  // Infer a time constant from the requested early-to-sustained contrast.
  // Keep alternative timings because other signal paths and insert effects
  // can change the relationship between the control and audible treble.
  const early=Math.abs(desired[1]);
  const remaining=desired[1]*desired[2]>0?Math.abs(desired[2]):0;
  const decay=early>remaining+.1
    ? clamp((e+s)/2/Math.log(early/Math.max(.05,remaining)),e*.75,e*6)
    : Math.max(e+s,slow);
  const timing=(k:'fast'|'transition'|'slow',v:number,current:number)=>
    enabled(k)?snap(k,current*(v/current)**Math.min(1,scale)):current;

  function fit(f:number,t:number,d:number,airFraction:number,amount=1) {
    const F=timing('fast',f,fast),T=timing('transition',t,onset),D=timing('slow',d,slow);
    // Two-variable ridge regression on gain deltas, conditional on timing.
    // A locked gain remains in the predicted baseline but gets no column.
    let xx=.012,xy=0,yy=.006,xz=0,yz=0;
    for(const {start,end,goal,weight} of shaped) {
      const [u,v]=basis(start,end,F,T,D);
      const x=enabled('strike')?u:0,y=enabled('air')||enabled('ring')?v:0;
      const z=goal-strike*u-tail*v;
      xx+=weight*x*x;xy+=weight*x*y;yy+=weight*y*y;
      xz+=weight*x*z;yz+=weight*y*z;
    }
    const det=xx*yy-xy*xy;
    const deltaStrike=(yy*xz-xy*yz)/det,deltaRing=(xx*yz-xy*xz)/det;
    const initial=snap('strike',strike+amount*deltaStrike);
    const fraction=!enabled('air')?0:!enabled('ring')?1:airFraction;
    const air=snap('air',read('air')+amount*fraction*deltaRing);
    const ring=snap('ring',read('ring')+amount*(1-fraction)*deltaRing);
    return change({strike:initial,air,ring,fast:initial?F:undefined,
      transition:air||ring?T:undefined,slow:air||ring?D:undefined});
  }

  const current=fit(fast,onset,slow,1);
  const focus=fit(.65*a,a,decay,.8);
  const phase=fit(.65*a,a,decay,1);
  const gentle=fit(.65*a,a,decay,.8,.55);
  const delayed=fit(a,1.5*a,.75*decay,1);
  const broad=fit(.65*a,a,decay,.2);
  const long=fit(.3*a,.5*a,1.9*decay,.7);
  const shorter=fit(.4*a,.65*a,.65*decay,1);
  // A hybrid can bloom or cancel depending on relative phase. Probe both
  // directions. A locked partner never turns an exchange into a gain boost.
  function swap(sign:number,which:'attack'|'sustain'|'cross') {
    const delta=sign*clamp(amplitude*.3,.2,1.8);
    const patch:Partial<Record<Key,number>>={};
    function pair(sample:Key,model:Key,step:number){
      if(!enabled(sample)||!enabled(model))return;
      const left=snap(sample,read(sample)+step),right=snap(model,read(model)-step);
      if((left-read(sample))*(right-read(model))<0){patch[sample]=left;patch[model]=right;}
    }
    if(which!=='sustain')pair('sampleAttack','modelAttack',delta);
    if(which!=='attack')pair('sampleSustain','modelSustain',which==='cross'?-delta:delta);
    return change(patch);
  }
  return [current,focus,phase,gentle,delayed,broad,long,shorter,
    swap(1,'attack'),swap(-1,'attack'),swap(1,'sustain'),swap(-1,'sustain'),
    {...gentle,...swap(1,'cross')},{...gentle,...swap(-1,'cross')}];
}

const labels=['Attack and ring levels','Early ring','Upper ring','Gentle ring','Delayed ring',
  'Broad ring','Longer ring','Shorter ring','Sample attack','Model attack','Sample sustain',
  'Model sustain','Sample to model','Model to sample'];

// Each row is one shared or local target. A missing row-specific reading
// never borrows a neighbouring note's residual. Context is read-only and
// can supply locked values that are absent from the editable targets.
export function jointProposals(values:readonly Values[],fields:readonly JointField[],
  errors:RingErrors|readonly RingErrors[],scale=1,context?:readonly Values[]):JointProposal[] {
  if(!(scale>0)||!Number.isFinite(scale))return [];
  const lookup=new Map(fields.filter(f=>f.step>0&&Number.isFinite(f.step)&&Number.isFinite(f.min)&&
    Number.isFinite(f.max)&&f.max>f.min).map(f=>[f.id,f]));
  if(!keys.some(k=>lookup.has(id(k))))return [];
  const rows=values.map((row,i)=>proposalsForRow(row,lookup,Array.isArray(errors)?errors[i]:errors,
    Math.min(1.5,scale),context?.[i]));
  const result:JointProposal[]=[];
  const seen=new Set<string>();
  for(let j=0;j<JOINT_LIMIT;j++) {
    const changes=rows.flatMap((row,i)=>row[j]&&Object.keys(row[j]).length?[[i,row[j]] as const]:[]);
    if(!changes.length)continue;
    const signature=JSON.stringify(changes);
    if(seen.has(signature))continue;
    seen.add(signature);
    const next=values.slice();
    for(const [i,patch] of changes)next[i]={...values[i],...patch};
    result.push({label:labels[j],values:next});
  }
  return result;
}
