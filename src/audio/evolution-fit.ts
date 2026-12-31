// Measurement-driven suggestions. Only the complete re-rendered signal
// decides whether a joint change survives, including sample/model interference.
import { trebleBands } from '../core/contour';
import { attackSlices, type EnergyCurve, type MotionReport } from './attack-motion';
import { frameMeter } from './spectrum';
import type { Clip, Colour } from './reference';

const limit=(v:number,r:number)=>Math.max(-r,Math.min(v,r));
const db=(x:number,y:number)=>10*Math.log10(x/y);
const wrap=(deg:number)=>deg-360*Math.round(deg/360);
const suffix=['Early','Body','Late'] as const;
// Floor in percentage points prevents a nearly silent interval dominating
// the clock or producing extreme gains. Work on shares so that playback
// volume and the velocity-dependent strength of a voice stay independent.
function residual(a:EnergyCurve|null,b:EnergyCurve|null) {
  if(!a||!b)return;
  const x=attackSlices(a),y=attackSlices(b);
  if(![...x,...y].every(Number.isFinite))return;
  return x.map((v,i)=>limit(db(Math.max(0,v)+.5,Math.max(0,y[i])+.5),6));
}

type Gate=MotionReport['a']['gates'][number];
function development(a:Gate,b:Gate,lead:number,current:Colour,attack:Colour) {
  const full=residual(a.full,b.full),low=residual(a.low,b.low);
  const mid=residual(a.mid,b.mid),air=residual(a.high,b.high);
  const get=(id:string,fallback=0)=>current['contour.'+id]??current[id]??fallback;
  // The main crossing can be later than the voice start. Ignore leading
  // silence in the analysis window and bound the estimate on slow attacks.
  const offset=limit(Math.max(0,lead),6);
  // Locate the strongest developing lobe. Interpolate only toward a
  // same-sign neighbour, so a nearby deficit and surplus cannot cancel.
  const strongest=(d:number[])=>[2,3,4].reduce((i,j)=>Math.abs(d[j])>Math.abs(d[i])?j:i);
  let profile=full;
  for(const band of [mid,air,low]){
    if(band&&(!profile||Math.abs(band[strongest(band)])>2*Math.abs(profile[strongest(profile)])))profile=band;
  }
  if(!profile)return;
  const index=strongest(profile),peak=profile[index];
  if(Math.abs(peak)>.2){
    const neighbour=index===2?3:index===4?3:profile[2]*peak>profile[4]*peak?2:4;
    const spread=Math.max(0,profile[neighbour]/peak);
    const centre=(index+.5+(neighbour-index)*spread/(1+spread))*5+offset;
    attack.strikeTime=Math.min(25,centre)-get('strikeTime',13.5);
    // Each ramp occupies a quarter of the lobe. Its effective area is
    // three quarters of its total width.
    attack.strikeWidth=5*(1+spread)/.75-get('strikeWidth',6);
    const level=(d:number[])=>limit(1.2*(d[index]+spread*d[neighbour])/(1+spread*spread),6);
    const lift=full?level(full):0;
    if(Math.abs(lift)>.1)attack.strikeLift=lift;
    if(mid)attack.midSecond=limit(level(mid)-lift,6);
    if(air)attack.airSecond=limit(level(air)-lift,6);
  }
  if(full){
    // Project the late errors onto each possible step. Maximise explained
    // squared error, not peak error in a single quiet 5 ms interval.
    let sum=0,best=0;
    for(let i=7;i>=4;i--){
      sum+=full[i];
      const reduction=sum*sum/(8-i);
      if(reduction>best&&Math.abs(sum)/(8-i)>.15){
        best=reduction;
        attack.recovery=limit(1.1*sum/(8-i),6);
        attack.recoveryTime=i*5+offset-1.5-get('recoveryTime',24);
      }
    }
  }
  if(low){
    // Positive low punch has a quarter-strength compensating cut. The
    // low band can need a different correction from the full envelope.
    const delta=low.map((v,i)=>v-(full?.[i]??0));
    const cut=.25*(delta[2]+delta[3])+.125*delta[4];
    if(Math.abs(cut)>.1)attack.lowPunch=limit((attack.lowPunch??0)-cut,6);
  }
  for(const [prefix,band] of [['mid',mid],['air',air]] as const){
    if(!band)continue;
    const pulse=get(prefix+'Pulse')+(attack[prefix+'Pulse']??0);
    if(Math.abs(pulse)<.2)continue;
    // A positive pulse has negative compensation. Shorten it if energy
    // is missing during the return. Invert this logic on a cut.
    const d=band.map((v,i)=>v-(full?.[i]??0));
    const tail=(d[5]+d[6]+d[7])/3;
    const hold=(d[2]+d[3])/2-tail,release=(d[3]+d[4])/2-tail;
    if(Math.abs(hold)>.15)attack[prefix+'Comp']=limit(-Math.sign(pulse)*hold*8,20);
    if(Math.abs(release)>.15)attack[prefix+'Return']=limit(-Math.sign(pulse)*release*3,8);
  }
}

export type EvolutionPlan={upper:Colour;attack:Colour;harmonics:Colour;angles:Colour};
export function evolutionPlan(a:Clip,b:Clip,key:number,motion:MotionReport,current:Colour={}):EvolutionPlan {
  const upper:Colour={},attack:Colour={},harmonics:Colour={},angles:Colour={};
  const plan={upper,attack,harmonics,angles};
  const rate=a.rate;
  if(rate!==b.rate||motion.a.quietMs==null||motion.b.quietMs==null)return plan;
  // No lead-in event is assumed. The interval after the main strike
  // determines whether additional width or an earlier accent is needed.
  const A=motion.a.gates.find(g=>g.percent===10),B=motion.b.gates.find(g=>g.percent===10);
  if(A&&B)for(const key of ['low','mid','high'] as const){
    const x=A[key],y=B[key];
    if(!x||!y||Math.min(x.first10,y.first10,100-x.first10,100-y.first10)<.2)continue;
    const gain=limit(db(x.first10*(100-y.first10),y.first10*(100-x.first10)),6);
    if(key==='low'){
      attack.lowPunch=gain;
      continue;
    }
    const prefix=key==='mid'?'mid':'air';
    const later=(x.first10-x.first5)-(y.first10-y.first5);
    const earlier=x.first5-y.first5;
    attack[prefix+'Pulse']=gain;
    // These are increments, scaled against current controls by the caller.
    if(Math.abs(later)>.5){
      attack[prefix+'Hold']=limit(later*.55,5);
      attack[prefix+'Fall']=limit(later*.22,2);
      attack[prefix+'Rise']=limit((later-earlier)*.14,1.5);
      attack[prefix+'Onset']=limit(-earlier*.1,.8);
      attack[prefix+'Comp']=limit(later*1.6,20);
    }
  }
  if(A&&B)development(A,B,(motion.b.mainMs??motion.b.quietMs)-motion.b.quietMs,current,attack);
  const pitch=440*2**((key-69)/12);
  const samples=(ms:number)=>Math.round(ms*rate/1000);
  const firstA=samples(motion.a.quietMs), firstB=samples(motion.b.quietMs);
  const count=samples(50),size=2**Math.ceil(Math.log2(count));
  const spectrum=frameMeter(size);
  const energy=(p:Float64Array,lo:number,hi:number)=>{
    let v=0;
    for(let i=Math.max(1,Math.ceil(lo*size/rate));i<Math.min(p.length,hi*size/rate);i++)v+=p[i];
    return v;
  };
  for(let i=0;i<3;i++){
    const at=samples([30,95,155][i]),left=at+firstA,right=at+firstB;
    if(left+count>a.left.length||right+count>b.left.length)continue;
    const x=spectrum(a.left,a.right,left,count),y=spectrum(b.left,b.right,right,count);
    const sx=energy(x,0,rate/2),sy=energy(y,0,rate/2);
    if(!sx||!sy)continue;
    for(const {hz,q,id} of trebleBands){
      if(hz>=rate*.46)continue;
      const lo=hz*(1-.5/q),hi=hz*(1+.5/q);
      const pa=energy(x,lo,hi)/sx,pb=energy(y,lo,hi)/sy;
      if(Math.min(pa,pb)<1e-6)continue;
      upper[id+suffix[i]]=limit(db(pa,pb),6);
    }
  }
  // Estimate complex partial differences at two moments. Keep left and
  // right separate. Opposite stereo channels must not cancel the estimate.
  const window=Math.max(samples(45),Math.ceil(4*rate/pitch));
  const lag=motion.lagFrames;
  const anchor=Math.max(firstA,firstB-lag);
  const length=Math.min(a.left.length,b.left.length-lag)-anchor;
  if(length<window*2)return plan;
  function project(s:Clip,start:number,hz:number){
    let u=0,v=0,w=0,z=0,e=0;
    for(let k=0;k<window;k++){
      const a=2*Math.PI*k*hz/rate,t=.5-.5*Math.cos(2*Math.PI*k/window);
      const l=s.left[start+k],r=s.right[start+k],c=t*Math.cos(a),d=-t*Math.sin(a);
      u+=l*c;v+=l*d;w+=r*c;z+=r*d;e+=t*(l*l+r*r);
    }
    const norm=u*u+v*v+w*w+z*z;
    return {u,v,w,z,norm,share:e?4*norm/(window*e):0};
  }
  const observe=(hz:number,offset:number)=>{
    const x=project(a,anchor+offset,hz),y=project(b,anchor+offset+lag,hz);
    const re=x.u*y.u+x.v*y.v+x.w*y.w+x.z*y.z;
    const im=x.v*y.u-x.u*y.v+x.z*y.w-x.w*y.z;
    if(Math.min(x.share,y.share)<.00015||Math.hypot(re,im)<.45*Math.sqrt(x.norm*y.norm))return;
    return {level:limit(db(x.share,y.share),12),
      phase:Math.atan2(im*motion.polarity,re*motion.polarity)*180/Math.PI};
  };
  for(let h=2;h<=8&&h*pitch<rate*.45;h++){
    const start=Math.min(samples(32),Math.floor((length-window)*.22));
    const end=Math.min(samples(150),length-window);
    const x=observe(h*pitch,start),y=observe(h*pitch,end);
    if(!x||!y)continue;
    harmonics['bloom'+h]=x.level;
    harmonics['tail'+h]=limit(y.level-x.level,8);
    angles['phase'+h]=limit(x.phase,100);
    const drift=wrap(y.phase-x.phase);
    angles['settle'+h]=limit(drift*.7,65);
    angles['tune'+h]=limit(1200*Math.log2(1+drift*.3*rate/(360*h*pitch*(end-start))),5);
  }
  return plan;
}
