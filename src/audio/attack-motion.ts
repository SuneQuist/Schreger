import type { RingComparison } from './ring-analysis';
import type { PhaseClip, PhaseWindow } from './rc37-phase';

// Measurement only. None of these filters, onset choices or alignment shifts
// feed the voice or change note placement. All frame numbers are window-local.
type Reading = number | null;
export type EnergyCurve = {
  t10:number; t25:number; t50:number; t75:number; // ms into the 40 ms attack
  // Cumulative percentages, measured from each crossing separately.
  first5:number; first10:number; firstHalf:number; first40:number;
  level40Db:number; // unnormalized stereo RMS over the complete 40 ms
};
type Gate = {
  percent:number; onsetMs:number; leadMs:Reading; // mid t50 minus high t50
  low:EnergyCurve|null; mid:EnergyCurve|null; high:EnergyCurve|null; full:EnergyCurve|null;
};
type Timing = {
  firstFrame:Reading; // exact digital zeros only, never inferred device latency
  quietMs:Reading; mainMs:Reading; // 1% and 10% of stereo peak
  gates:Gate[];
};
type PartialPhase = {
  h:number; startMs:number; endMs:number; // relative to the aligned attack
  degrees:number; // candidate phase minus reference after global polarity correction
};
type FrameWindow={aFrame:number;bFrame:number;count:number};
export type MotionReport = {
  rate:number; lagFrames:number; polarity:number; a:Timing; b:Timing;
  legacy:Reading; audible:Reading; low:Reading; high:Reading;
  windows:{legacy:FrameWindow|null;audible:FrameWindow|null};
  stableOrder:boolean;
  ringing?:RingComparison;
  onsets:{percent:number;correlation:Reading}[];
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
  const five=Math.round(rate*.005),ten=Math.round(rate*.01),half=Math.round(rate*.02);
  let sum=0,first5=0,first10=0,firstHalf=0;
  const times:number[]=[],fractions=[.1,.25,.5,.75];
  for(let i=0;i<count;i++) {
    sum+=x.left[start+i]**2+x.right[start+i]**2;
    if(i+1===five)first5=100*sum/total;
    if(i+1===ten)first10=100*sum/total;
    if(i+1===half)firstHalf=100*sum/total;
    while(times.length<4&&sum>=total*fractions[times.length])times.push(1000*i/rate);
  }
  return {t10:times[0],t25:times[1],t50:times[2],t75:times[3],first5,first10,firstHalf,
    first40:100,level40Db:10*Math.log10(total/(count*2))};
}

export type MotionDescription = {
  clip:PhaseClip; timing:Timing; low:Stereo|null; high:Stereo|null;
  pitch:number; start:number; end:number;
};

export function describeMotion(source:PhaseClip,window:PhaseWindow):MotionDescription {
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
  const result:MotionDescription={clip,timing,low:null,high:null,pitch:0,start:-1,end:0};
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
  const mid=band(attack,2000,5000);
  result.high=band(attack,5000,20000);
  timing.gates=crossings.map((i,k)=>{
    const full=curve(clip,i,rate,0);
    // Reject bands below −50 dB relative to the local full-band energy.
    const floor=full?sumPower(clip,i,Math.round(.04*rate))*1e-5:Infinity;
    const m=curve(mid,i,rate,floor),h=curve(result.high,i,rate,floor);
    return {percent:[1,5,10][k],onsetMs:i*1000/rate,full,
      low:curve(result.low,i,rate,floor),mid:m,high:h,leadMs:m&&h?m.t50-h.t50:null};
  });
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
function energyError(a:Timing,b:Timing,stableOrder:boolean) {
  const errors:Reading[]=[];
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
    errors.push(gap===null||lead===null?gap:.65*gap+.35*lead);
  }
  return mean(errors);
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
  if(rate!==take.clip.rate||ref.start<0||take.start<0)return result;
  const n=Math.round(rate*.01);
  const dot=(i:number,j:number)=>correlation(ref.clip,take.clip,i,j,n);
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
  result.onsets=a.gates.map(({percent,onsetMs},k)=>({
    percent,correlation:dot(Math.round(onsetMs*rate/1000),Math.round(b.gates[k].onsetMs*rate/1000))
  }));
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
  const contacts=mean(result.onsets.map(x=>distance(x.correlation)));
  if(contacts!==null) {
    const pre=Math.abs((a.mainMs!-a.quietMs!)-(b.mainMs!-b.quietMs!));
    result.errors.contactWave=mean([contacts,distance(result.audible),distance(result.high),Math.min(1,pre/10)]);
  }
  return result;
}
