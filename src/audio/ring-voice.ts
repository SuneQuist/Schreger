import type { Contour } from '../core/contour';
import { Band } from './note-detail';

const smooth=(t:number)=>t<=0?0:t>=1?1:t*t*(3-2*t);

// Driven only by the upper partials of the played voice. Slow beating
// adds sidebands between its modes. A band-limited irregular component
// spreads them. Silent voices contribute no independent noise.
// Each oscillator has its own state. Identical stereo inputs stay coherent.
export class RingVoice {
  private centre?:Band;
  private later?:Band;
  private maximum=0;
  private fade=0;
  private change=0;
  private changeStep=0;
  private oldPower=0;
  private newPower=0;
  private exchange=0;
  private left?:Band;
  private right?:Band;
  private wide?:Band;
  private upper?:Band;
  private drift?:Band;
  private shimmer?:Band;
  private wet=0;
  private readonly motionMix:number;
  private readonly sideMix:number;
  private readonly depth:number;
  private readonly speed:number;
  private readonly lift:number;
  private readonly shoulders:number;
  private readonly amount:number;
  private readonly step:number;
  private readonly cos:number;
  private readonly sin:number;
  private readonly pole:number;
  private readonly norm:number;
  private rng=0x9e3779b9;
  private x=1; private y=0;
  private noise=0; private slow=0;
  private onset=0; private spread=0;
  static create(rate:number, root:number, s:Contour, offset=0) {
    if(!s.ringFocus&&(!s.ringSpread||s.ringMotion===0&&s.ringSidebands===0))return;
    return new RingVoice(rate,root,s,offset);
  }
  private constructor(private rate:number,root:number,s:Contour,private offset:number) {
    this.step=1/(rate*.04);
    this.amount=(s.ringSpread??0)*.006;
    this.motionMix=(s.ringMotion??100)/100;
    this.sideMix=(s.ringSidebands??100)/100;
    this.speed=2*Math.PI*.04*Math.max(6,Math.min(17,root/7.5));
    this.depth=Math.min(.21,this.amount*.42);
    if(this.amount&&this.motionMix&&rate>=20000) {
      this.drift=new Band(rate,3150,7);
      this.shimmer=new Band(rate,6500,4.2);
    }
    const gain=s.ringFocus??0;
    this.lift=10**(gain/20)-1;
    this.shoulders=10**(-gain*.5/20)-1;
    const f=root*(s.ringRatio??16);
    if(gain&&f>=40&&f<rate*.46){
      // Emphasize the selected group relative to adjacent groups.
      this.centre=new Band(rate,f,12);
      const next=root*(s.lateRingRatio??40),db=s.lateRingGain??0;
      // Use a single damped mode of the played voice. Nothing is excited
      // unless the new partial is present. Ignore unsafe transpositions.
      if(db>0&&gain>0&&next>=240&&next<rate*.42&&Math.abs(next-f)>Math.max(145,f/9)){
        const width=Math.min(next*.12,Math.max(70,Math.min(180,root)));
        this.later=new Band(rate,next,Math.sin(2*Math.PI*next/rate)/(2*Math.tan(Math.PI*width/rate)));
        this.maximum=10**(db*.05)-1;
        this.exchange=1-Math.exp(-1/(.012*rate));
      }
      this.left=new Band(rate,f/1.125,8);
      if(f*1.125<rate*.46)this.right=new Band(rate,f*1.125,8);
    }
    const w=2*Math.PI*Math.min(180,root*.5)/rate;
    this.cos=Math.cos(w); this.sin=Math.sin(w);
    const bandwidth=Math.min(900,Math.max(120,root*4));
    this.pole=1-Math.exp(-2*Math.PI*bandwidth/rate);
    // Unit RMS for two cascaded one-poles on uniform, zero-mean input.
    const r=1-this.pole;
    this.norm=Math.sqrt(3*(1+r)**3/(this.pole*(1+r*r)));
    if(this.amount&&this.sideMix&&rate>=12000){
      const hz=Math.min(rate*.30,6900);
      this.wide=new Band(rate,hz,.65);
      this.upper=new Band(rate,hz,.65);
    }
  }
  process(input:number, frame:number) {
    if(!(frame&15)){
      const age=(frame+this.offset)*this.step;
      // Leave both first-contact windows alone. Gradually let the ring
      // develop before the sustained portion of the note takes over.
      if(this.drift&&this.shimmer){
        // Two moving all-pass sections. Each rotates a different group
        // of partials without adding a separate oscillator to the audio.
        const m=this.depth*Math.sin(age*this.speed);
        this.drift.tune(this.rate,3150*(1+m),7);
        this.shimmer.tune(this.rate,6500*(1-1.3*m),4.2);
        this.wet=this.motionMix*Math.min(1,this.amount*3)*smooth((age-1.6)/.75);
      }
      if(this.later){
        // Estimate on the previous control interval. Limit the *added*
        // amplitude by the departing mode, including on another note.
        this.fade=smooth((age-2.75)/1.5)*(1-smooth((age-5.5)/3));
        const next=this.fade*Math.min(this.maximum,.95*Math.sqrt(this.oldPower/(this.newPower+1e-14)));
        this.changeStep=(next-this.change)/16;
      }
      this.onset=smooth((age-.4)/.85);
      this.spread=this.sideMix*this.amount*this.onset*(.55+.45*smooth((age-1)/2));
    }
    let y=input;
    if(this.centre) {
      const centre=this.centre.process(input);
      const side=this.left!.process(input)+(this.right?.process(input)??0);
      y+=this.onset*(this.lift*centre+this.shoulders*side);
      if(this.later){
        const next=this.later.process(input);
        this.oldPower+=this.exchange*(centre*centre-this.oldPower);
        this.newPower+=this.exchange*(next*next-this.newPower);
        this.change+=this.changeStep;
        y+=this.change*next;
      }
    }
    if(this.wide){
      const band=this.upper!.process(this.wide.process(y));
      let state=this.rng;
      state^=state<<13;state^=state>>>17;state^=state<<5;
      this.rng=state;
      this.noise+=this.pole*(state/2147483648-this.noise);
      this.slow+=this.pole*(this.noise-this.slow);
      const x=this.x;
      this.x=this.cos*x-this.sin*this.y;
      this.y=this.sin*x+this.cos*this.y;
      const modulation=.8*this.y+.82*Math.max(-2.5,Math.min(2.5,this.slow*this.norm));
      y+=this.spread*band*modulation;
    }
    if(this.drift&&this.shimmer){
      const a=y-2*this.drift.process(y);
      const b=a-2*this.shimmer.process(a);
      y+=this.wet*(b-y);
    }
    return y;
  }
}
