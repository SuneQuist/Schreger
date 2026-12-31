import { frameMeter } from './spectrum';
import type { MotionDescription } from './attack-motion';

type BridgeBand={ratio:number;levelDb:number;flatnessDb:number};
type Reading={flatnessDb:number;overlap:number;peakHz:number;bridge?:BridgeBand[]};
type Region='mid'|'high';
type Peak={hz:number;bandwidthHz:number|null;prominenceDb:number;confidence:number;share:number};
type Dip={hz:number;depthDb:number;confidence:number};
export type PeakFrame={peakHz:number;levelDb:number;peaks:Peak[];dips:Dip[]};
type Interval={startMs:number;endMs:number};
type Profile=Partial<Record<Region,Reading & {frames:(Interval & PeakFrame)[]}>>;
type Comparison=Interval & {a:PeakFrame;b:PeakFrame|null;error:number};
export type RingComparison={
  band:Region;a:Reading;b:Reading;error:number;peakError:number|null;windows:Comparison[]
}[];
const bands=[['mid',2000,5000],['high',5000,13500]] as const;
const intervals=[[45,108],[80,180],[100,165],[140,215]];
const unit=(x:number)=>Math.max(0,Math.min(1,x));
const db=(x:number)=>10*Math.log10(Math.max(1e-15,x));
function sum(p:Float64Array,lo:number,hi:number){
  let x=0;
  for(let i=lo;i<hi;i++)x+=p[i];
  return x;
}

// Inspect octave bands below the upper ringing modes without another FFT.
// Retain the level separately so a quieter band is not confused with a
// smoother spectrum. These diagnostics do not change the legacy score.
function bridgeBands(p:Float64Array,step:number,total:number,pitch:number){
  const bands:BridgeBand[]=[];
  for(const ratio of [4,5,7,10,14,20,28,40,56,80]){
    const hz=ratio*pitch;
    if(hz<300||hz>3000)continue;
    const lo=Math.ceil(hz/Math.SQRT2/step),hi=Math.ceil(hz*Math.SQRT2/step);
    if(hi>p.length||hi-lo<12)continue;
    const energy=sum(p,lo,hi);
    if(energy<=total*1e-5)continue;
    const mean=energy/(hi-lo);
    let log=0;
    for(let i=lo;i<hi;i++)log+=Math.log(Math.max(1e-9,p[i]/mean));
    bands.push({ratio,levelDb:db(energy/total),flatnessDb:10*log/((hi-lo)*Math.LN10)});
  }
  return bands;
}

// Interpolate the half-power crossings of this resolved lobe. A nearby
// higher maximum or the edge of the analysis band can hide a crossing.
// Do not mistake such a truncated lobe for a narrow line.
function bandwidth(p:Float64Array,lo:number,hi:number,k:number,step:number){
  const half=.5*p[k];
  function edge(dir:number){
    for(let i=k+dir;i>=lo&&i<hi;i+=dir){
      if(p[i]>p[k])break;
      if(p[i]<=half)return i-dir*(half-p[i])/(p[i-dir]-p[i]);
    }
    return null;
  }
  const left=edge(-1),right=edge(1);
  return left===null||right===null?null:(right-left)*step;
}

// Keep a short list of resolved maxima. The unpadded window determines
// resolution. A finer FFT grid only improves the estimate of each centre.
function peaks(p:Float64Array,lo:number,hi:number,step:number,duration:number,pitch:number):PeakFrame|null {
  const energy=sum(p,lo,hi),total=sum(p,1,p.length);
  if(energy<=total*1e-5)return null;
  const levelDb=db(energy/total);
  const resolution=1000/duration;
  const radius=Math.max(1,Math.round(resolution/step));
  const span=Math.ceil(Math.max(3*resolution,Math.min(125,pitch*.5))/step);
  const bins:number[]=[];
  let max=lo;
  for(let j=lo;j<hi;j++){
    if(p[j]>p[max])max=j;
    if(j>lo&&j<hi-1&&p[j]>p[j-1]&&p[j]>=p[j+1])bins.push(j);
  }
  const found:{index:number;peak:Peak}[]=[];
  for(const k of bins.sort((a,b)=>p[b]-p[a])){
    if(found.length===10||p[k]<.01*p[max])break;
    if(found.some(item=>Math.abs(k-item.index)*step<2*resolution))continue;
    let left=p[k],right=p[k];
    for(let i=k-1;i>=Math.max(lo,k-span)&&p[i]<p[k];i--)left=Math.min(left,p[i]);
    for(let i=k+1;i<Math.min(hi,k+span)&&p[i]<=p[k];i++)right=Math.min(right,p[i]);
    const prominenceDb=Math.min(36,-db(Math.max(left,right)/p[k]));
    if(prominenceDb<1)continue;
    const share=sum(p,Math.max(lo,k-radius),Math.min(hi,k+radius+1))/energy;
    // A broad peak and an isolated tonal peak can have equal heights.
    // Prefer concentrated, prominent maxima at useful relative levels.
    const bandwidthHz=bandwidth(p,lo,hi,k,step);
    // A windowed sinusoid already covers about 1.44 resolution cells.
    // Wide or censored peaks give weaker evidence for retuning a string.
    const localized=bandwidthHz===null?.4:unit(2*resolution/bandwidthHz);
    const confidence=unit((levelDb+50)/25)*unit(prominenceDb/12)*unit(Math.sqrt(share/.1))*localized;
    const a=db(p[k-1]/p[k]),b=db(p[k+1]/p[k]);
    const hz=step*(k+(a+b<0?.5*(a-b)/(a+b):0));
    found.push({index:k,peak:{hz,bandwidthHz,prominenceDb,share,confidence}});
  }
  // Estimate the valley between neighbouring resolved peaks. Restrict its
  // width by their spacing and average across bins to resist isolated zeros.
  const sorted=[...found].sort((a,b)=>a.index-b.index),dips:Dip[]=[];
  for(let i=1;i<sorted.length;i++){
    const a=sorted[i-1],b=sorted[i],width=b.index-a.index;
    if(width*step>resolution+Math.max(10*resolution,Math.min(300,2*pitch)))continue;
    const margin=Math.max(1,Math.round(.25*width));
    const r=Math.min(margin-1,Math.floor(radius*.5));
    let hz=0,floor=Infinity;
    for(let j=a.index+margin;j<=b.index-margin;j++){
      const avg=sum(p,j-r,j+r+1)/(2*r+1);
      if(avg<floor){floor=avg;hz=j*step;}
    }
    const depthDb=Math.min(30,-db(floor/Math.min(p[a.index],p[b.index])));
    if(depthDb>1)dips.push({hz,depthDb,confidence:Math.min(a.peak.confidence,b.peak.confidence)*unit(depthDb/10)});
  }
  const peaks=found.map(x=>x.peak);
  return {peaks,dips,levelDb,peakHz:peaks[0]?.hz??max*step};
}

export function describeRing(motion:MotionDescription):Profile {
  const {start,clip:{left,right,rate}}=motion;
  const result:Profile={};
  if(start<0||start+Math.round(.18*rate)>left.length||rate<10000)return result;
  const ms=(t:number)=>Math.round(t*.001*rate);
  const size=2**Math.ceil(Math.log2(ms(100))), step=rate/size;
  const meter=frameMeter(size);
  const power=(at:number,duration:number)=>meter(left,right,start+ms(at),ms(duration));
  const sustained=power(80,100);
  const frames=[40,80,120,160].filter(t=>start+ms(t)+ms(50)<=left.length).map(t=>power(t,50));
  const spectra=intervals.filter(([a,b])=>start+ms(a)+ms(b-a)<=left.length)
    .map(([startMs,endMs])=>({startMs,endMs,p:startMs===80?sustained:power(startMs,endMs-startMs)}));
  const total=sum(sustained,1,sustained.length);
  const levels=frames.map(p=>sum(p,1,p.length));
  for(const [band,hz1,hz2] of bands){
    if(rate<2*hz2)continue;
    const lo=Math.ceil(hz1/step),hi=Math.ceil(hz2/step);
    const energy=sum(sustained,lo,hi);
    if(energy<=total*1e-5)continue;
    const mean=energy/(hi-lo);
    let log=0,peak=lo;
    for(let k=lo;k<hi;k++){
      log+=Math.log(Math.max(1e-9,sustained[k]/mean));
      if(sustained[k]>sustained[peak])peak=k;
    }
    const flatnessDb=10*log/((hi-lo)*Math.LN10);
    const values=frames.map(p=>sum(p,lo,hi));
    let overlap=0,pairs=0;
    for(let j=1;j<frames.length;j++){
      if(values[j-1]<=levels[j-1]*1e-5||values[j]<=levels[j]*1e-5)continue;
      let s=0;
      for(let k=lo;k<hi;k++)s+=Math.sqrt(frames[j-1][k]*frames[j][k]);
      overlap+=Math.min(1,s/Math.sqrt(values[j-1]*values[j]));
      pairs++;
    }
    if(pairs<2)continue;
    const local=spectra.flatMap(({startMs,endMs,p})=>{
      const frame=peaks(p,lo,hi,step,endMs-startMs,motion.pitch);
      return frame?[{startMs,endMs,...frame}]:[];
    });
    result[band]={flatnessDb,overlap:overlap/pairs,peakHz:peak*step,frames:local};
    if(band==='mid') result[band].bridge=bridgeBands(sustained,step,total,motion.pitch);
  }
  return result;
}

// Estimate a separate match at each time. This also follows changes in
// dominance without assuming that any physical mode glides between peaks.
function localError(a:PeakFrame,b:PeakFrame,resolution:number){
  // Allow half a resolution cell plus a little pitch-dependent stretch.
  const distance=(x:number,y:number)=>{
    const tolerance=.5*resolution+x*.003;
    return unit((Math.abs(x-y)-tolerance)/(resolution+x*.005));
  };
  let cost=0,weight=0;
  const used=new Set<Peak>();
  for(const x of a.peaks){
    let best=1,match:Peak|undefined;
    for(const y of b.peaks){
      if(used.has(y))continue;
      const d=distance(x.hz,y.hz);
      const magnitude=Math.abs(Math.sqrt(x.share)-Math.sqrt(y.share))/Math.sqrt(Math.max(x.share,y.share));
      const shapeBase=.7*magnitude+.3*unit(Math.abs(x.prominenceDb-y.prominenceDb)/18);
      const width=x.bandwidthHz&&y.bandwidthHz
        ? unit(Math.abs(x.bandwidthHz-y.bandwidthHz)/Math.max(2*resolution,x.bandwidthHz))
        : null;
      const shape=width===null?shapeBase:.85*shapeBase+.15*width;
      const e=d+(1-d)*shape;
      if(e<best){best=e;match=y;}
    }
    if(match)used.add(match);
    cost+=x.confidence*best;
    weight+=x.confidence;
  }
  for(const x of a.dips){
    let best=1;
    for(const y of b.dips){
      const d=distance(x.hz,y.hz);
      best=Math.min(best,d+(1-d)*unit(Math.abs(x.depthDb-y.depthDb)/18));
    }
    cost+=x.confidence*best;
    weight+=x.confidence;
  }
  const local=weight?cost/weight:0;
  const winner=distance(a.peakHz,b.peakHz);
  const level=unit(Math.abs(a.levelDb-b.levelDb)/10);
  return Math.max(level,.65*local+.35*winner);
}

export function compareRing(ref:Profile,take:Profile) {
  const rows:RingComparison=[];
  for(const [band] of bands){
    const first=ref[band],second=take[band];
    if(!first||!second)continue;
    const {frames:target,...a}=first,{frames:trial,...b}=second;
    const texture=.5*Math.min(1,Math.abs(a.flatnessDb-b.flatnessDb)/20)
      +.5*Math.min(1,Math.abs(a.overlap-b.overlap)/.35);
    const windows:Comparison[]=[];
    let cost=0,weight=0;
    for(const x of target){
      const confidence=x.peaks[0]?.confidence??0;
      if(confidence<=0)continue;
      const {startMs,endMs}=x;
      const y=trial.find(f=>f.startMs===startMs)??null;
      const error=y?localError(x,y,1000/(endMs-startMs)):1;
      windows.push({startMs,endMs,a:x,b:y,error});
      cost+=confidence*error;
      weight+=confidence;
    }
    const peakError=weight?cost/weight:null;
    const mix=.65*unit(weight/Math.max(1,windows.length));
    const error=(1-mix)*texture+mix*(peakError??0);
    rows.push({band,a,b,error,peakError,windows});
  }
  return rows;
}
