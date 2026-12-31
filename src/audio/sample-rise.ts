import type { Contour } from '../core/contour';

// A light touch couples a small part of the vibrating sample before the
// string opens. All levels multiply the oscillator. No separate noise source,
// per-note analysis, sample displacement or stored audio is required.
const smooth=(t:number)=>t<=0?0:t>=1?1:t*t*(3-2*t);
export class SampleRise {
  private readonly grip:number;
  private readonly knee:number;
  private readonly fast:number;
  private readonly slow:number;
  private body=0;
  private low=0;
  private readonly press:number;
  private readonly rise:number;
  private readonly shoulder:number;
  private readonly open:number;
  private readonly depth:number;
  private readonly width:number;
  private readonly full:number;
  readonly end:number;
  constructor(rate:number,s:Contour){
    this.press=(s.samplePress??0)*rate/1000;
    this.rise=Math.max(1,(s.sampleRise??0)*rate/1000);
    this.shoulder=(s.sampleShoulder??20)*.01;
    this.open=Math.max(1,(s.sampleOpen??2)*rate/1000);
    this.full=this.press+this.rise+this.open;
    this.grip=(s.sampleGrip??0)*.01;
    this.knee=(s.sampleKnee??55)*.01;
    this.depth=this.grip?(s.sampleSettle??0):0;
    this.width=(s.sampleSettleWidth??5)*rate/1000;
    this.end=this.depth?Math.max(this.full,this.press+this.rise+this.width):this.full;
    this.fast=1-Math.exp(-12/this.rise);
    this.slow=1-Math.exp(-4/this.rise);
  }
  // A second touch of the string after the first release can soften
  // the rebound. The gain and slope return smoothly to the original
  // signal. Use this same gain in the matcher and in both audio paths.
  settling(frame:number){
    const t=(frame-this.press-this.rise)/this.width;
    if(!this.depth||t<=0||t>=1)return 1;
    return 10**(this.depth*.05*smooth(4*t)*(1-smooth(2*t-1)));
  }
  // While the string is held, retain its oscillation through two
  // damped modes. Their time constants follow the contact duration.
  // Clear the damping before opening the full sample. No look-ahead
  // or per-note level detector, so changing velocity still scales it.
  process(input:number,frame:number){
    if(frame>=this.end)return input;
    if(frame>=this.full)return input*this.settling(frame);
    if(!this.grip)return input*this.gain(frame);
    this.body+=this.fast*(input-this.body);
    this.low+=this.slow*(this.body-this.low);
    const age=frame-this.press, u=age/this.rise;
    const touch=smooth(u/.065),clear=smooth((u-this.knee)/.10);
    const open=smooth((age-this.rise)/this.open);
    const floor=this.press>0?.009:0;
    const held=floor+(this.grip*this.shoulder-floor)*touch;
    const level=held+(this.shoulder-held)*clear;
    const contact=this.body-this.low;
    const muted=level*(contact+(input-contact)*clear);
    const output=muted+(input-muted)*open;
    return this.depth?output*this.settling(frame):output;
  }
  gain(frame:number){
    if(frame>=this.full)return 1;
    const floor=this.press>0 ? .009 : 0;
    if(frame<this.press){
      const x=frame/this.press;
      return floor*x*(2-x);
    }
    const age=frame-this.press;
    if(age<this.rise)return floor+(this.shoulder-floor)*age/this.rise;
    const x=(age-this.rise)/this.open;
    return this.shoulder+(1-this.shoulder)*x*x*(3-2*x);
  }
}
