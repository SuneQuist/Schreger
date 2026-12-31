import { contactTrace, type ContactTrace } from './contact-guard';
import type { RingComparison } from './ring-analysis';
import type { PhaseClip, PhaseWindow } from './rc37-phase';

// Measurement only. None of these filters, onset choices or alignment shifts
// feed the voice or change note placement. All frame numbers are window-local.
type Reading = number | null;
export type EnergyCurve = {
  t10:number; t25:number; t50:number; t75:number; // ms into the 40 ms attack
  // Cumulative percentages, measured from each crossing separately.
  first5:number; first10:number; first15:number; firstHalf:number;
  first25:number; first30:number; first35:number; first40:number;
  level40Db:number; // unnormalized stereo RMS over the complete 40 ms
};
type Gate = {
  percent:number; onsetMs:number; leadMs:Reading; // mid t50 minus high t50
  low:EnergyCurve|null; mid:EnergyCurve|null; high:EnergyCurve|null; full:EnergyCurve|null;
};
type Crossing = {percent:number;rawFrame:number;frame:number;fallback:boolean};
type Strike = Crossing & {
  sweep:Crossing[]; confidence:number; rangeMs:number; rawRangeMs:number;
};
type Timing = {
  firstFrame:Reading; // exact digital zeros only, never inferred device latency
  quietMs:Reading; mainMs:Reading; // 1% and 10% of stereo peak
  gates:Gate[];
  approach?:ContactTrace;
  strike?:Strike;
  contact?:{impact:Reading;air:Reading;developing:Reading;presence:Reading;treble:Reading}[];
  // Four one-millisecond energy shares ending 1 ms before the strike.
  // Null means the recording does not cover that interval.
  lead?:{durationMs:number;levelDb:Reading;shape:number[];occupancy:Reading};
};
type PartialPhase = {
  h:number; startMs:number; endMs:number; // relative to the aligned attack
  degrees:number; // candidate phase minus reference after global polarity correction
};
type FrameWindow={aFrame:number;bFrame:number;count:number};
export type MotionReport = {
  partialScore?:import('./partials-score').PartialScore;
  rate:number; lagFrames:number; polarity:number; a:Timing; b:Timing;
  legacy:Reading; audible:Reading; low:Reading; high:Reading;
  windows:{legacy:FrameWindow|null;audible:FrameWindow|null};
  stableOrder:boolean;
  ringing?:RingComparison;
  // Jitter is a sensitivity test at candidate offsets −2 … +2 frames.
  // Never pick the best of these offsets or change the measured crossing.
  onsets:{percent:number;correlation:Reading;jitter:Reading[]}[];
  fixed?:NonNullable<ReturnType<typeof attackWindow>>;
  sameEvent?:NonNullable<ReturnType<typeof attackWindow>>;
  sweep?:{percent:number;aFrame:number;bFrame:number;rawAFrame:number;rawBFrame:number;
    correlation:Reading;rawCorrelation:Reading}[];
  leadError?:number;
  strikeTolerance?:number;
  attackProfile?:{slices:number;totals:number;early?:number};
  partials:PartialPhase[];
  errors:{lowPhase:Reading;energyTiming:Reading;contactWave:Reading;phaseEvolution:Reading;ringTexture?:Reading};
};

type Stereo = {left:Float32Array|Float64Array;right:Float32Array|Float64Array};
type Section = {a1:number;a2:number;b0:number;b1:number;b2:number;dc:number};

// Bilinear transform of a sixth-order Butterworth prototype. Split the
// analog bandpass roots before mapping them to conjugate digital pole pairs.
// Normalize each section at the passband centre to keep internal levels small.
function sections(rate:number,lo:number,hi:number) {
  const out:Section[]=[];
  const low=Math.tan(Math.PI*lo/rate);
  const high=Math.tan(Math.PI*hi/rate);
  const centre=2*Math.atan(Math.sqrt(low*high));
  const add=(x:number,y:number)=>{
    const d=(1-x)**2+y*y;
    const a1=-2*(1-x*x-y*y)/d, a2=((1+x)**2+y*y)/d;
    if(lo===0) {
      const gain=(1+a1+a2)/4;
      out.push({a1,a2,b0:gain,b1:2*gain,b2:gain,dc:1});
    } else if(2*hi===rate) {
      const gain=(1-a1+a2)/4;
      out.push({a1,a2,b0:gain,b1:-2*gain,b2:gain,dc:0});
    } else {
      const gain=Math.hypot((1+a2)*Math.cos(centre)+a1,(1-a2)*Math.sin(centre))/(2*Math.sin(centre));
      out.push({a1,a2,b0:gain,b1:0,b2:-gain,dc:0});
    }
  };
  for(let k=5;k>0;k-=2) {
    const theta=k*Math.PI/12, re=-Math.sin(theta), im=Math.cos(theta);
    if(!lo) add(high*re,high*im);
    else if(2*hi===rate) add(low*re,low*im);
    else {
      const x=re*(high-low)/2, y=im*(high-low)/2;
      const real=x*x-y*y-low*high, abs=Math.hypot(real,2*x*y);
      const u=Math.sqrt((abs+real)/2), v=-Math.sqrt((abs-real)/2);
      add(x+u,y+v);
      add(x-u,y-v);
    }
  }
  return out;
}

// Forward/backward analysis avoids adding a band-dependent delay to the
// measurement itself. Use odd reflection and the steady state at both edges.
function filter(input:Float32Array,bank:Section[]) {
  const n=input.length, pad=Math.min(n-1,3*(2*bank.length+1));
  const x=new Float64Array(n+2*pad);
  x.set(input,pad);
  for(let i=1;i<=pad;i++) {
    x[pad-i]=2*input[0]-input[i];
    x[pad+n-1+i]=2*input[n-1]-input[n-1-i];
  }
  for(const direction of [1,-1]) {
    const start=direction===1?0:x.length-1, stop=direction===1?x.length:-1;
    for(const {a1,a2,b0,b1,b2,dc} of bank) {
      let z1=(dc-b0)*x[start],z2=(b2-a2*dc)*x[start];
      for(let i=start;i!==stop;i+=direction) {
        const input=x[i],y=b0*input+z1;
        z1=b1*input-a1*y+z2;
        z2=b2*input-a2*y;
        x[i]=y;
      }
    }
  }
  return x.subarray(pad,pad+n);
}

function band(clip:PhaseClip,lo:number,hi:number):Stereo|null {
  if(2*hi>clip.rate || !clip.left.length)return null;
  const bank=sections(clip.rate,lo,hi);
  const left=filter(clip.left,bank);
  return {left,right:clip.left===clip.right?left:filter(clip.right,bank)};
}
function sumPower(x:Stereo,start:number,count:number) {
  let total=0;
  for(let i=start;i<start+count;i++)total+=x.left[i]**2+x.right[i]**2;
  return total;
}
function curve(x:Stereo|null,start:number,rate:number,floor:number):EnergyCurve|null {
  const count=Math.round(rate*.04);
  if(!x||start+count>x.left.length)return null;
  const total=sumPower(x,start,count);
  if(total<=floor)return null;
  // Round each absolute edge. Repeatedly adding a rounded 5 ms window
  // accumulates several frames of drift at e.g. 44.1 kHz.
  const shares:number[]=[];
  let sum=0,next=Math.round(rate*.005);
  const times:number[]=[],fractions=[.1,.25,.5,.75];
  for(let i=0;i<count;i++) {
    sum+=x.left[start+i]**2+x.right[start+i]**2;
    if(i+1===next) {
      shares.push(100*sum/total);
      next=Math.round(rate*(shares.length+1)/200);
    }
    while(times.length<4&&sum>=total*fractions[times.length])times.push(1000*i/rate);
  }
  const [first5,first10,first15,firstHalf,first25,first30,first35]=shares;
  return {t10:times[0],t25:times[1],t50:times[2],t75:times[3],first5,first10,first15,firstHalf,
    first25,first30,first35,first40:100,level40Db:10*Math.log10(total/(count*2))};
}

export type MotionDescription = {
  clip:PhaseClip; timing:Timing; low:Stereo|null; mid:Stereo|null; high:Stereo|null;
  pitch:number; start:number; end:number;
};

// Sliding half-millisecond occupancy test, inclusive of the crossing.
// One quiet excursion can be close to the loud strike's level. Keep both
// clocks, including which threshold(s) needed the short-event fallback.
function strikeMarker(c:PhaseClip,peak:number):Strike {
  const {left,right,rate}=c, span=Math.round(.0005*rate);
  const sweep=[9,9.5,9.8,10,10.2,10.5,11].map(percent=>{
    const level=peak*(percent/100);
    const above=(i:number)=>Math.max(Math.abs(left[i]),Math.abs(right[i]))>=level;
    let rawFrame=0;
    while(!above(rawFrame))rawFrame++;
    let count=0;
    for(let i=rawFrame;i<left.length;i++){
      if(above(i))count++;
      const frame=i-span+1;
      if(frame<rawFrame)continue;
      if(!above(frame))continue;
      if(count*2>=span)return {percent,frame,rawFrame,fallback:false};
      count--;
    }
    return {percent,frame:rawFrame,rawFrame,fallback:true};
  });
  const range=(key:'frame'|'rawFrame')=>{
    const frames=sweep.map(g=>g[key]);
    return 1000*(Math.max(...frames)-Math.min(...frames))/rate;
  };
  const centre=sweep[3],rangeMs=range('frame');
  // A slow ramp, a jump to another event or a sparse click should not
  // carry as much timing authority as a stable, well-supported edge.
  const support=centre.fallback ? 0 : sweep.filter(g=>!g.fallback).length/sweep.length;
  const confidence=.15+.85*support/(1+(rangeMs/.5)**2);
  return {...centre,sweep,confidence,rangeMs,rawRangeMs:range('rawFrame')};
}

function leadIn(c:PhaseClip,peak:number,quiet:number,strike:number) {
  const durationMs=(strike-quiet)*1000/c.rate;
  const edge=(ms:number)=>strike-Math.round(ms*c.rate/1000);
  const first=edge(5),end=edge(1);
  if(first<0)return {durationMs,levelDb:null,shape:[],occupancy:null};
  const bins=[5,4,3,2].map(ms=>sumPower(c,edge(ms),edge(ms-1)-edge(ms)));
  const energy=bins.reduce((n,x)=>n+x,0);
  const relative=(energy/(end-first))/(sumPower(c,0,c.left.length)/c.left.length);
  let occupied=0;
  for(let i=first;i<end;i++)if(Math.max(Math.abs(c.left[i]),Math.abs(c.right[i]))>peak*.01)occupied++;
  return {durationMs,levelDb:-20+10*Math.log10(Math.max(1e-16,relative)),
    shape:bins.map(x=>energy?x/energy:0),occupancy:occupied/(end-first)};
}

// Weights depend on the target alone. Moving a rendered precursor must
// never let a candidate switch off its most inconvenient observations.
export function gateWeight(a:Timing,percent:number){
  if(!a.strike)return 1;
  if(percent===10)return a.strike.confidence;
  const gate=a.gates.find(g=>g.percent===percent);
  if(!gate||a.mainMs===null)return 0;
  return 1/(1+((a.mainMs-gate.onsetMs)/.5)**2);
}

function gateAt(c:PhaseClip,bands:Pick<MotionDescription,'low'|'mid'|'high'>,i:number,percent:number):Gate {
  const {rate}=c,full=curve(c,i,rate,0);
  const floor=full?sumPower(c,i,Math.round(.04*rate))*1e-5:Infinity;
  const m=curve(bands.mid,i,rate,floor),h=curve(bands.high,i,rate,floor);
  return {percent,onsetMs:i*1000/rate,full,low:curve(bands.low,i,rate,floor),
    mid:m,high:h,leadMs:m&&h?m.t50-h.t50:null};
}
// A probe uses the very same filter extent and start as its anchor.
// Ranking still calls describeMotion on the new render independently.
export function anchoredGate(c:PhaseClip,i:number) {
  const limit=i+Math.ceil(c.rate*.065);
  const left=c.left.subarray(0,limit);
  const front={rate:c.rate,left,right:c.left===c.right?left:c.right.subarray(0,limit)};
  return gateAt(c,{low:band(front,0,550),mid:band(front,2000,5000),high:band(front,5000,20000)},i,10);
}

export function describeMotion(source:PhaseClip,window:PhaseWindow,eventAware=true):MotionDescription {
  const {rate}=source;
  if(!Number.isFinite(rate)||rate<8000||rate>192000||source.left.length!==source.right.length||
      !Number.isFinite(window.start)||!Number.isFinite(window.end)||window.start<0||window.end<window.start||
      !Number.isFinite(window.release??window.end))throw Error('Invalid attack analysis window.');
  const first=Math.round(window.start*rate);
  const stop=Math.round(rate*Math.min(window.end,window.release??window.end));
  const left=source.left.subarray(first,Math.max(first,stop));
  const right=source.left===source.right?left:source.right.subarray(first,Math.max(first,stop));
  const clip={left,right,rate};
  const timing:Timing={firstFrame:null,quietMs:null,mainMs:null,gates:[]};
  const result:MotionDescription={clip,timing,low:null,mid:null,high:null,pitch:0,start:-1,end:0};
  if(window.notes&&window.notes.length!==1)return result;
  let peak=0;
  for(let i=0;i<left.length;i++) {
    const value=Math.max(Math.abs(left[i]),Math.abs(right[i]));
    if(value>0&&timing.firstFrame===null)timing.firstFrame=i;
    peak=Math.max(peak,value);
  }
  if(!Number.isFinite(peak))throw Error('Invalid attack audio.');
  if(peak<=1e-8)return result;
  const crossings:number[]=[];
  for(const percent of [1,5,10]) {
    let i=crossings.at(-1)??0;
    while(Math.max(Math.abs(left[i]),Math.abs(right[i]))<peak*(percent/100))i++;
    crossings.push(i);
  }
  timing.approach=contactTrace(clip,peak,first);
  if(eventAware){
    timing.strike=strikeMarker(clip,peak);
    crossings[2]=timing.strike.frame;
    timing.lead=leadIn(clip,peak,crossings[0],crossings[2]);
  }
  result.start=crossings[0];
  let end=left.length;
  while(end>0&&Math.max(Math.abs(left[end-1]),Math.abs(right[end-1]))<peak*.01)end--;
  result.end=end;
  timing.quietMs=crossings[0]*1000/rate;
  timing.mainMs=crossings[2]*1000/rate;
  const key=window.notes?.[0]?.key;
  if(!window.drum&&key!==undefined&&key>=0&&key<=127)result.pitch=440*2**((key-69)/12);
  // Only process the attack plus a settling margin. No look-ahead across
  // a note's release or a window boundary, even in a long training clip.
  const limit=crossings[2]+Math.ceil(rate*.065);
  const front=left.subarray(0,limit);
  const attack={rate,left:front,right:left===right?front:right.subarray(0,limit)};
  result.low=band(attack,0,550);
  result.mid=band(attack,2000,5000);
  result.high=band(attack,5000,20000);
  timing.gates=crossings.map((i,k)=>gateAt(clip,result,i,[1,5,10][k]));
  if(eventAware){
    // Use the same event for short-band level and timing observations.
    // Normalize once across the clip, never independently for each band.
    const reference=sumPower(clip,0,left.length)/left.length;
    timing.contact=crossings.map(i=>{
      function level(x:Stereo|null,start:number,stop:number) {
        const first=i+Math.round(rate*start/1000),end=i+Math.round(rate*stop/1000);
        if(!x||end>x.left.length)return null;
        return -20+10*Math.log10(Math.max(1e-8,sumPower(x,first,end-first)/((end-first)*reference)));
      }
      return {impact:level(clip,0,10),air:level(result.high,0,10),developing:level(clip,10,25),
        presence:level(result.mid,10,25),treble:level(result.high,10,25)};
    });
  }
  return result;
}

function correlation(a:Stereo|null,b:Stereo|null,i:number,j:number,n:number,minA=0,minB=0):Reading {
  if(!a||!b||i<0||j<0||i+n>a.left.length||j+n>b.left.length)return null;
  let aa=0,bb=0,ab=0;
  for(let k=0;k<n;k++) {
    const l=a.left[i+k],r=a.right[i+k],u=b.left[j+k],v=b.right[j+k];
    aa+=l*l+r*r; bb+=u*u+v*v; ab+=l*u+r*v;
  }
  if(aa<=minA||bb<=minB)return null;
  return Math.max(-1,Math.min(1,ab/Math.sqrt(aa*bb)));
}

// A fixed start and a fixed lag are independent choices. Compare a specified
// excerpt without moving either take or changing its detected crossings.
// The optional wide high-pass measurement is only used in the offline lab.
export function attackWindow(ref:MotionDescription,take:MotionDescription,lagFrames:number,
  startFrame:number,splitAbove550=false) {
  if(!Number.isInteger(startFrame)||!Number.isInteger(lagFrames))throw Error('Use integer sample frames.');
  const {rate}=ref.clip;
  const i=startFrame-lagFrames,j=startFrame,n=Math.round(rate*.01);
  if(rate!==take.clip.rate || i<0 || j<0 || i+n>ref.clip.left.length || j+n>take.clip.left.length)return null;
  const frames:FrameWindow={aFrame:i,bFrame:j,count:n};
  const full=correlation(ref.clip,take.clip,i,j,n);
  const floorA=sumPower(ref.clip,i,n)*1e-5,floorB=sumPower(take.clip,j,n)*1e-5;
  const above550=splitAbove550
    ? correlation(band(ref.clip,550,rate/2),band(take.clip,550,rate/2),i,j,n,floorA,floorB) : null;
  return {frames,full,above550,
    low:correlation(ref.low,take.low,i,j,n,floorA,floorB),
    mid:correlation(ref.mid,take.mid,i,j,n,floorA,floorB),
    high:correlation(ref.high,take.high,i,j,n,floorA,floorB)};
}

// Demodulate stereo with a shared oscillator and Hann window. A cross
// product of complex coefficients preserves opposite-polarity channels.
function coefficient(x:PhaseClip,first:number,count:number,hz:number) {
  const delta=2*Math.PI*hz/x.rate,c=Math.cos(delta),s=Math.sin(delta);
  let u=1,v=0,lr=0,li=0,rr=0,ri=0,power=0;
  const step=Math.cos(2*Math.PI/count);
  let prev=step,cur=1;
  for(let k=0;k<count;k++) {
    const w=.5-.5*cur;
    const nextWeight=2*step*cur-prev;
    prev=cur; cur=nextWeight;
    const l=x.left[first+k],r=x.right[first+k];
    lr+=w*l*u; li-=w*l*v; rr+=w*r*u; ri-=w*r*v;
    power+=w*(l*l+r*r);
    const next=u*c-v*s;
    v=v*c+u*s; u=next;
  }
  const norm=lr*lr+li*li+rr*rr+ri*ri;
  if(!power||4*norm/(count*power)<.001)return null;
  return {lr,li,rr,ri,norm};
}

function phases(a:MotionDescription,b:MotionDescription,lag:number,polarity:number) {
  const rows:PartialPhase[]=[];
  if(!a.pitch||a.pitch!==b.pitch||a.start<0||b.start<0)return rows;
  const {rate}=a.clip, start=Math.max(a.start,b.start-lag);
  const count=Math.ceil(rate*Math.max(.04,4/a.pitch));
  const span=Math.min(a.end,b.end-lag)-start-count;
  if(span<0)return rows;
  // Bound analysis work on long notes. Keep the attack and last stable
  // partial in view and measure changes between the intervening windows.
  const steps=Math.min(5,Math.floor(span/(count*.75)));
  for(let k=0;k<=steps;k++) {
    const offset=Math.round(k*span/(steps||1));
    for(let h=1;h<=3&&a.pitch*h<rate*.46;h++) {
      const x=coefficient(a.clip,start+offset,count,a.pitch*h);
      const y=coefficient(b.clip,start+offset+lag,count,a.pitch*h);
      if(!x||!y)continue;
      const re=y.lr*x.lr+y.li*x.li+y.rr*x.rr+y.ri*x.ri;
      const im=y.li*x.lr-y.lr*x.li+y.ri*x.rr-y.rr*x.ri;
      if(Math.hypot(re,im)<.25*Math.sqrt(x.norm*y.norm))continue;
      rows.push({h,startMs:1000*offset/rate,endMs:1000*(offset+count)/rate,
        degrees:Math.atan2(im*polarity,re*polarity)*180/Math.PI});
    }
  }
  return rows;
}

function mean(values:Reading[]):Reading {
  let count=0,total=0;
  for(const x of values)if(x!==null){count++;total+=x;}
  return count?Math.min(1,total/count):null;
}
// Percentages in disjoint 5 ms intervals from one onset measurement.
export function attackSlices(c:EnergyCurve):number[] {
  let prev=0;
  return [c.first5,c.first10,c.first15,c.firstHalf,c.first25,c.first30,c.first35,c.first40]
    .map(edge=>{const share=edge-prev;prev=edge;return share;});
}
// Total variation over the entire 40 ms. Keep relative band balance
// separate from timing so the full-band vote cannot dilute the level test.
function attackProfile(a:Timing,b:Timing) {
  let total=0,slices=0,weight=0,bandWeight=0,early=0,earlyWeight=0;
  for(const [i,x] of a.gates.entries()) {
    const y=b.gates[i];
    if(!x.full||!y?.full)continue;
    const w=(x.percent===10?2:1)*gateWeight(a,x.percent);
    for(const band of ['low','mid','high','full'] as const){
      const u=x[band],v=y[band];
      if(!u)continue;
      weight+=w;
      if(band!=='full')bandWeight+=w;
      if(a.strike&&x.percent===10){
        // A wide 40 ms vote can hide a missing first accent if the next
        // one is too strong. Inspect these two intervals separately.
        const k=band==='mid'||band==='full'?2:1;
        earlyWeight+=k;
        early+=k*(v?Math.min(1,(Math.abs(u.first10-v.first10)+
          Math.abs((u.first15-u.first10)-(v.first15-v.first10)))/40):1);
      }
      if(!v){slices+=w;total+=w;continue;}
      const observed=attackSlices(v);
      slices+=w*attackSlices(u).reduce((sum,z,k)=>sum+Math.abs(z-observed[k]),0)/200;
      if(band!=='full')total+=w*Math.min(1,Math.abs((u.level40Db-x.full.level40Db)-(v.level40Db-y.full.level40Db))/12);
    }
  }
  return weight?{slices:slices/weight,totals:bandWeight?total/bandWeight:0,...(earlyWeight?{early:early/earlyWeight}:{})}:undefined;
}
function energyError(a:Timing,b:Timing,stableOrder:boolean) {
  let sum=0,weight=0;
  for(const [i,x] of a.gates.entries()) {
    const y=b.gates[i];
    if(!y)continue;
    const gaps:number[]=[];
    for(const band of ['low','mid','high','full'] as const) {
      const u=x[band],v=y[band];
      if(!u||!v)continue;
      const quantiles=['t10','t25','t50','t75'] as const;
      const delta=quantiles.reduce((n,k)=>n+Math.abs(u[k]-v[k]),0)/4;
      const arrival=.7*Math.min(1,delta/20)+.3*Math.min(1,Math.abs(u.firstHalf-v.firstHalf)/50);
      const early=Math.min(1,(Math.abs(u.first5-v.first5)+Math.abs(u.first10-v.first10))/40);
      gaps.push(.75*arrival+.25*early);
    }
    const lead=!stableOrder||x.leadMs===null||y.leadMs===null?null:Math.min(1,Math.abs(x.leadMs-y.leadMs)/20);
    const gap=mean(gaps);
    if(gap!==null){
      const w=gateWeight(a,x.percent);
      sum+=w*(lead===null?gap:.65*gap+.35*lead);
      weight+=w;
    }
  }
  return weight?Math.min(1,sum/weight):null;
}
const angular=(degrees:number)=>Math.abs(degrees-360*Math.round(degrees/360))/180;

// Positive lag means candidate frame = reference frame + lag. Never search
// for a better lag within an excerpt. Missing evidence is distinct from zero.
export function compareMotion(ref:MotionDescription,take:MotionDescription,lagFrames:number,polarity=1):MotionReport {
  // Correct the entire take once. Per-band inversions still cost an error.
  polarity=polarity<0?-1:1;
  const distance=(r:Reading)=>r===null?null:(1-r*polarity)/2;
  if(!Number.isInteger(lagFrames))throw Error('Expected an integer alignment in samples.');
  const a=ref.timing,b=take.timing,rate=ref.clip.rate;
  // Only give relative ordering its own vote when all three reference
  // crossings have measurable bands and agree on which one develops first.
  const stableOrder=a.gates.length===3 && (a.gates.every(x=>(x.leadMs??0)<0) ||
    a.gates.every(x=>(x.leadMs??0)>0));
  const result:MotionReport={rate,lagFrames,polarity,a,b,legacy:null,audible:null,low:null,high:null,
    windows:{legacy:null,audible:null},stableOrder,
    onsets:[],partials:[],errors:{energyTiming:energyError(a,b,stableOrder),contactWave:null,lowPhase:null,phaseEvolution:null}};
  const profile=attackProfile(a,b);
  if(profile && result.errors.energyTiming!==null) {
    result.attackProfile=profile;
    result.errors.energyTiming=.65*result.errors.energyTiming+.25*profile.slices+.10*profile.totals;
  }
  if(rate!==take.clip.rate||ref.start<0||take.start<0)return result;
  const n=Math.round(rate*.01);
  const dot=(i:number,j:number)=>correlation(ref.clip,take.clip,i,j,n);
  if(a.strike&&b.strike){
    const target=a.strike.frame,trial=b.strike.frame,other=b.strike.sweep;
    result.sameEvent=attackWindow(ref,take,trial-target,trial)??undefined;
    result.sweep=a.strike.sweep.map(({percent,frame,rawFrame},k)=>{
      const y=other[k];
      return {percent,aFrame:frame,bFrame:y.frame,rawAFrame:rawFrame,rawBFrame:y.rawFrame,
        correlation:dot(frame,y.frame),rawCorrelation:dot(rawFrame,y.rawFrame)};
    });
    const x=a.lead,y=b.lead;
    if(x&&y){
      const duration=Math.min(1,Math.abs(x.durationMs-y.durationMs)/10);
      result.leadError=duration;
      if(x.levelDb!==null&&y.levelDb!==null&&x.occupancy!==null&&y.occupancy!==null){
        const level=Math.min(1,Math.abs(x.levelDb-y.levelDb)/24);
        const shape=x.shape.reduce((s,z,i)=>s+Math.abs(z-y.shape[i]),0)/2;
        result.leadError=(duration+level+shape+Math.abs(x.occupancy-y.occupancy))/4;
      }
    }
  }
  const aFrame=Math.max(0,-lagFrames),bFrame=Math.max(0,lagFrames);
  if(aFrame+n<=ref.clip.left.length && bFrame+n<=take.clip.left.length) {
    result.windows.legacy={aFrame,bFrame,count:n};
    result.legacy=dot(aFrame,bFrame);
  }
  const audible=attackWindow(ref,take,lagFrames,take.start);
  if(audible) {
    result.windows.audible=audible.frames;
    result.audible=audible.full;
    result.low=audible.low;
    result.high=audible.high;
  }
  result.onsets=a.gates.map(({percent,onsetMs},k)=>{
    const i=Math.round(onsetMs*rate/1000), j=Math.round(b.gates[k].onsetMs*rate/1000);
    const jitter=[-2,-1,0,1,2].map(offset=>dot(i,j+offset));
    return {percent,correlation:jitter[2],jitter};
  });
  const strike=result.onsets.find(x=>x.percent===10);
  if(strike && strike.correlation!==null){
    const value=strike.correlation;
    const shifts=strike.jitter.flatMap((x,k)=>k===2||x===null?[]:[Math.abs(x-value)]);
    // Mean absolute sensitivity, bounded to prevent an unstable onset
    // granting a free pass. The matcher combines two independent markers.
    if(shifts.length>=2)result.strikeTolerance=shifts.reduce((a,b)=>a+b,0)/shifts.length;
  }
  result.partials=phases(ref,take,lagFrames,polarity);
  const drift:number[]=[];
  const last=new Map<number,number>();
  for(const {h,degrees} of result.partials) {
    const previous=last.get(h);
    if(previous!==undefined)drift.push(angular(degrees-previous));
    last.set(h,degrees);
  }
  result.errors.lowPhase=mean([distance(result.low),mean(result.partials.map(x=>angular(x.degrees)))]);
  result.errors.phaseEvolution=mean(drift);
  // The legacy excerpt remains visible, but its leading zeros do not get
  // a vote. Include the 1% to 10% interval rather than absolute file delay.
  let sum=0,weight=0;
  for(const onset of result.onsets){
    const d=distance(onset.correlation);
    if(d===null)continue;
    const w=gateWeight(a,onset.percent);
    sum+=w*d;weight+=w;
  }
  const contacts=weight?sum/weight:null;
  if(contacts!==null) {
    const pre=Math.abs((a.mainMs!-a.quietMs!)-(b.mainMs!-b.quietMs!));
    result.errors.contactWave=mean([contacts,distance(result.audible),distance(result.high),result.leadError??Math.min(1,pre/10)]);
  }
  return result;
}
