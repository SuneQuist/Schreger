import { gestureDepth, gesturePhase, type Gesture } from './gesture-voice';
import {curveAt, type Expression} from '../core/expression';
import type { Stroke } from './articulation';

// Time-varying hand contact acts on the string's state, never on a second
// sample. Contacts dissipate energy by increasing the per-mode loss rates.
// Mute pressure changes the pitch-bearing motion before the next collision.
export class StringHand {
  private start:number;
  private rise:number;
  private pressure:number;
  private motion:number;
  private span:number;
  private period:number;
  private depth:number;
  private amount:number;
  private node:number;
  private lastPressure=-1;
  private lastNode=-1;
  private mute:number;
  private slope:number;
  private base?:Float64Array;
  private point?:Float64Array;
  private strength=0;
  private phase=0;
  private elapsed=0;
  private before=true;
  changed=false;
  readonly damped:boolean;
  readonly release: Expression['release'];
  readonly rateAtLift: number;
  modulation = 1;

  constructor(private e:Expression, muted:Stroke['mute'], private rate:number, releaseVariation:number, private gesture?:Gesture) {
    const delay=e.delay ?? 0;
    this.start=rate*delay/1000;
    this.rise=rate*(e.fade ?? 0)/1000;
    this.pressure=(e.pressure ?? 100)*.01;
    this.motion=rate*(e.onset ?? 0)/1000;
    this.span=rate*(e.span ?? 0)/1000;
    this.period=(e.rate ?? 5.4)*2*Math.PI/rate;
    this.depth=(e.vibrato ?? 0)/1200;
    this.amount=(e.tremolo ?? 0)*.01;
    this.node=(e.harmonic ?? 0)*.01;
    this.damped=!!muted && ((e.pressure!==undefined && (muted!=='dead' || e.pressure!==100)) || !!delay || !!e.fade || !!e.fingerMute);
    this.mute=!this.damped?0:muted==='dead'?94:muted==='heavy'?27:muted==='palm'?10:3.4;
    this.slope=e.fingerMute ? .65 : muted==='heavy' ? .37 : .25;
    this.release=e.release;
    const time=this.release==='gradual'?420:this.release==='choke'?4:120;
    const seconds=Math.max(.0015,(e.releaseMs ?? time)*.001*(1+releaseVariation/100));
    this.rateAtLift=Math.exp(-9.45/(rate*seconds));
  }

  prepare(decay:Float64Array, harmonics:Float64Array) {
    if (!this.mute && !this.node) return;
    this.base=decay.slice();
    this.point=harmonics;
  }

  step(age:number, decay:Float64Array) {
    this.changed=false;
    this.elapsed=age-this.motion;
    this.before=this.elapsed<0;
    const ramp=Math.max(1,Math.min(.008*this.rate,this.span/3 || Infinity));
    const on=this.before ? 0 : curveAt(this.elapsed/ramp,this.e.curve);
    const off=this.span ? curveAt((this.span-this.elapsed)/ramp,this.e.curve) : 1;
    this.strength=this.gesture?gestureDepth(this.gesture,age/this.rate):on*off;
    this.phase=this.strength*(this.gesture?gesturePhase(this.gesture,age/this.rate):Math.sin(this.period*this.elapsed));
    this.modulation=1-this.amount*(this.strength-this.phase)*.5;
    if (!this.base || !this.point) return;
    const pressure=age<this.start ? 0 : this.pressure*(this.rise?curveAt((age-this.start)/this.rise,this.e.curve):1);
    const node=this.node*this.strength;
    if (pressure===this.lastPressure && node===this.lastNode) return;
    this.lastPressure=pressure;
    this.changed=true;
    this.lastNode=node;
    for (let i=0; i<this.point.length; i++) {
      const n=this.point[i];
      // A fingertip touching the midpoint suppresses odd partials while
      // leaving modes with a node at that point free to ring.
      const harmonicLoss=n%2 ? 115*node:0;
      const loss=this.mute*pressure*(1+this.slope*(n-1))+harmonicLoss;
      decay[i]=this.base[i]*Math.exp(-loss/this.rate);
    }
    const last=this.point.length;
    decay[last]=this.base[last]*Math.exp(-pressure*this.mute/this.rate);
  }

  travel(length:number) {
    if (this.before) return 0;
    return curveAt(this.elapsed/Math.max(1,this.span || length),this.e.curve);
  }
  get bend() { return this.depth*this.phase; }
}
