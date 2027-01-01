// Experiment X. Offline preview only. A broadband improvement can hide
// cancellation of a strong partial. Measure power on both channels.
import { frameMeter } from './spectrum';
import { type Cost, pickOffset, supported } from './string-support';

type Audio={rate:number;left:Float32Array;right:Float32Array};
type Probe={sample:Audio;model:Audio;start:number;rows:Cost[]};
type Meter=ReturnType<typeof frameMeter>;
function bands(x:Audio,at:number,duration:number,key:number,meter:Meter) {
  const hz=440*2**((key-69)/12), rate=x.rate, n=Math.round(.2*rate);
  const size=2**Math.ceil(Math.log2(n)), scale=1/(size*.375*(n-1));
  if(hz<30||hz*6.5>=rate/2||!Number.isInteger(key))return [];
  const first=Math.round(.1*rate),last=Math.round(duration*rate)-Math.round(.1*rate)-n;
  // Include later body windows on long gates. The final window also
  // checks the return to zero delay, finishing 20 ms before key-up.
  const starts:number[]=[];
  for(let i=first;i<=last;i+=first)starts.push(i);
  starts.push(Math.round(duration*rate)-Math.round(.02*rate)-n);
  return starts.map(start=>{
    const power=meter(x.left,x.right,at+start,n);
    return Array.from({length:6},(_,h)=>{
      let sum=0;
      for(let k=Math.floor((h+.5)*hz*size/rate)+1;k<(h+1.5)*hz*size/rate;k++)sum+=power[k];
      return 10*Math.log10(Math.max(1e-14,sum*scale));
    });
  });
}
function clear(ref:number[][],base:number[][],next:number[][]) {
  if(!ref.length||base.length!==ref.length||next.length!==ref.length)return false;
  for(let i=0;i<ref.length;i++){
    const threshold=Math.max(-60,Math.max(...ref[i])-17);
    let valid=0;
    for(let h=0;h<6;h++){
      const s=ref[i][h],v=base[i][h],x=next[i][h];
      if(!Number.isFinite(s+v+x))return false;
      if(s<=threshold)continue;
      valid++;
      if((x<s-4 && x<v-3)||(x>s+4 && x>v+3))return false;
    }
    if(!valid)return false;
  }
  return true;
}
export function intact(sample:Audio,plain:Audio,next:Audio,start:number,duration:number,key:number) {
  const rate=sample.rate,at=Math.round(rate*start);
  if(!Number.isFinite(duration)||duration<.8||duration>3||!(at>=0)||
    !Number.isInteger(rate)||rate<8000||rate>192000||
    [sample,plain,next].some(x=>x.rate!==rate||Math.min(x.left.length,x.right.length)<at+Math.round(rate*duration)))return false;
  const meter=frameMeter(2**Math.ceil(Math.log2(Math.round(.2*rate))),'readout');
  const read=(x:Audio)=>bands(x,at,duration,key,meter);
  return clear(read(sample),read(plain),read(next));
}
function checkProbe({sample,model,start}:Probe,key:number) {
  const rate=sample.rate,at=Math.round(start*rate),n=Math.round(.9*rate);
  const meter=frameMeter(2**Math.ceil(Math.log2(Math.round(.2*rate))),'readout');
  const ref=bands(sample,at,.9,key,meter);
  const mix=(offset:number)=>{
    const d=Math.round(offset*rate/48000);
    function side(s:Float32Array,m:Float32Array) {
      const out=new Float32Array(n);
      const begin=Math.round(.8*rate), len=Math.round(.08*rate);
      for(let j=0;j<n;j++){
        const t=Math.max(0,Math.min(1,(j-begin)/len)),v=m[at+j],u=j<d?0:m[at+j-d];
        out[j]=s[at+j]+u+(v-u)*t*t*(3-2*t);
      }
      return out;
    }
    return bands({rate,left:side(sample.left,model.left),right:side(sample.right,model.right)},0,.9,key,meter);
  };
  const base=mix(0);
  return (offset:number)=>clear(ref,base,mix(offset));
}
export function cautiousOffset(probes:Probe[],key:number) {
  // Retain RC62's original abstentions and prefer its standard choice.
  const w=pickOffset(probes.map(p=>p.rows));
  if(!w)return 0;
  // RC62 already checks the broadband scores of the other notes.
  // The actual target alone can reject an otherwise valid RC62 proposal.
  // New alternatives must pass the extra check on every probe.
  const target=checkProbe(probes[0],key);
  if(target(w))return w;
  const checks=[target,...probes.slice(1).map(p=>checkProbe(p,key))];
  const ok=(d:number)=>checks.every(f=>f(d));
  const [a,...others]=probes[0].rows;
  for(const x of others.sort((l,r)=>l.cost-r.cost)){
    if(x.offset===w||!supported(x,a)||a.cost-x.cost<.25||a.cross-x.cross<=.025)continue;
    if(!probes.slice(1).every(({rows})=>{
      const y=rows.find(v=>v.offset===x.offset);
      return y&&y.cost<=rows[0].cost+.02&&y.cross<=rows[0].cross+.02&&y.peak<=rows[0].peak+.1;
    }))continue;
    if(ok(x.offset))return x.offset;
  }
  return 0;
}
