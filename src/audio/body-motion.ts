import type { Contour } from '../core/contour';

const amplitude=(db:number)=>10**(db/20);
function fade(t:number){return t<=0?0:t>=1?1:t*t*(3-2*t);}

// A parallel band-pass adds only a fraction of what is already sounding.
// Fixed coefficients, private delay cells and linear amplitude interpolation
// avoid per-frame allocation or transcendental functions in the worklet.
class Band {
  private readonly b:number;
  private readonly a1:number;
  private readonly a2:number;
  private readonly early:number;
  private readonly change:number;
  private z1=0;
  private z2=0;
  constructor(rate:number,hz:number,width:number,body:number,tail:number){
    const norm=1/(1+Math.tan(Math.PI*width/rate));
    this.b=1-norm;
    this.a1=-2*norm*Math.cos(2*Math.PI*hz/rate);
    this.a2=2*norm-1;
    this.early=amplitude(body)-1;
    this.change=amplitude(tail)-1-this.early;
  }
  add(data:Float64Array,dry:Float64Array,phase:Float64Array,count:number){
    const {b,a1,a2,early,change}=this;
    let {z1,z2}=this;
    for(let i=0;i<count;i++){
      const x=dry[i], y=b*x+z1;
      z1=z2-a1*y;
      z2=-b*x-a2*y;
      data[i]+=y*(early+phase[i]*change);
    }
    this.z1=z1;this.z2=z2;
  }
  delta(x:number,t:number){
    const y=this.b*x+this.z1;
    this.z1=this.z2-this.a1*y;
    this.z2=-this.b*x-this.a2*y;
    return y*(this.early+t*this.change);
  }
}

// One instance per channel and voice. The same coefficient recipe is used
// in the offline peak check and on the two paths before their common bus.
export class BodyMotion {
  private readonly bands:Band[]=[];
  private readonly ms:number;
  private readonly start:number;
  private readonly balance:number;
  private readonly change:number;
  private readonly end:number;
  constructor(rate:number,key:number,layer:'sample'|'model',c:Contour){
    this.ms=1000/rate;
    this.start=c.autoStart||13;
    this.end=.314*rate;
    const sign=layer==='sample'?.5:-.5;
    this.balance=amplitude(sign*(c.autoMix||0)-(c.autoTrim||0));
    this.change=amplitude(sign*(c.autoSustainMix||0)-(c.autoTrim||0))-this.balance;
    const root=440*2**((key-69)/12);
    for(let i=2;i<=4;i++){
      const a=c['autoH'+i]||0,end=c['autoEnd'+i]||0;
      // Preserve the model signal and early gain. The existing ramp
      // reaches unity on this one model band, with no extra filter.
      const b=layer==='model'&&c.autoMotion&&c.autoNeutral===i&&end>0?0:end;
      if((a||b)&&i*root<.42*rate)this.bands.push(new Band(rate,i*root,.55*root,a,b));
    }
    if(c.autoBody||c.autoTail){
      const hz=Math.min(2550,.19*rate);
      this.bands.push(new Band(rate,hz,2*hz,c.autoBody||0,c.autoTail||0));
    }
  }
  // Recover one serial span using the original input for every parallel band.
  block(data:Float64Array,dry:Float64Array,phase:Float64Array,from:number,count:number){
    const {ms:dt,start,end,balance,change,bands}=this;
    if(from>=end||!count)return;
    // Retire at the first whole frame at or beyond the scalar cutoff.
    const stop=Math.min(count,Math.ceil(end)-from);
    for(let i=0;i<stop;i++){
      dry[i]=data[i];
      phase[i]=fade(((from+i)*dt-55)/54);
    }
    // Warm up even when the attack is still fully dry.
    for(let i=0;i<bands.length;i++)bands[i].add(data,dry,phase,stop);
    for(let i=0;i<stop;i++){
      const x=dry[i],ms=(from+i)*dt;
      if(ms<=start){data[i]=x;continue}
      const w=ms<start+16?fade((ms-start)/16):fade((314-ms)/80);
      data[i]=x+w*((balance+change*phase[i])*data[i]-x);
    }
  }
  process(x:number,frame:number){
    if(frame>=this.end)return x;
    // Voice time starts after the renderer's 6 ms preroll.
    const ms=frame*this.ms,t=fade((ms-55)/54);
    let value=x;
    for(let i=0;i<this.bands.length;i++)value+=this.bands[i].delta(x,t);
    if(ms<=this.start)return x;
    const w=ms<this.start+16?fade((ms-this.start)/16):fade((314-ms)/80);
    return x+w*((this.balance+this.change*t)*value-x);
  }
}
