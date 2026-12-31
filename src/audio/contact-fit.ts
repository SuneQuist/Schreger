import { SampleRise } from './sample-rise';
import { riseGap, riseKeys } from './rise-fit';
import { adjustField, type MatchField } from './match-fields';
import type { MotionReport } from './attack-motion';
import type { Clip, Colour } from './reference';

type Pair={target:Clip;played:Clip;raised:Clip;delay:number;motion?:MotionReport;before?:MotionReport};
const mean=(x:number[])=>x.reduce((a,b)=>a+b,0)/x.length;

// The oscillator can start later than the nominal mix delay. Estimate its
// local clock using the two native auditions of the SAME instrument. Never
// change either audio alignment or the fixed measurement frames.
function clock(p:Pair,s:Colour,frames:number){
  const {played:x,raised:y}=p;
  const shape=new SampleRise(x.rate,s);
  const step=Math.max(1,Math.floor(x.rate/24000));
  let offset=0,lowest=Infinity;
  const first=p.before?.b.firstFrame??0;
  const delay=first>=p.delay?p.delay:0;
  const lo=Math.max(0,delay-Math.round(.002*x.rate)),hi=Math.min(first,delay+Math.round(.003*x.rate));
  for(let d=lo;d<=hi;d++){
    let loss=0;
    for(let i=first;i<frames;i+=step){
      const gain=shape.gain(i-d);
      const l=y.left[i]-gain*x.left[i],r=y.right[i]-gain*x.right[i];
      loss+=l*l+r*r;
    }
    if(loss<lowest){lowest=loss;offset=d;}
  }
  return offset;
}

function preview(p:Pair,s:Colour){
  const {target:a,played:b,raised:c,motion:m}=p;
  const span=riseGap(m);
  if(m?.fixed?.full==null||!span||p.before?.fixed?.full==null||a.rate!==b.rate||b.rate!==c.rate||m.b.gates.length!==3)return;
  const {aFrame,bFrame,count}=m.fixed.frames;
  const unit=b.rate/1000;
  const frames=Math.min(Math.round(unit*48),b.left.length,c.left.length);
  const anchors=[...m.a.gates.map(g=>Math.round(g.onsetMs*unit)),aFrame];
  if(!count||anchors.some(i=>i<0||i+count>a.left.length)||bFrame+count>frames)return;
  const delay=clock(p,s,frames);
  const [first,mid,last]=m.b.gates.map(g=>g.onsetMs);
  if(first<=delay/unit||last+count/unit>frames/unit||mid<=first||last<=mid)return;
  const power=anchors.map(i=>{
    let e=0;
    for(let k=i;k<i+count;k++)e+=a.left[k]**2+a.right[k]**2;
    return e;
  });
  if(power.some(x=>x<1e-12))return;
  const l=new Float64Array(frames),r=new Float64Array(frames),amp=new Float64Array(frames);
  let tail=0;
  for(let i=frames;i<b.left.length;i++)tail=Math.max(tail,Math.abs(b.left[i]),Math.abs(b.right[i]));
  function corr(id:number,at:number){
    if(at+count>frames)return -1;
    let dot=0,energy=0;
    for(let j=anchors[id],i=at;i<at+count;j++,i++){
      dot+=a.left[j]*l[i]+a.right[j]*r[i];
      energy+=l[i]**2+r[i]**2;
    }
    return dot/Math.sqrt(Math.max(1e-24,power[id]*energy));
  }
  const measure=(controls:Colour)=>{
    const x=new SampleRise(b.rate,controls),y=new SampleRise(b.rate,controls);
    let peak=tail;
    for(let i=delay;i<frames;i++){
      l[i]=x.process(b.left[i],i-delay);
      r[i]=y.process(b.right[i],i-delay);
      amp[i]=Math.max(Math.abs(l[i]),Math.abs(r[i]));
      peak=Math.max(peak,amp[i]);
    }
    if(!peak)return -Infinity;
    const crossing=(level:number)=>{
      let k=delay;
      while(k<frames&&amp[k]<peak*level)k++;
      return k;
    };
    const j=[crossing(.01),crossing(.05),crossing(.10)];
    if(j[2]+count>frames||j[0]>=j[1]||j[1]>=j[2])return -Infinity;
    const duration=(j[2]-j[0])/unit;
    const miss=Math.abs(duration-span.duration);
    const middle=Math.abs((j[1]-j[0]-(anchors[1]-anchors[0]))/unit);
    if(miss>Math.max(1.3,.24*span.duration))return -Infinity;
    // Cutting treble later can reduce the peak while leaving the muted
    // vibration nearly untouched. Allow 15% peak headroom before it
    // becomes a false 5% onset. Keep a little margin on the 1% guard too.
    if(crossing(.0425)<j[1]-unit*.6||crossing(.0525)>j[1]+unit*.8)return -Infinity;
    const quiet=m.onsets[0]?.correlation;
    if(quiet!=null&&corr(0,j[0])<quiet-.16)return -Infinity;
    const center=[.01,.05,.10].map((level,i)=>{
      const value=corr(i,j[i]);
      const near=.5*(corr(i,crossing(level*.96))+corr(i,crossing(level*1.04)));
      return .8*value+.2*near;
    });
    const fixed=corr(3,bFrame);
    const over=Math.max(0,j[2]/unit-last);
    return .58*fixed+.10*center[0]+.31*center[1]+.20*center[2]
      -.16*miss/span.duration-.08*middle/span.duration-.02*over;
  };
  return {measure,first:first-delay/unit,mid:(mid-first)/(last-first),duration:span.duration,
    end:Math.max(last,(bFrame+count)/unit)-delay/unit,
    loss:p.before.fixed.full-m.fixed.full};
}

// Revisit a lost fixed attack only after the simple rise has actually
// been rendered. All proposals use shared controls, never reference audio.
export function contactRecovery(pairs:Pair[],fields:MatchField[],signal:AbortSignal,settings:Colour={}):Colour{
  signal.throwIfAborted();
  const open=new Map(fields.map(f=>[f.id.slice(8),f]));
  if(!pairs.length||!open.has('sampleGrip')||!open.has('sampleRise'))return {};
  const start={...settings};
  for(const key of riseKeys){
    const f=open.get(key);
    if(f)start[key]=f.value;
  }
  if(!start.sampleRise||start.sampleGrip)return {};
  const jobs=pairs.flatMap(p=>preview(p,start)??[]);
  if(jobs.length!==pairs.length||mean(jobs.map(j=>j.loss))<.055)return {};
  const t=mean(jobs.map(j=>j.first)),end=mean(jobs.map(j=>j.end));
  const duration=mean(jobs.map(j=>j.duration)),mid=mean(jobs.map(j=>j.mid));
  let best=-Infinity,delta:Colour={};
  const seen=new Set<string>();
  const controls=riseKeys.slice(0,6);
  for(const offset of [-.08,-.035,-.015,.02,.08]){
    signal.throwIfAborted();
    const press=t+duration*offset;
    for(const extension of [-.045,-.015,0,.03,.065]){
      const rise=end+extension*duration-press;
      if(rise<=0)continue;
      for(const shoulder of [8,10.5,12,14.5,15,16,19,24])
        for(const grip of [48,52,56,60,68,76,82,90])for(const fraction of [.65,.78,.9]){
          const target=[rise,press,shoulder,Math.max(.5,duration*.085),grip,100*fraction*mid];
          const next={...start},move:Colour={};
          for(const [i,key] of controls.entries()){
            const f=open.get(key);
            if(!f)continue;
            next[key]=adjustField(f,f.value,(target[i]-f.value)/(f.max-f.min));
            if(next[key]!==f.value)move[key]=next[key]-f.value;
          }
          const id=JSON.stringify(move);
          if(seen.has(id))continue;
          seen.add(id);
          const score=mean(jobs.map(j=>j.measure(next)));
          if(score>best){best=score;delta=move;}
        }
    }
  }
  return delta;
}

// Reject an attractive fixed-window or sustain fit if it loses the
// measured onset of any training take. Check-only takes are absent here.
export function preservesContact(a?:MotionReport,b?:MotionReport){
  if(a?.fixed?.full==null)return true;
  if(b?.fixed?.full==null||b.fixed.full<a.fixed.full-.025)return false;
  const before=riseGap(a),after=riseGap(b);
  if(before&&(!after||Math.abs(after.duration-after.current)>
     Math.abs(before.duration-before.current)+Math.max(.25,before.duration*.09)))return false;
  return a.onsets.every((gate,i)=>{
    const ref=gate.correlation,now=b.onsets[i]?.correlation;
    return ref==null||now!=null&&now>=ref-[.18,.035,.06][i];
  });
}

// The final dry and damped renders can have different treble shelves.
// Estimate the sampled voice clock from the opening only. A silent or
// ambiguous fit carries no reliable timing information for the new stages.
export function contactClock(p:Pair,s:Colour){
  const {played:x,raised:y}=p;
  const first=p.before?.b.firstFrame,unit=x.rate/1000;
  if(first==null||!s.sampleRise||!Number.isFinite(p.delay)||x.rate!==y.rate||p.target.rate!==x.rate)return;
  const nominal=first>=p.delay?Math.round(p.delay):0;
  const lo=Math.max(0,nominal-Math.round(2*unit)),hi=Math.min(first,nominal+Math.round(3*unit));
  const stop=Math.min(x.left.length,y.left.length,
    Math.ceil(nominal+((s.samplePress??0)+s.sampleRise+(s.sampleOpen??2)+2)*unit));
  let energy=0;
  for(let i=first;i<stop;i++)energy+=y.left[i]**2+y.right[i]**2;
  if(!(energy>1e-10))return;
  let delay:number|undefined,best=.25*energy;
  for(let d=lo;d<=hi;d++){
    const left=new SampleRise(x.rate,s),right=new SampleRise(x.rate,s);
    let loss=0;
    for(let i=first;i<stop;i++){
      const l=y.left[i]-left.process(x.left[i],i-d);
      const r=y.right[i]-right.process(x.right[i],i-d);
      loss+=l*l+r*r;
      if(loss>=best)break;
    }
    if(loss<best){best=loss;delay=d;}
  }
  return delay;
}

// Once the opening has been measured, isolate the few milliseconds
// immediately after it. They can dominate a 10 ms window starting at the
// 1% crossing. Do not shift that crossing, or any of the later markers,
// to improve the score. The full note keeps the winner's measured lag.
function settlingPreview(p:Pair,s:Colour){
  const {motion:m,target:x,raised:y}=p;
  if(!riseGap(m)||m?.fixed?.full==null||m.onsets.length!==3||m.onsets.some(t=>t.correlation==null))return;
  const delay=contactClock(p,s);
  if(delay==null)return;
  const {count,aFrame,bFrame}=m.fixed.frames;
  const unit=y.rate/1000,lag=m.lagFrames;
  const start=Math.floor(delay+((s.samplePress??0)+s.sampleRise)*unit);
  const a=m.a.gates.map(g=>Math.round(g.onsetMs*unit));
  const b=m.b.gates.map(g=>Math.round(g.onsetMs*unit));
  if(!Number.isInteger(lag)||!count||b[0]<2||b[0]>=b[1]||b[1]>=b[2]||b[2]>start||b[0]+count<=start)return;
  const left=[...a,aFrame,a[0],a[0]],right=[...b,bFrame,b[0]-2,b[0]+2];
  if(left.some(i=>i<0||i+count>x.left.length)||right.some(i=>i<0||i+count>y.left.length))return;
  const end=Math.min(start+Math.ceil(10*unit)+1,y.left.length);
  const gain=new Float64Array(end-start);
  let peak=0,outside=0,power=0,dot=0;
  let xx=0;
  for(let i=0;i<x.left.length;i++)xx+=x.left[i]**2+x.right[i]**2;
  for(let i=0;i<y.left.length;i++){
    const v=Math.max(Math.abs(y.left[i]),Math.abs(y.right[i]));
    peak=Math.max(peak,v);
    if(i<start||i>=end)outside=Math.max(outside,v);
    power+=y.left[i]**2+y.right[i]**2;
    dot+=y.left[i]*(x.left[i-lag]??0)+y.right[i]*(x.right[i-lag]??0);
  }
  if(!(xx>1e-10&&power>1e-10&&dot>0))return;
  const original=dot/Math.sqrt(power*xx);
  const windows=left.map((j,k)=>{
    let u=0,v=0,w=0;
    for(let i=right[k];i<right[k]+count;i++,j++){
      u+=x.left[j]**2+x.right[j]**2;
      v+=y.left[i]**2+y.right[i]**2;
      w+=x.left[j]*y.left[i]+x.right[j]*y.right[i];
    }
    const original=w/Math.sqrt(u*v);
    return ()=>{
      let yy=v,xy=w;
      for(let i=Math.max(start,right[k]);i<Math.min(end,right[k]+count);i++){
        const j=i-right[k]+left[k],g=gain[i-start];
        yy+=(y.left[i]**2+y.right[i]**2)*(g*g-1);
        xy+=(x.left[j]*y.left[i]+x.right[j]*y.right[i])*(g-1);
      }
      return xy/Math.sqrt(u*yy)-original;
    };
  });
  return (shape:SampleRise)=>{
    let high=outside,yy=power,xy=dot;
    for(let i=start;i<end;i++){
      const g=gain[i-start]=shape.settling(i-delay);
      high=Math.max(high,g*Math.max(Math.abs(y.left[i]),Math.abs(y.right[i])));
      yy+=(y.left[i]**2+y.right[i]**2)*(g*g-1);
      xy+=(y.left[i]*(x.left[i-lag]??0)+y.right[i]*(x.right[i-lag]??0))*(g-1);
    }
    // A lower peak could make an earlier vibration cross a threshold.
    // Even a small peak change needs a fresh raw trigger check.
    if(high<peak*.99)return -Infinity;
    if(high<peak)for(const level of [.01,.05,.1]){
      let i=0;
      while(i<start&&Math.max(Math.abs(y.left[i]),Math.abs(y.right[i]))<level*high)i++;
      if(Math.max(Math.abs(y.left[i]),Math.abs(y.right[i]))<level*peak)return -Infinity;
    }
    const whole=xy/Math.sqrt(xx*yy)-original;
    const [quiet,middle,loud,fixed,early,late]=windows.map(f=>f());
    if(whole<0||quiet<0||middle<0||loud<0||fixed<-.00001)return -Infinity;
    return .4*quiet+.05*(early+late)+.2*middle+.15*loud+whole;
  };
}

export function contactPolish(pairs:Pair[],fields:MatchField[],signal:AbortSignal,settings:Colour={}):Colour{
  signal.throwIfAborted();
  const open=new Map(fields.map(f=>[f.id,f]));
  const depth=open.get('contour.sampleSettle'),width=open.get('contour.sampleSettleWidth');
  if(!depth||!pairs.length)return {};
  const start={...settings};
  for(const key of riseKeys){
    const f=open.get('contour.'+key);
    if(f)start[key]=f.value;
  }
  if(!start.sampleGrip||!start.sampleRise||start.sampleSettle)return {};
  const jobs=pairs.flatMap(p=>{
    signal.throwIfAborted();
    const measure=settlingPreview(p,start);
    return measure?[{measure,rate:p.raised.rate}]:[];
  });
  if(jobs.length!==pairs.length)return {};
  const proposals=width?Array.from({length:46},(_,i)=>adjustField(width,width.min,i/45)):[start.sampleSettleWidth??5];
  let best=.005,result:Colour={};
  for(const ms of proposals){
    signal.throwIfAborted();
    for(let k=1;k<=12;k++){
      const db=adjustField(depth,depth.value,-k/12);
      const s={...start,sampleSettle:db,sampleSettleWidth:ms};
      const score=mean(jobs.map(j=>j.measure(new SampleRise(j.rate,s))))-.00025*Math.abs(db);
      if(score>best){
        best=score;
        result={sampleSettle:db-depth.value};
        if(width&&ms!==width.value)result.sampleSettleWidth=ms-width.value;
      }
    }
  }
  return result;
}
