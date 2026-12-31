import type { Contour } from '../core/contour';

// Unity-peak band pass. NoteDetail holds frequency fixed. RingVoice can
// retune it without clearing the previous state.
export class Band {
  private alpha=0;
  private a1=0;
  private a2=0;
  private z1=0;
  private z2=0;
  constructor(rate:number,hz:number,q:number) {
    this.tune(rate,hz,q);
  }
  tune(rate:number,hz:number,q:number) {
    const w=2*Math.PI*hz/rate, a=Math.sin(w)/(2*q);
    this.alpha=a/(1+a);
    this.a1=-2*Math.cos(w)/(1+a);
    this.a2=(1-a)/(1+a);
  }
  process(x:number) {
    const feed=this.alpha*x;
    const y=feed+this.z1;
    this.z1=this.z2-this.a1*y;
    this.z2=-feed-this.a2*y;
    return y;
  }
}
function smooth(x:number) {return x<=0?0:x>=1?1:x*x*(3-2*x);}
function change(db:number) {return 10**(db/20)-1;}

// A separate instance per sample oscillator voice or physical string. No
// look-ahead, block-sized scratch space, convolution or channel-wide inserts.
export class NoteDetail {
  private readonly body?:Band;
  private readonly presence?:Band;
  private readonly bright?:Band;
  private readonly first?:Band;
  private readonly second?:Band;
  private readonly perMs:number;
  private readonly handover:number;
  private readonly settle:number;
  private readonly s:Contour;
  private bodyGain=0;
  private presenceGain=0;
  private brightGain=0;
  private impactGain=0;
  private firstGain=0;
  private secondGain=0;
  static create(rate:number,root:number,s:Contour) {
    if(!(s.h2Body||s.h2Late||s.impactTrim||s.impactAir||s.attackPresence||s.ridgeGain||s.peakGain))return;
    return new NoteDetail(rate,root,s);
  }
  private constructor(rate:number,root:number,s:Contour) {
    this.s=s;
    this.perMs=1000/rate;
    this.handover=s.h2Time??160;
    // After both smooth ramps have reached 1, keep filtering but reuse
    // their gains. Include a full control interval beyond the last point.
    this.settle=Math.ceil(Math.max(75,this.handover*1.25)/(16*this.perMs))*16+16;
    const band=(hz:number,q:number)=>hz>=20&&hz<rate*.46?new Band(rate,hz,q):undefined;
    if(s.h2Body||s.h2Late)this.body=band(root*2,3);
    if(s.attackPresence)this.presence=band(3200,1.35);
    if(s.impactAir)this.bright=band(8500,.85);
    if(s.ridgeGain)this.first=band(root*(s.ridgeRatio??16),18);
    if(s.peakGain)this.second=band(root*(s.peakRatio??20),18);
  }
  process(x:number,frame:number) {
    if((frame&15)===0&&frame<=this.settle) {
      const ms=frame*this.perMs, s=this.s;
      if(this.body) {
        const late=smooth((ms/this.handover-.75)*2);
        this.bodyGain=change(smooth((ms-20)/55)*((s.h2Body??0)*(1-late)+(s.h2Late??0)*late));
      }
      if(ms<=45) {
        const first=1-smooth((ms-3)/10);
        this.impactGain=change(first*(s.impactTrim??0));
        if(this.bright)this.brightGain=change(first*(s.impactAir??0));
        if(this.presence)this.presenceGain=change(smooth((ms-4)/10)*(1-smooth((ms-20)/16))*(s.attackPresence??0));
      }
      if(this.first||this.second) {
        const sustain=smooth((ms-20)/55);
        this.firstGain=change(sustain*(s.ridgeGain??0));
        this.secondGain=change(sustain*(s.peakGain??0));
      }
    }
    let y=x;
    if(this.body)y+=this.bodyGain*this.body.process(x);
    if(this.presence&&this.presenceGain)y+=this.presenceGain*this.presence.process(x);
    if(this.bright&&this.brightGain)y+=this.brightGain*this.bright.process(x);
    if(this.first)y+=this.firstGain*this.first.process(x);
    if(this.second)y+=this.secondGain*this.second.process(x);
    return y*(1+this.impactGain);
  }
}
