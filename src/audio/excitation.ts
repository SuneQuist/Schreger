import type { Excitation } from '../core/fingerprint';

// The source and the fingertip, striker or air column both yield. Solve
// their relative pressure once at note-on. More pressure flattens a soft
// contact, increasing its area while a hard contact releases more abruptly.
export function excitationLoad(settings:Excitation|undefined, effort:number) {
  if (!settings?.blend) return;
  const blend=settings.blend*.01, grip=settings.grip*.01;
  const stiff=2**((settings.stiffness-50)/43);
  const speed=2**((settings.speed-50)/40);
  const pull=2**((settings.pull-50)/63);
  const angle=(settings.angle-50)*.02;
  const force=effort*pull*(.58+.79*grip)*Math.sqrt(speed);
  const pressure=Math.min(1.7,Math.sqrt(force*stiff/(1+stiff)));
  const area=2**((settings.width-50)/37)*(.72+.42*pressure/stiff);
  const residual=settings.residual*.01, friction=settings.friction*.01;
  const slip=friction*(.34+.66*grip)*pressure;
  const release=Math.max(.22,Math.min(4,(.68+.54*grip+.52*slip)*Math.sqrt(area/stiff)/speed));
  const mix=(ratio:number)=>1+blend*(ratio-1);
  return {
    blend, grip, stiff, pressure, angle, residual, friction, slip,
    width:mix(area), duration:mix(release),
    // A tangential pull spends some work on friction instead of deflection.
    work:mix(Math.min(1.65,Math.sqrt(pull*(.62+.76*grip))*(1-.18*angle*angle)*(.94+.2*pressure))),
    edge:mix(Math.min(2.4,(.58+.74*pressure)*Math.sqrt(stiff*speed)/(1+.24*slip))),
    release
  };
}
export type ExcitationLoad=NonNullable<ReturnType<typeof excitationLoad>>;

// Split a finite impact budget between immediate and distributed work.
// The discrete half sine sums to one, even at a very short contact time.
export class StrikePulse {
  private remaining=0;
  private scale=0;
  private c:number;
  private n:number;
  private prev=0;
  private curr=0;
  private first:number;
  constructor(rate:number,seconds:number,private share:number) {
    this.n=Math.max(2,Math.min(Math.round(rate*.009),Math.round(seconds*rate)));
    const step=Math.PI/(this.n+1);
    this.c=2*Math.cos(step);
    this.first=Math.sin(step);
    this.scale=Math.tan(step*.5);
  }
  private force=0;
  start(force:number) {
    this.remaining=this.n;
    this.prev=0;
    this.curr=this.first;
    this.force=force*this.share*this.scale;
    return force*(1-this.share);
  }
  step() {
    if (!this.remaining) return 0;
    this.remaining--;
    const sample=this.curr;
    this.curr=this.c*sample-this.prev;
    this.prev=sample;
    return this.force*sample;
  }
}
