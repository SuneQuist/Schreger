import type { NoteActions } from '../core/articulation';
import { curveAt } from '../core/expression';
import { isFretted, type Family } from '../core/families';
import type { Note } from '../core/project';
import type { TempoMap } from '../core/tempo';
import type { StringPosition } from './string-layout';

// A private, derived voice description. Never send the note, the explanation,
// or its neighbours to the processor. Phase is in cycles at the actual attack.
export interface Gesture {
  actions:NoteActions;
  seconds:number;
  phase:number;
  from?:number;
  carry:number;
}
export function fitsGesture(n:Note,family:Family){
  if(!n.inferredAction||!n.actions)return false;
  const target=n.actions.expression?.family;
  return target?target===family:isFretted(family);
}
const clip=(x:number)=>Math.max(0,Math.min(1,x));
const tau=Math.PI*2;
export function gestureAt(n:Note,seconds:number,from?:number,earlier?:Gesture,distance=0):Gesture{
  const actions=n.actions!;
  const phase=from!==undefined&&earlier?(earlier.phase+distance*(earlier.actions.expression?.rate??5.4))%1:0;
  // Connected attacks retain the player's breath or bow. An actual break
  // or ambiguous chord starts a new gesture and a new modulation clock.
  const carry=from===undefined?0:clip(.48+.42*(earlier?.carry??0)+.10*clip(distance/.35));
  return {actions,seconds,phase,carry,...(from!==undefined&&{from})};
}
export function gestureTimeline(notes:Note[],family:Family,tempo:TempoMap,layout?:Map<Note,StringPosition>){
  const result=new Map<Note,Gesture>();
  const ordered=notes.filter(n=>n.velocity>0).sort((a,b)=>a.start-b.start);
  for(let i=0;i<ordered.length;i++){
    const n=ordered[i],prev=ordered[i-1];
    if(!fitsGesture(n,family))continue;
    const a=n.actions!,start=tempo.secondsAt(n.start);
    const wantsLink=a.expression?.legato||a.transition==='slide'||a.transition==='hammer'||a.transition==='pull';
    let from:Note|undefined;
    if(wantsLink&&prev&&prev.start<n.start&&prev.key!==n.key&&
      (a.transition!=='hammer'||n.key>prev.key)&&(a.transition!=='pull'||n.key<prev.key)&&
      ordered[i-2]?.start!==prev.start&&ordered[i+1]?.start!==n.start&&
      (!n.fingering||!prev.fingering||n.fingering.string===prev.fingering.string)&&
      (!layout||layout.get(n)?.from===prev)&&!prev.protected&&!prev.autoHold&&!prev.autoKept&&
      ((!prev.actions&&!prev.articulation&&!prev.notation?.articulation)||fitsGesture(prev,family))&&
      prev.actions?.mute!=='dead'&&prev.articulation!=='dead'){
      const gap=start-tempo.secondsAt(prev.start+prev.duration);
      if(gap>=-.090001&&gap<=.040001)from=prev;
    }
    result.set(n,gestureAt(n,tempo.secondsAt(n.start+n.duration)-start,from?.key,
      from&&result.get(from),from?start-tempo.secondsAt(from.start):0));
  }
  return result;
}

// The existing onset and span delimit the whole modulation, not just its
// leading edge. Develop a centre and let it subside within that window.
export function gestureDepth(g:Gesture,t:number) {
  const e=g.actions.expression;
  const onset=(e?.onset??0)*.001;
  const width=e?.span?e.span*.001:g.seconds-onset;
  const elapsed=t-onset;
  if(elapsed<=0||elapsed>=width)return 0;
  const rise=Math.min(.46,width*.44)*(1-.42*g.carry);
  const fall=Math.min(.32,width*.31);
  return curveAt(elapsed/rise,e?.curve)*curveAt((width-elapsed)/fall);
}
export function gesturePhase(g:Gesture,t:number){
  return Math.sin(tau*(g.phase+(g.actions.expression?.rate??5.4)*t));
}

type Render=(count:number,tuning:number,buffer:Float32Array)=>boolean;
const quantum=32;
// Drive each SoundFont oscillator directly. The bank's own LFO, pitch wheel,
// sample loops, envelopes and layered voices remain intact. No channel CCs.
// Pitch changes at fixed sample boundaries, independent of host block size.
export class GestureVoice {
  private age=0;
  private low=0;
  private slope:number;
  private edge:number;
  private decay:number;
  private level:number;
  private pressure:number;
  private pitched:boolean;
  private gain=1;
  private gainStep=0;
  private ratio=1;
  private glide:number;
  constructor(private g:Gesture, private rate:number, private key:number){
    const a=g.actions,e=a.expression;
    const strong=a.strike==='slap'||a.strike==='pop'||e?.attack==='Tongue'||e?.attack==='Accent';
    const light=e?.attack==='Soft hammer'||e?.attack==='Ghost'||e?.attack==='Brush';
    const soft=e?.attack==='Breath'||e?.attack==='Bow'||e?.attack==='Aspirate';
    this.edge=(strong?.14:light?-.24:soft?-.1:a.strike==='pick'?.09:!e?.family?-.05:0)-.22*g.carry;
    this.level=(light?-.1:soft?-.06:strong?.035:0)-.18*g.carry;
    this.slope=1-Math.exp(-tau*1800/rate);
    this.decay=Math.exp(-1/(rate*(soft?.049:.027)));
    this.pressure=(a.mute==='none'?0:a.mute==='light'?.4:a.mute==='palm'?.7:a.mute==='heavy'?.9:.99)*
      (e?.pressure??100)/100;
    this.pitched=!!(e?.vibrato||a.transition==='bend'||(a.transition==='slide'&&g.from!==undefined));
    this.glide=e?.span?e.span*.001:a.transition==='bend'?Math.min(.34,g.seconds*.68):
      Math.min(.19,g.seconds*.7,.042+.011*Math.abs((g.from??key)-key));
  }
  private update(t:number) {
    const g=this.g,a=g.actions,e=a.expression;
    const wave=e?.tremolo||e?.vibrato?gesturePhase(g,t):0;
    const depth=e?.tremolo||e?.vibrato||e?.growl?gestureDepth(g,t):0;
    if(this.pitched){
      const travel=curveAt((t-(e?.onset??0)*.001)/Math.max(.001,this.glide),e?.curve);
      const semis=a.transition==='bend'?a.bend*travel:a.transition==='slide'?((g.from??this.key)-this.key)*(1-travel):0;
      this.ratio=2**((Math.min(12,Math.max(-12,semis))+(e?.vibrato??0)*.01*wave*depth)/12);
    }
    let target=1-(e?.tremolo??0)*.005*depth*(1-wave);
    if(e?.growl)target*=1-.0025*e.growl*depth*(1-Math.sin(36*tau*t));
    if(this.pressure){
      const contact=Math.max(0,t-(e?.delay??0)*.001);
      const load=curveAt(contact/Math.max(.004,(e?.fade??0)*.001),e?.curve);
      target*=Math.exp(-this.pressure*load*(.75+11*contact));
    }
    this.gainStep=(target-this.gain)/quantum;
  }
  render(count:number,ratio:number,buffer:Float32Array,process:Render,scratch:Float32Array){
    let running=this.pitched||process(count,ratio,buffer);
    for(let i=0;i<count;){
      const edge=this.age%quantum;
      if(!edge)this.update(this.age/this.rate);
      const n=Math.min(quantum-edge,count-i);
      if(this.pitched){
        if(!running){buffer.fill(0,i,count);break;}
        running=process(n,ratio*this.ratio,scratch);
      }
      for(let j=0;j<n;j++,i++){
        const x=this.pitched?scratch[j]:buffer[i];
        this.low+=this.slope*(x-this.low);
        this.gain+=this.gainStep;
        buffer[i]=(x*(1+this.level)+(x-this.low)*this.edge)*this.gain;
        this.level*=this.decay;
        this.edge*=this.decay;
      }
      this.age+=n;
    }
    return running;
  }
}
