import { contactRatios } from '../core/contour';
import { contactWeight } from './contact-return';
import type { MotionReport } from './attack-motion';
import type { Clip,Colour } from './reference';

// Local projections are evaluated against the current synthesizer output.
// No samples are retained in the patch. A real, per-layer render verifies
// the estimate because the mixed result need not obey superposition.
export function returnPlans(a:Clip,b:Clip,r:MotionReport,key:number,open:Set<string>):Colour[]{
  if(!r.fixed||a.rate!==b.rate||r.b.quietMs==null||r.b.mainMs==null||r.a.mainMs==null)return [];
  const {rate}=a,period=rate/(440*2**((key-69)/12));
  if(!Number.isFinite(period)||period<3)return [];
  const {aFrame,bFrame,count}=r.fixed.frames;
  const start=Math.round(r.b.quietMs*rate/1000);
  const taps=contactRatios.flatMap((ratio,i)=>['touchReturn','freeReturn'].flatMap((prefix,k)=>{
    const id=prefix+i,delay=period*ratio;
    return open.has(id)&&delay<rate*(k?.0115:.006)?[{id,delay,late:!!k}]:[];
  }));
  if(!taps.length)return [];
  const frames=(ms:number)=>Math.round(ms*rate/1000);
  const windows=[[aFrame,bFrame,1],[frames(r.a.mainMs),frames(r.b.mainMs),1.25]];
  // A soft crossing can be several milliseconds away from the contact.
  // Limit its contribution when the two lead-in lengths disagree.
  const x=r.a.gates.find(g=>g.percent===5),y=r.b.gates.find(g=>g.percent===5);
  if(x&&y)windows.push([frames(x.onsetMs),frames(y.onsetMs),.1/(1+Math.abs(
    r.a.mainMs-x.onsetMs-r.b.mainMs+y.onsetMs))]);
  const columns=taps.map(()=>[] as number[]),error:number[]=[];
  for(const [i,j,w] of windows){
    if(i<0||j<0||i+count>a.left.length||j+count>b.left.length)continue;
    let aa=0,bb=0;
    for(let n=0;n<count;n++){
      aa+=a.left[i+n]**2+a.right[i+n]**2;
      bb+=b.left[j+n]**2+b.right[j+n]**2;
    }
    if(!aa||!bb)continue;
    const gain=r.polarity*Math.sqrt(w/aa),scale=Math.sqrt(w/bb);
    for(const ch of ['left','right'] as const)for(let n=0;n<count;n++){
      error.push(b[ch][j+n]*scale-a[ch][i+n]*gain);
      const ms=(j+n-start)*1000/rate;
      for(const [k,{delay,late}] of taps.entries()){
        const t=j+n-delay,p=Math.floor(t),u=t-p;
        const v=p<start?0:(1-u)*b[ch][p]+u*(b[ch][p+1]??0);
        columns[k].push(v*scale*contactWeight(ms,late));
      }
    }
  }
  if(!error.length)return [];
  return [.065,.018].map(lambda=>{
    const residual=error.slice(),coef=new Float64Array(taps.length);
    const energy=columns.map(col=>col.reduce((n,x)=>n+x*x,lambda));
    for(let round=0;round<24;round++)for(let k=0;k<taps.length;k++){
      const col=columns[k];
      let dot=lambda*coef[k];
      for(let j=0;j<col.length;j++)dot+=residual[j]*col[j];
      const next=Math.max(-.35,Math.min(.35,coef[k]-dot/energy[k]));
      for(let j=0;j<col.length;j++)residual[j]+=(next-coef[k])*col[j];
      coef[k]=next;
    }
    return Object.fromEntries(taps.map(({id},i)=>[id,Math.round(coef[i]*100)]));
  });
}
