import type { Contour } from '../core/contour';

const smooth=(x:number)=>x<=0?0:x>=1?1:x*x*(3-2*x);
const block=8;

// A damped resonator in trapezoidal state-variable form. The two outputs
// are displacement and velocity / natural frequency. Pole locations stay
// fixed. Only the mix of the outputs moves, interpolated at audio rate.
class Motion {
  private readonly a:number;
  private readonly b:number;
  private readonly c:number;
  private v=0; private x=0;
  private position=0; private speed=0;
  private dp=0; private ds=0;
  // An optional one-pole all-pass rotates the band-pass output by
  // -90 degrees at its center. Both paths reject DC. Using displacement
  // alone as the quadrature output would leak bass into a treble pulse.
  private q=0; private dq=0; private history=0;
  private readonly ap:number;
  constructor(g:number,private readonly damping:number,private readonly rotate=false) {
    this.ap=rotate?(1-g)/(1+g):0;
    this.a=1/(1+g*(g+damping));
    this.b=g*this.a;
    this.c=g*this.b;
  }
  set(p:number,s:number,frames:number) {
    if(!frames) {
      this.position=p; this.speed=s;
    } else {
      this.dp=(p-this.position)/frames; this.ds=(s-this.speed)/frames;
    }
  }
  setBand(db:number,angle:number,frames:number) {
    const gain=10**(db/20);
    const d=this.damping;
    if(!this.rotate) {
      this.set(0,d*(gain-1),frames);
      return;
    }
    const q=-d*gain*Math.sin(angle);
    if(frames)this.dq=(q-this.q)/frames;
    else this.q=q;
    this.set(0,d*(gain*Math.cos(angle)-1),frames);
  }
  process(input:number) {
    const err=input-this.x;
    const v=this.a*this.v+this.b*err;
    const x=this.x+this.b*this.v+this.c*err;
    this.v=2*v-this.v; this.x=2*x-this.x;
    let change=x*this.position+v*this.speed;
    if(this.rotate) {
      const lag=this.history-this.ap*v;
      this.history=v+this.ap*lag;
      change+=this.q*lag;
      this.q+=this.dq;
    }
    this.position+=this.dp; this.speed+=this.ds;
    return change;
  }
}

// All times are relative to the written strike, including on delayed
// courses. Compensate in dB after the accent. The realized energy ratio
// depends on the input spectrum, so the matcher checks the rendered take.
class Accent {
  private readonly start:number;
  private readonly rise:number;
  private readonly end:number;
  private readonly fall:number;
  private readonly release:number;
  private readonly tail:number;
  private readonly comp:number;
  private readonly angle:number;
  private readonly gain:number;
  private readonly legacy:boolean;
  constructor(s:Contour,key:'mid'|'air'){
    const start=s[key+'Onset']??1.5,rise=s[key+'Rise']??1.2;
    const hold=s[key+'Hold']??2.8,fall=s[key+'Fall']??1.5;
    this.comp=(s[key+'Comp']??10)*.01;
    this.gain=s[key+'Pulse']??0;
    this.angle=(s[key+'Angle']??0)*Math.PI/180;
    const returnMs=s[key+'Return']??18;
    this.legacy=returnMs===18&&start===1.5&&rise===1.2&&hold===2.8&&fall===1.5&&this.comp===.1;
    // Keep at least 4 ms to return smoothly to dry for extreme sums.
    const scale=Math.min(1,(36-start)/(rise+hold+fall));
    this.start=start/40;
    this.rise=rise*scale/40;
    this.end=this.start+(rise+hold)*scale/40;
    this.fall=fall*scale/40;
    this.release=Math.max(returnMs/40,this.end+this.fall);
    this.tail=Math.min(.2,1-this.release);
  }
  update(filter:Motion,t:number,front:number,frames:number) {
    const up=this.legacy?smooth((t-.0375)/.03):smooth((t-this.start)/this.rise);
    const down=this.legacy?smooth((t-.1375)/.0375):smooth((t-this.end)/this.fall);
    const release=this.legacy?smooth((t-.45)/.2):smooth((t-this.release)/this.tail);
    const shape=up-(1+this.comp)*down+this.comp*release;
    filter.setBand(front+shape*this.gain,(up-down)*this.angle,frames);
  }
}

// A second, smooth energy lobe with independent recovery. Width includes
// both ramps. A wide lobe near the beginning contracts symmetrically rather
// than introducing an instantaneous level jump at the first audio sample.
class Development {
  private readonly start:number;
  private readonly width:number;
  private readonly recover:number;
  private readonly ramp:number;
  private readonly lift:number;
  private readonly tail:number;
  private gain=1;
  private increment=0;
  constructor(s:Contour) {
    const centre=s.strikeTime??13.5;
    this.width=Math.min(s.strikeWidth??6,2*centre);
    this.start=centre-this.width/2;
    this.recover=s.recoveryTime??24;
    this.ramp=Math.min(3,(40-this.recover)/3);
    this.lift=s.strikeLift??0;
    this.tail=s.recovery??0;
  }
  update(ms:number,frames:number) {
    const t=(ms-this.start)/this.width;
    const second=smooth(4*t)*smooth(4*(1-t));
    if(this.lift||this.tail){
      const late=smooth((ms-this.recover)/this.ramp)*smooth((40-ms)/this.ramp);
      // A late second strike can overlap the recovery. Cap their combined
      // full-band change at the permitted range of one stage.
      const level=Math.max(-6,Math.min(6,second*this.lift+late*this.tail));
      const target=10**(level/20);
      if(frames)this.increment=(target-this.gain)/frames;
      else this.gain=target;
    }
    return second;
  }
  apply(x:number) {
    const y=x*this.gain;
    this.gain+=this.increment;
    return y;
  }
}

// A per-voice parallel correction. No delay line or future audio. The phase
// settings specify equivalent time at the target partials, not a resampling
// offset. Away from the target frequencies this can also affect amplitude.
export class AttackShape {
  private readonly second?:Development;
  private readonly mid?:Motion;
  private readonly air?:Motion;
  private readonly midAccent?:Accent;
  private readonly airAccent?:Accent;
  private readonly low?:Motion;
  private readonly early?:Motion;
  private readonly h1?:Motion;
  private readonly h2?:Motion;
  private readonly step:number;
  private readonly cycles:number;
  private readonly lead:number;
  private readonly mix:number;
  private readonly startAngle:number;
  private readonly release?:Motion;
  private readonly bodyAngle:number;
  private readonly stop:number;
  private readonly strikeFrames:number;
  static create(rate:number,rootHz:number,s:Contour,offsetFrames=0) {
    if(!(s.lowStart||s.lowBody||s.midFront||s.airFront||s.midPulse||s.airPulse||s.midAngle||s.airAngle||s.lowPunch||s.lowAngle||
         s.strikeLift||s.recovery||s.midSecond||s.airSecond))return;
    return new AttackShape(rate,rootHz,s,offsetFrames);
  }
  private constructor(rate:number,root:number,private readonly s:Contour,private readonly offset:number) {
    // One unit is the existing attack interval. Use the same time base on
    // delayed courses, without advancing samples or changing their delays.
    this.step=1/(rate*.04);
    this.strikeFrames=Math.ceil(1/this.step)-offset;
    this.stop=s.lowBody?Math.ceil(6/this.step)-offset:this.strikeFrames;
    const g=(hz:number)=>Math.tan(Math.PI*hz/rate);
    if(s.strikeLift||s.recovery||s.midSecond||s.airSecond)this.second=new Development(s);
    if((s.midFront||s.midPulse||s.midAngle||s.midSecond)&&3200<rate*.46){
      this.mid=new Motion(g(3200),1,!!s.midAngle);
      this.midAccent=new Accent(s,'mid');
    }
    if((s.airFront||s.airPulse||s.airAngle||s.airSecond)&&9000<rate*.46){
      this.air=new Motion(g(9000),1.25,!!s.airAngle);
      this.airAccent=new Accent(s,'air');
    }
    // Keep the correction in the low register. Cap the requested phase
    // excursion at a fifth of a cycle of H2 to avoid wrapping on high keys.
    const hz=Math.max(15,Math.min(250,root));
    this.cycles=.04*hz;
    // One broad low band follows the register and covers the first
    // few partials. It has its own gain and phase, independent of lead.
    if(s.lowPunch||s.lowAngle)
      this.low=new Motion(g(Math.max(80,Math.min(300,1.7*hz))),1.6,!!s.lowAngle);
    const phase=Math.PI*2*Math.min(hz/1000,.1);
    // Zero retains the original RC39 lead and onset envelope. At full
    // blend the same knob scales a causal pulse rather than a time shift.
    this.mix=(s.contactShape??0)*.01;
    this.startAngle=2*phase*(s.lowStart??0)*(1-this.mix);
    this.lead=Math.min(1,hz*.01)*(s.lowStart??0)*this.mix;
    this.bodyAngle=phase*(s.lowBody??0);
    const base=g(hz);
    if(this.startAngle)this.early=new Motion(4*base,.5);
    if(this.lead)this.release=new Motion(3.25*base,.45);
    if(this.lead||s.lowBody)this.h1=new Motion(base,.5);
    if(s.lowBody)this.h2=new Motion(2*base,.25);
    if(offset)this.update(offset*this.step,0);
  }
  private update(t:number,frames:number) {
    if(t<=1+block*this.step) {
      const pulse=this.second?.update(t*40,frames)??0;
      if(this.mid||this.air) {
        // Cross from lift to cut around the midpoint. The second lobe
        // is weaker. The existing presence knob can trim the total.
        const early=smooth((t-.075)/.15)-1.5*smooth((t-.4)/.25);
        const late=smooth((t-.195)/.06)-1.5*smooth((t-.425)/.225);
        const level=(1-this.mix)*early+this.mix*late+.5*smooth((t-.8)/.2);
        if(this.mid)this.midAccent!.update(this.mid,t,level*(this.s.midFront??0)+pulse*(this.s.midSecond??0),frames);
        if(this.air)this.airAccent!.update(this.air,t,level*(this.s.airFront??0)+pulse*(this.s.airSecond??0),frames);
      }
      if(this.low){
        const ms=t*40-(this.s.lowPulseTime??0);
        const attack=smooth((ms-1)/2)-smooth((ms-9)/6);
        const recovery=smooth((ms-9)/6)-smooth((ms-21)/8);
        this.low.setBand((attack-.25*recovery)*(this.s.lowPunch??0),
          attack*(this.s.lowAngle??0)*Math.PI/180,frames);
      }
      if(this.early) {
        // Project the release over a fraction of a cycle, then let the
        // smaller residual phase relax over the rest of the attack.
        const cycles=t*this.cycles;
        const released=smooth(8*(cycles-.25));
        // Start near H2. Move the unity-gain point toward H1 as the
        // string takes over, so the fundamental keeps its early rise.
        const centre=2-.75*released;
        const angle=this.startAngle*centre*.5*smooth(4*cycles)*
          (1-released*(.75+.25*smooth(t)));
        const a=Math.cos(angle)-1,b=Math.sin(angle),r=centre/4;
        this.early.set(a*(1-r*r)-b*.5*r,b*(1-r*r)/r+a*.5,frames);
      }
      if(this.release&&this.h1) {
        // A brief velocity pulse at release leads the lower partials.
        // Hand off to the slower fundamental instead of reversing the
        // motion of the same resonator as contact ends. Both fades use
        // fractions of a period and finish within the attack on low keys.
        const cycles=t*this.cycles;
        const lead=this.lead*(1-smooth(4*t-3));
        // Shorten or extend contact while the fundamental keeps its
        // own clock. Restrict changes to one eighth of a period.
        const shift=Math.max(-.125,Math.min(.125,(this.s.lowPulseTime??0)*this.cycles/40));
        const contact=lead*smooth(8*cycles)*(1-smooth(8*(cycles-.25-shift)));
        const ring=lead*smooth(4*cycles)*(1-smooth((cycles-.375)/.875));
        this.release.set(-.75*contact,2*contact,frames);
        this.h1.set(-.5*ring,.9*ring,frames);
      }
    }
    if(this.h1&&this.h2&&t>=1) {
      const sway=smooth(t-1)*(1-smooth((t-2)/2))-.4*smooth(t-4)*(1-smooth(t-5));
      const angle=this.bodyAngle*sway;
      const a=Math.cos(angle),b=Math.sin(angle);
      // Fit both rotations simultaneously to avoid one resonator damping
      // its neighbour. In units of the root angular frequency the common
      // denominator is D=(s²+d*s+1)(s²+d*s+4). Interpolate the real cubic
      // numerator at s=j,2j with values D(s)*(exp(s*angle)-1), then split
      // into the two resonator outputs. Both partials have unity gain at
      // the design frequencies with the envelope held still.
      const d=.5;
      const r1=-d*d*(a-1)-3*d*b,i1=3*d*(a-1)-d*d*b;
      const r2=8*d*d*b*b+12*d*a*b,i2=12*d*b*b-8*d*d*a*b;
      const c=(r1-r2)/3,e=(i1-i2/2)/3,u=c-d*e;
      const p=(r1+c-u)/3,v=(i1-d*u)/3;
      this.h1.set(p,v,frames);
      this.h2.set((u-p)/4,(e-v)/2,frames);
    }
  }
  process(input:number,frame:number) {
    if(frame>=this.stop)return input;
    if((frame&(block-1))===0)this.update((frame+this.offset+block)*this.step,block);
    let y=input;
    if(frame<this.strikeFrames) {
      if(this.mid)y+=this.mid.process(input);
      if(this.air)y+=this.air.process(input);
      if(this.low)y+=this.low.process(input);
      if(this.early)y+=this.early.process(input);
      if(this.release)y+=this.release.process(input);
    }
    if(this.h1&&this.h2)y+=this.h1.process(input)+this.h2.process(input);
    else if(this.h1)y+=this.h1.process(input);
    if(this.second&&frame<this.strikeFrames)y=this.second.apply(y);
    return y;
  }
}
