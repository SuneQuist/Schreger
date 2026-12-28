import type { PickupSettings, VibrationSettings } from '../core/physical';

// Spatial sensing of the vibrating modes followed by a damped two-pole
// electrical response. Pickup settings are relative except for cable load
// and angle. The coil sees motion at its location, not the summed dry mix.
const sinc = (x:number) => Math.abs(x) < .00001 ? 1 : Math.sin(x)/x;
export class StringCircuit {
  private centre: number;
  private neck: number;
  private blend: number;
  private width: number;
  private spacing: number;
  private gain: number;
  private a: number;
  private b: number;
  private c: number;
  private p=0;
  private q=0;
  readonly pull: number;

  constructor(p: PickupSettings, rate:number, position:number, open:number, fret:number) {
    // Fretting shortens the vibrating section while the coils stay fixed.
    const length = 2 ** (fret/12);
    const side = Math.tanh((open-42)/15);
    const tilt = Math.tan(p.angle*Math.PI/180)*(.011+side*.046);
    const offset = (p.coil==='split'?Math.tanh((open-36)/4)*.009:0)+tilt;
    this.centre = Math.PI*Math.min(.86, length*Math.max(.015,.033+position*.0012+offset));
    this.neck = Math.PI*Math.min(.93, length*(.145+position*.0018+offset));
    this.width = Math.PI*length*(.002+p.width*.00026);
    this.spacing = p.coil==='double' ? .0108*Math.PI*length : 0;
    this.blend = p.blend/100;
    const field = (.32+p.height*.011)**2;
    this.pull = p.magnet*.01*field;
    this.gain = p.volume/100 * (.7+field*.43) * (p.coil==='double'?1.06:1);
    // Relative pickup inductance and cable capacitance set the upper pole.
    // The active buffer isolates the coil from most of the cable.
    const inductance = p.coil==='double'?4.4:p.coil==='split'?3.4:2.5;
    const capacitance = 135 + p.cable*(p.active ? .08 : 1) + 6200*(1-p.tone/100)**2;
    const resonance = 1/(2*Math.PI*Math.sqrt(inductance*capacitance*1e-12));
    const g = Math.tan(Math.PI*Math.min(.37,resonance/rate));
    const k = .48 + 1.21*(1-p.resonance/100)+.58*(1-p.tone/100);
    this.a = 1/(1+g*(g+k));
    this.b = g*this.a;
    this.c = g*this.b;
  }

  weight(n:number) {
    const bridge = Math.sin(n*this.centre)/Math.max(.26,Math.sin(this.centre));
    const neck = Math.sin(n*this.neck)/Math.max(.44,Math.sin(this.neck));
    return ((1-this.blend)*bridge+this.blend*neck)*sinc(n*this.width)*Math.cos(n*this.spacing);
  }
  process(x:number) {
    const input=x-this.q;
    const band=this.a*this.p+this.b*input;
    const low=this.q+this.b*this.p+this.c*input;
    this.p=2*band-this.p;
    this.q=2*low-this.q;
    return low*this.gain;
  }
}

// All courses in a part may trade energy through a damped resonant bridge.
// The state is local to the instrument. A new string cannot add a second
// copy of any existing energy. Each exchange rotates two velocity components
// by an orthogonal transform, leaving the sum of squares invariant.
export class StringBridge {
  private re:number;
  private im:number;
  private x=0;
  private y=0;
  private time=-1;
  constructor(readonly id:string, rate:number, frames:number, v:VibrationSettings) {
    const phase=2*Math.PI*(54*2**(v.body/44))*frames/rate;
    const loss=Math.exp(-22*frames/rate);
    this.re=Math.cos(phase)*loss;
    this.im=Math.sin(phase)*loss;
  }
  connect(clock:number, state:Float64Array, count:number, sin:number, cos:number) {
    if (clock!==this.time) {
      this.time=clock;
      const next=this.re*this.x+this.im*this.y;
      this.y=this.re*this.y-this.im*this.x;
      this.x=next;
    }
    for (let n=0; n<count; n++) {
      const current=state[n];
      state[n]=cos*current+sin*this.y;
      this.y=cos*this.y-sin*current;
    }
  }
}
