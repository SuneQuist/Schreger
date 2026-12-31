import { contourKnobs, trebleBands } from '../core/contour';
import { TrebleVoice } from './treble-voice';
import { BridgeVoice } from './bridge-voice';
import { frameMeter } from './spectrum';
import type { MotionReport } from './attack-motion';
import type { Clip, Colour } from './reference';

// Offline only. Select shared lines, not hard-coded instrument frequencies.
// Use the sustained strike for locating each window, but the waveform lag
// for comparing carrier phases. A few frames matter at these frequencies.
type Peak={at:number;size:number;hz:number;weight:number};
const bound=(x:number,r:number)=>Math.max(-r,Math.min(r,x));
const wrap=(x:number)=>Math.atan2(Math.sin(x),Math.cos(x));

function project(s:Clip,at:number,size:number,hz:number){
  const step=2*Math.PI*hz/s.rate,c=Math.cos(step),d=Math.sin(step);
  const a=Math.cos(2*Math.PI/size),b=Math.sin(2*Math.PI/size);
  let u=1,v=0,m=1,t=0,lr=0,li=0,rr=0,ri=0;
  for(let i=0;i<size;i++){
    const l=s.left[at+i]*(1-m),r=s.right[at+i]*(1-m);
    lr+=u*l;li-=v*l;rr+=u*r;ri-=v*r;
    const nu=c*u-d*v,nm=a*m-b*t;
    v=d*u+c*v;u=nu;t=b*m+a*t;m=nm;
  }
  return {lr,li,rr,ri,p:lr*lr+li*li+rr*rr+ri*ri};
}

type Phasor=ReturnType<typeof project>;
function compare(x:Phasor,y:Phasor,sign:number){
  const re=x.lr*y.lr+x.li*y.li+x.rr*y.rr+x.ri*y.ri;
  const im=x.li*y.lr-x.lr*y.li+x.ri*y.rr-x.rr*y.ri;
  const agreement=Math.hypot(re,im)/Math.sqrt(x.p*y.p);
  return {angle:Math.atan2(sign*im,sign*re),agreement};
}

// Require a resolved lobe on both sides, close enough to compare phase
// without asking a gain control to compensate an unrelated moving line.
function sharedPeaks(a:Clip,b:Clip,at:number,lag:number,size:number,pitch:number){
  const n=2**Math.ceil(Math.log2(2*size)),df=a.rate/n,cell=Math.round(n/size);
  const meter=frameMeter(n),x=meter(a.left,a.right,at,size),y=meter(b.left,b.right,at+lag,size);
  const total=(p:Float64Array)=>p.reduce((s,v)=>s+v,0);
  const sx=total(x),sy=total(y),out:Peak[]=[];
  if(!sx||!sy)return out;
  const lo=Math.max(2*cell+1,Math.ceil(Math.max(1600,6.5*pitch)/df));
  const hi=Math.min(x.length-2*cell,Math.floor(Math.min(14000,.45*a.rate)/df));
  const line=(p:Float64Array,i:number)=>p[i]>p[i-1]&&p[i]>=p[i+1]&&
    p[i]>3*Math.max(p[i-2*cell],p[i+2*cell]);
  for(let i=lo;i<hi;i++){
    if(x[i]<sx*.00006||!line(x,i))continue;
    let j=i;
    for(let k=i-cell;k<=i+cell;k++)if(y[k]>y[j])j=k;
    if(j<lo||j>=hi||y[j]<sy*.00006||!line(y,j))continue;
    const weight=Math.sqrt(x[i]*y[j]/(sx*sy));
    out.push({at,size,hz:.5*(i+j)*df,weight});
  }
  return out.sort((p,q)=>q.weight-p.weight).slice(0,8);
}

function observations(a:Clip,b:Clip,r:MotionReport,pitch:number){
  const lag=r.lagFrames,from=r.a.strike!.frame;
  const frame=(ms:number)=>Math.round(a.rate*ms/1000);
  const end=Math.min(a.left.length,b.left.length-lag,from+frame(205));
  const start=Math.max(from,-lag);
  const power=(s:Clip,d:number)=>{
    let sum=0;
    for(let i=start;i<end;i++)sum+=s.left[i+d]**2+s.right[i+d]**2;
    return sum;
  };
  // Common gain across the three intervals keeps the decay observable.
  const scale=power(b,lag)/power(a,0);
  if(!Number.isFinite(scale)||!scale)return [];
  return [[35,85],[80,145],[140,205]].flatMap(([lo,hi])=>{
    const at=from+frame(lo),size=frame(hi-lo);
    if(at<start||at+size>end)return [];
    return sharedPeaks(a,b,at,lag,size,pitch).flatMap(p=>{
      const read=(offset:number,n:number)=>{
        const x=project(a,at+offset,n,p.hz),y=project(b,at+offset+lag,n,p.hz);
        return {...compare(x,y,r.polarity),gain:.5*Math.log(scale*x.p/y.p)};
      };
      const target=read(0,size);
      // Stereo agreement and within-window phase stability both matter.
      const half=Math.floor(.6*size),first=read(0,half),last=read(size-half,half);
      const drift=Math.abs(wrap(first.angle-last.angle));
      const coherence=Math.min(first.agreement,last.agreement,target.agreement);
      if(!(coherence>.65&&drift<1.6&&Number.isFinite(target.gain)))return [];
      return [{...p,at:at+lag,phase:bound(target.angle,1.3),gain:bound(target.gain,.6),
        confidence:coherence*(1-drift/1.6)}];
    });
  });
}

// Estimate a local derivative by running the same moving filters on the
// measured candidate. Ratios relative to the unchanged proxy remove its
// nominal coloration. Layer interference is checked by the real renderer.
export function upperPlans(ref:Clip,take:Clip,r:MotionReport,key:number,values:Colour,open:Set<string>):Colour[]{
  const a=r.a.strike,b=r.b.strike,rate=take.rate;
  if(!a||!b||a.fallback||b.fallback||Math.min(a.confidence,b.confidence)<.35||
    rate!==ref.rate||rate<10000||!Number.isInteger(r.lagFrames)||!Number.isFinite(key))return [];
  const root=440*2**((key-69)/12);
  const peaks=observations(ref,take,r,root);
  if(!peaks.length||peaks.every(p=>Math.max(Math.abs(p.phase),Math.abs(p.gain))<.003))return [];
  const first=Math.max(0,Math.round((r.b.quietMs??r.b.mainMs??0)*rate/1000));
  const end=Math.max(...peaks.map(p=>p.at+p.size));
  const loudest=Math.max(...peaks.map(p=>p.weight));
  function proxy(settings:Colour){
    function channel(x:Float32Array){
      const treble=TrebleVoice.create(rate,settings,0),bridge=BridgeVoice.create(rate,root,settings);
      const y=x.slice(0,end);
      for(let i=first;i<end;i++){
        const s=treble?treble.process(x[i],i-first):x[i];
        y[i]=bridge?bridge.process(s,i-first):s;
      }
      return y;
    }
    const left=channel(take.left),right=take.right===take.left?left:channel(take.right);
    return peaks.map(p=>project({left,right,rate},p.at,p.size,p.hz));
  }
  const base=proxy(values);
  const steps:Colour={};
  for(const {id,hz}of trebleBands)if(hz<rate*.46)
    for(const period of ['Early','Body','Late'])steps[id+period]=1;
  if(open.has('gapRatio')&&values.gapDepth)
    Object.assign(steps,{gapDepth:1.5,gapWidth:.08,gapRatio:.06});
  if(open.has('bridgeRatio')&&values.bridgeMotion)
    Object.assign(steps,{bridgeMotion:10,bridgeRatio:.75});
  const axes=contourKnobs.flatMap(f=>{
    const id=f.key,step=steps[id];
    if(!step||!open.has(id))return [];
    const current=values[id]??f.initial;
    const delta=current+step<=f.max?step:-step;
    const probe=proxy({...values,[id]:current+delta});
    const response=base.map((x,i)=>{
      const y=probe[i],v=compare(y,x,1);
      if(!(x.p&&y.p&&v.agreement>.8))return {gain:0,phase:0};
      return {gain:bound(.5*Math.log(y.p/x.p),.5)/delta,phase:bound(v.angle,.6)/delta};
    });
    return [{id,current,step,f,response}];
  });
  const result:Colour[]=[];
  // Damped, box-constrained least squares. Phase and log gain are both
  // signed. Undoing a phase discrepancy by muting the band cannot fit it.
  function solve(phase:number,gain:number,subset:'all'|'treble'|'bridge'){
    const vector=(samples:{phase:number;gain:number}[])=>samples.flatMap((s,i)=>{
      const p=peaks[i],weight=(p.weight/loudest)**.25;
      return [s.phase*phase*p.confidence*weight,s.gain*gain*weight];
    });
    const residual=vector(peaks);
    const columns=axes.filter(x=>subset==='all'||(subset==='bridge')===/^(gap|bridge)/.test(x.id))
      .map(x=>({...x,v:vector(x.response),amount:0}));
    for(let round=0;round<12;round++)for(const col of columns){
      const {amount,v,step,f,current}=col;
      const penalty=.0015/(step*step);
      let dot=-penalty*amount,norm=penalty;
      for(let i=0;i<v.length;i++){dot+=v[i]*residual[i];norm+=v[i]*v[i];}
      const next=Math.max(f.min-current,Math.min(f.max-current,bound(amount+dot/norm,step*3)));
      for(let i=0;i<v.length;i++)residual[i]-=(next-amount)*v[i];
      col.amount=next;
    }
    for(const scale of [.5,1]){
      const move:Colour={};
      for(const {id,amount,f} of columns){
        const units=Math.round(scale*amount/f.step);
        if(units)move[id]=units*f.step;
      }
      if(Object.keys(move).length&&!result.some(x=>JSON.stringify(x)===JSON.stringify(move)))result.push(move);
    }
  }
  solve(.65,1,'all');
  solve(1,.5,'bridge');
  solve(.45,1,'treble');
  solve(1,.4,'all');
  solve(0,1,'all');
  return result;
}
