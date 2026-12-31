import type { Contour } from '../core/contour';

const ease=(t:number)=>t<=0?0:t>=1?1:t*t*(3-2*t);

// A little string motion can escape even during the very light first
// contact. Tap the same sampled voice, favouring fast motion. Both ends
// of the tap reach zero smoothly before the pressure ramp takes over.
export class ContactLeak {
  private low=0;
  private readonly speed:number;
  private readonly gain:number;
  private readonly unit:number;
  readonly end:number;
  constructor(rate:number,s:Contour){
    this.unit=rate/1000;
    this.end=(s.samplePress??0)*this.unit;
    const hz=Math.min(.3*rate,Math.max(1800,19000/Math.max(1,s.sampleRise??0)));
    this.speed=1-Math.exp(-2*Math.PI*hz/rate);
    this.gain=(s.sampleLeak??0)*.01;
  }
  process(x:number,n:number){
    if(n>=this.end)return 0;
    this.low+=this.speed*(x-this.low);
    return this.gain*ease(n/(2*this.unit))*ease((this.end-n)/(.65*this.unit))*(x-.88*this.low);
  }
}
