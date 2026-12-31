import type { Excitation, Fingerprint, Resonance } from '../core/fingerprint';

// Each band has two time scales. A peaking filter models the measured
// spectral width. A separately damped, narrow resonator retains a small
// part of an impact's energy. Neither branch generates sound in silence.
class Mode {
  private z1=0; private z2=0;
  private x=0; private y=0;
  private b0:number; private b1:number; private b2:number;
  private a1:number; private a2:number;
  private c:number; private s:number; private feed:number;
  constructor(rate:number,hz:number,m:Resonance,drive:number,headroom:number) {
    const w=2*Math.PI*hz/rate;
    const db=m.db*(1+(drive-1)*m.sensitivity*.01)*(m.db>0?headroom:1);
    const a=10**(db/40), alpha=Math.sin(w)/(2*m.q), scale=1/(1+alpha/a);
    this.b0=(1+alpha*a)*scale;
    this.a1=this.b1=-2*Math.cos(w)*scale;
    this.b2=(1-alpha*a)*scale;
    this.a2=(1-alpha/a)*scale;
    const loss=Math.exp(-1000/(rate*m.decay));
    this.c=Math.cos(w)*loss; this.s=Math.sin(w)*loss;
    this.feed=2*(1-loss)*.32*(a*a-1);
  }
  // Same recurrence as process(). Keep the section's history local until
  // the block ends. Never round a section to Float32 before the next one.
  processBlock(data:Float64Array,count:number){
    const {b0,b1,b2,a1,a2,c,s,feed}=this;
    let {x,y,z1,z2}=this;
    for(let i=0;i<count;i++){
      const v=data[i];
      const eq=b0*v+z1;
      z1=b1*v-a1*eq+z2;
      z2=b2*v-a2*eq;
      const next=c*x-s*y+feed*v;
      y=s*x+c*y;
      x=next;
      data[i]=eq+next;
    }
    this.x=x;this.y=y;this.z1=z1;this.z2=z2;
  }
  process(v:number) {
    const eq=this.b0*v+this.z1;
    this.z1=this.b1*v-this.a1*eq+this.z2;
    this.z2=this.b2*v-this.a2*eq;
    const next=this.c*this.x-this.s*this.y+this.feed*v;
    this.y=this.s*this.x+this.c*this.y;
    this.x=next;
    return eq+next;
  }
}
export class ResonanceVoice {
  private modes:Mode[]=[];
  private amount:number;
  constructor(rate:number,key:number,velocity:number,fp:Fingerprint) {
    this.amount=fp.blend*.01;
    const drive=.45+.72*velocity/127;
    const peaks=fp.modes.reduce((n,m)=>n+Math.max(0,m.db),0);
    const headroom=Math.min(1,32/Math.max(1,peaks));
    for (const m of fp.modes) {
      const hz=m.hz*2**((key-m.key)*m.follow/1200);
      if (m.db && hz<rate*.465 && hz>=18) this.modes.push(new Mode(rate,hz,m,drive,headroom));
    }
  }
  block(data:Float64Array,dry:Float64Array,count:number){
    dry.set(data);
    for(let i=0;i<this.modes.length;i++)this.modes[i].processBlock(data,count);
    for(let i=0;i<count;i++)data[i]=dry[i]+(data[i]-dry[i])*this.amount;
  }
  process(input:number) {
    let v=input;
    for(let i=0;i<this.modes.length;i++) v=this.modes[i].process(v);
    return input+(v-input)*this.amount;
  }
}

// A recorded attack already contains the player's gesture. Use the actual
// sample transient as the forcing signal. Let the original sustain through.
export class SampleContact {
  private age=0;
  private low=0;
  private slip=0;
  private amount:number; private hardness:number; private coupling:number;
  private time:number; private fall:number; private drag:number; private edge:number;
  private settle:number; private end:number;
  constructor(rate:number,velocity:number,s:Excitation) {
    const force=(.3+velocity/127*.7)*(.48+s.pull*.0104);
    this.amount=s.blend*.01;
    this.hardness=(s.stiffness+.42*s.speed-.56*s.width-40)*.014;
    this.coupling=1-Math.exp(-2*Math.PI*(800+22*s.stiffness+12*(100-s.width))/rate);
    this.time=1/(rate*(.00035+.000064*s.grip+.000031*(100-s.speed)));
    this.fall=1/(rate*(.005+.00028*s.residual+.000055*s.grip));
    this.drag=s.friction*.008*force;
    this.edge=.7+force*.44+.28*Math.sin((s.angle-50)*.03);
    this.settle=.8+.16*s.residual*.01;
    this.end=Math.ceil(9/this.fall);
  }
  process(input:number) {
    if (this.age>=this.end) return input;
    this.low+=this.coupling*(input-this.low);
    const high=input-this.low;
    this.slip=this.settle*this.slip+(1-this.settle)*Math.tanh(3*high);
    const t=this.age++;
    const free=1-Math.exp(-t*this.time);
    const lifted=(this.low+high*(1+this.hardness))*this.edge+this.drag*(high-this.slip*.33);
    const attack=(.36+.64*free)*lifted;
    return input+(attack-input)*this.amount*Math.exp(-t*this.fall);
  }
}
