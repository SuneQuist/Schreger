import type { Contour } from '../core/contour';

// Restore some of the sampled voice's original share before a single
// first-order shelf handles residual loss. The shelf is warm at the end of
// the protected strike. Both handovers are smooth and retire on long notes.
export class LayerMotion {
  private high=0;
  private previous=0;
  private readonly feedback:number;
  private readonly input:number;
  private readonly ms:number;
  private readonly body:number[];
  private readonly tail:number[];
  private readonly end:number;
  static create(rate:number,layer:'sample'|'model',c:Contour){
    if(c.autoBody||c.autoTail)return new LayerMotion(rate,layer,c);
  }
  private constructor(rate:number,layer:'sample'|'model',c:Contour){
    const w=Math.tan(Math.PI*Math.min(.3,1000/rate));
    this.input=1/(1+w);
    this.feedback=(1-w)*this.input;
    this.ms=1000/rate;
    this.end=.32*rate;
    const gain=(db:number)=>{
      const balance=Math.min(.85,.28*db);
      // A parallel shelf can lift the largest post-strike peak, moving
      // every peak-relative onset threshold. Reserve part of the gain for
      // headroom on both layers, without touching the initial strike.
      const headroom=Math.min(.85,.25*db);
      const volume=10**(((layer==='sample'?.65:-.55)*balance-headroom)/20);
      const shelf=10**(Math.max(0,db-balance)/20);
      return [volume-1,volume*(shelf-1)];
    };
    this.body=gain(c.autoBody||0);
    this.tail=gain(c.autoTail||0);
  }
  process(x:number,frame:number){
    if(frame>=this.end)return x;
    this.high=this.feedback*this.high+this.input*(x-this.previous);
    this.previous=x;
    const ms=frame*this.ms;
    if(ms<=12)return x;
    const u=ms<23?(ms-12)/11:ms>210?(320-ms)/110:1;
    const f=Math.min(1,Math.max(0,(ms-68)/55));
    const a=this.body[0]*x+this.body[1]*this.high,b=this.tail[0]*x+this.tail[1]*this.high;
    return x+(a+(b-a)*f*f*(3-2*f))*u*u*(3-2*u);
  }
}
