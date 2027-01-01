import { gestureDepth, gesturePhase } from './gesture-voice';
import { excitationLoad, type ExcitationLoad } from './excitation';
import { ContourVoice } from './contour-voice';
import { replacesSample, type Stroke } from './articulation';
import type { StringChannel } from './bass-model';
import type { Sustained } from '../core/sustained';
import { curveAt, type Expression } from '../core/expression';
import type { Touch } from './feel';

const TAU=Math.PI*2;
const clip=(x:number)=>Math.max(0,Math.min(1,x));
const peak=(f:number,centre:number,width:number)=>1/(1+((f-centre)/width)**2);

// Sustained excitation with family-dependent filtering. A small additive
// source lets the spectrum change during the note, without relying on a
// bank's loop points. These are approximations, not measured bore responses.
function spectrum(s:Sustained,n:number,f:number,energy:number) {
  const shape=s.shape/100, colour=s.colour/100, body=s.resonance/100;
  const odd=n%2===1;
  let amplitude=1;
  switch(s.family) {
    case 'bowed': {
      // As the bow approaches the bridge fewer high modes are cancelled.
      const distance=.035+.39*shape;
      amplitude=(.23+.77*Math.abs(Math.sin(Math.PI*n*distance))) *
        (1+body*(1.9*peak(f,450,180)+2.4*peak(f,2550,650))) / n**(1.05-.45*colour);
      break;
    }
    case 'brass':
      amplitude=(1+1.6*body*peak(f,520+1450*shape,370))*
        (odd?1:.42+.55*colour)/n**(1.25-.52*colour);break;
    case 'reed':
      amplitude=(odd?1:.13+.84*shape)*(1+body*2*peak(f,1200+1750*shape,500)) / n**(1.24-.57*colour);break;
    case 'freeReed':
      amplitude=(.2+.8*Math.abs(Math.sin(n*(.36+shape*.85))))*(1+body*peak(f,1700,530)) / n**(1.18-.48*colour);break;
    case 'flute':
      amplitude=(odd?1:.24+shape*.68)*(1+body*peak(f,1900+1600*shape,530)) / n**(2.6-1.09*colour);break;
    case 'voice': {
      // Broad formants approximate a vowel from rounded to open to front.
      const F1=330+460*Math.sin(Math.PI*shape), F2=840+1560*shape;
      const response=peak(f,F1,115)+.83*peak(f,F2,176)+.45*peak(f,2950,250);
      amplitude=(.14+body*4.3*response)/n**(1.67-.63*colour);break;
    }
    case 'synth':
      amplitude=((1-shape)+shape*(odd?1.32:0))*(1+body*3*peak(f,400+5200*colour,290))/n;break;
  }
  const corner=500+(.08+.92*energy)*11600*colour;
  return amplitude*peak(f,0,corner)+(n===1?.26:0);
}
class Voice {
  private exciter?:ExcitationLoad;
  private flow=1;
  private turbulence=1;
  private grainLoss=.998;
  private contour?:ContourVoice;
  private rng:number;
  private weights=new Float32Array(24);
  private phase=0;
  private age=0;
  private gain=0;
  private air=0;
  private low=0;
  private last=0;
  private released=false;
  private releaseLoss:number;
  private env=1;
  private attack:number;
  private base:number;
  private effort:number;
  private breath:number;
  private taper:number;
  private expr:Expression;
  private motion=0;
  private amp=1;
  private step=0;
  private brightness=0;
  private partials=0;
  private attackNoise=0;
  private drift:number;
  constructor(private rate:number,readonly channel:number,readonly key:number,readonly stroke:Stroke,
    velocity:number,private s:Sustained,private touch?:Touch,old?:Voice) {
    if (touch?.contour || touch?.fingerprint) this.contour=new ContourVoice(rate,key,touch.contour,touch.fingerprint,velocity);
    const e=this.expr=stroke.expression??{};
    this.rng=stroke.seed || 17;
    this.base=440*2**((key-69+(touch?.pitch??0)/100)/12);
    const energy=this.effort=(velocity/127)**.78*(.22+.012*s.drive);
    this.gain=.068*(replacesSample(stroke)?1:s.blend/100)*energy;
    this.exciter=excitationLoad(touch?.excitation,energy);
    const tip=this.exciter;
    this.breath=(s.noise/100)*(s.family==='flute'?.48:s.family==='synth'?.12:.23);
    this.drift=this.random()*s.motion*.000028;
    const sharp=['Tongue','Accent','Pluck','Pizzicato'].includes(e.attack??'');
    const linked=stroke.from!==undefined;
    this.attackNoise=linked?.02:sharp?.94:e.attack==='Aspirate'?1.5:.23;
    let time=linked?.005:sharp?.003:s.family==='bowed'?.039:s.family==='synth'?.008:.022;
    if (tip) {
      time*=tip.duration;
      this.grainLoss=Math.exp(-1/(rate*(.004+.028*tip.residual)*Math.sqrt(tip.duration)));
    }
    this.attack=1-Math.exp(-1/(rate*time*(1+(touch?.attack??0)/100)/(1+.7*energy)));
    const pluck=e.attack==='Pizzicato'||e.attack==='Pluck';
    this.taper=pluck?Math.exp(-(1.8+6*(1-s.release/100))/(rate*(1+(touch?.decay??0)/100))):1;
    const seconds=e.release==='choke'?.006:e.release==='gradual'?(e.releaseMs??420)/1000:
      e.release==='ring'?3.5:.046+.95*(s.release/100)**2;
    this.releaseLoss=Math.exp(-9/(rate*Math.max(.003,seconds)*(1+(touch?.release??0)/100)));
    if(old) {
      this.phase=old.phase;
      this.motion=old.motion;
      this.brightness=old.brightness;
      if(touch?.gesture) {
        this.air=old.air;
        this.low=old.low;
        this.last=old.last*.58;
        this.drift=.75*old.drift+.25*this.drift;
      }
      old.released=true;
      old.releaseLoss=Math.exp(-1/(rate*.004));
    }
    let mass=.1;
    for(let i=0;i<this.weights.length;i++){
      const n=i+1;
      let w=spectrum(s,n,this.base*n,energy);
      // A wide bow ribbon or air jet averages over a larger part of
      // the string or opening. An angled excitation breaks symmetry.
      if (tip) {
        const aperture=s.family==='bowed' ? .086 : s.family==='flute' ? .062 : .045;
        const patch=Math.exp(-.5*((n-1)*aperture*tip.width)**2);
        w*=1+tip.blend*(patch*(1+tip.angle*(n%2===0 ? .29 : -.11))-1);
      }
      this.weights[i]=w;mass+=w*w;
    }
    this.gain/=Math.sqrt(mass);
  }
  lift(){this.released=true;}
  private random(){
    let x=this.rng;
    x^=x<<13;x^=x>>>17;x^=x<<5;this.rng=x;
    return x/2147483648;
  }
  render(ch:StringChannel,master:number,[l,r]:Float32Array[],start:number,count:number){
    const cc=ch.midiControllers,p=ch.midiParameters,sys=ch.systemParameters;
    const wheel=(p.pitchWheel-8192)*p.pitchWheelRange/8192+sys.fineTune/100;
    const velocity=sys.isMuted?0:sys.gain*master*((cc[7]/12800)*(cc[11]/16256))**2;
    const pan=clip(cc[10]/16256)*Math.PI/2;
    const left=velocity*Math.cos(pan),right=velocity*Math.sin(pan);
    const e=this.expr,rate=this.rate, s=this.s,g=this.touch?.gesture;
    const tone=1-Math.exp(-TAU*(600+15500*(cc[74]/16256)**2)/rate);
    for(let i=start;i<start+count;i++,this.age++){
      if(this.env<.00003)return false;
      const t=this.age/rate;
      if(!(this.age%16)){
        const ms=t*1000-(e.onset??0);
        const rise=curveAt(ms/(e.span|| (this.stroke.transition==='slide'?115:190)),e.curve);
        const motion=g?gestureDepth(g,t):ms<0?0:Math.min(1,ms/22)*(e.span?clip((e.span-ms)/22):1);
        const lfo=g?gesturePhase(g,t):Math.sin(TAU*(e.rate??5.4)*ms/1000);
        const vibrato=(e.vibrato??0)*motion+(s.motion*.15+(this.touch?.vibrato??0)+cc[1]/420)*clip(t*6);
        const source=this.stroke.from??this.key;
        const slide=this.stroke.transition==='slide'?(source-this.key)*(1-rise):0;
        const bend=(this.stroke.bend??0)*rise;
        const cents=lfo*vibrato+this.drift*2100*Math.sin(7*t)+11*this.effort*Math.exp(-32*t);
        const freq=this.base*2**((wheel+slide+bend+cents/100)/12);
        this.step=TAU*freq/rate;
        this.partials=Math.max(0,Math.min(this.weights.length,Math.floor(.455*rate/freq)));
        this.amp=1-(e.tremolo??0)/200*motion*(1-lfo);
        if(e.growl) this.amp*=1+.55*motion*e.growl/100*Math.sin(TAU*36*t);
        if(e.harmonic) this.amp*=1-.15*motion*e.harmonic/100;
        this.brightness=clip(.06+.55*this.effort+.22*Math.exp(-20*t)+
          .08*Math.sin(17*t)*s.motion/100+(this.touch?.tone??0)/100+p.pressure/670);
        if(g){
          // A connected player keeps pressure into the next entrance,
          // then leans in and relaxes with the developing gesture.
          const lean=.055*motion+.035*g.carry*Math.exp(-t*14);
          this.brightness=clip(this.brightness+lean);
          this.amp*=1+.7*lean;
        }
        const tip=this.exciter;
        if (tip) {
          // A loaded bow catches before slipping. A tongue or reed opens
          // toward the steady jet. Linked attacks keep already-built flow.
          const bowed=s.family==='bowed', air=s.family==='flute' || s.family==='voice';
          const tau=(bowed ? .019 : air ? .012 : .006)*tip.release;
          const start=this.stroke.from===undefined ? Math.exp(-t/tau) : 0;
          const trail=Math.exp(-t/(.018+.12*tip.residual));
          const surge=tip.pressure*(1-start)*trail;
          const drag=tip.slip*(start+.52*trail);
          const onset=(bowed ? .64 : air ? .46 : .34)*start*tip.grip;
          this.flow=tip.work*(1+tip.blend*(.23*surge-onset-.07*drag));
          this.turbulence=1+tip.blend*((air ? 1.35 : .8)*drag+.23*surge);
          this.brightness=clip(this.brightness+.19*(tip.edge-1)+tip.blend*(.17*surge-.16*drag));
          if (bowed) this.amp*=1+tip.blend*drag*.17*Math.tanh(this.air*4);
        }
        this.motion=motion*(e.harmonic??0)/100;
      }
      this.phase+=this.step;
      if(this.phase>TAU)this.phase-=TAU;
      // Sine recurrence for band-limited partials, with increasing loss
      // at high frequencies when pressure drops or the player releases.
      const radius=.68+.31*this.brightness*Math.sqrt(this.env);
      let prev=0,now=Math.sin(this.phase),sum=0,scale=1;
      const twice=2*Math.cos(this.phase);
      for(let j=0;j<this.partials;j++){
        sum+=this.weights[j]*now*scale*(j%2===0?1-this.motion:1+this.motion);
        const next=twice*now-prev;
        prev=now;now=next;scale*=radius;
      }
      this.air+=.53*(this.random()-this.air);
      this.low+=.09*(this.air-this.low);
      this.attackNoise*=this.grainLoss;
      this.last+=this.attack*(1-this.last);
      this.env*=this.released?this.releaseLoss:this.taper;
      const pressure=this.last*this.env*this.flow;
      const sound=sum*this.amp*pressure+(this.air-this.low)*this.breath*(pressure+this.attackNoise*this.env)*this.turbulence;
      this.filtered+=tone*(sound*this.gain-this.filtered);
      const out=this.contour ? this.contour.process(this.filtered) : this.filtered;
      l[i]+=left*out; r[i]+=right*out;
    }
    return true;
  }
  private filtered=0;
}

export class SustainedModel {
  private voices:Voice[]=[];
  constructor(private rate:number){}
  get size(){return this.voices.length;}
  press(channel:number,key:number,velocity:number,stroke:Stroke,touch?:Touch) {
    const s=stroke.sustained;
    if(!s?.enabled || !s.blend || !velocity || stroke.sampleOnly) return;
    let previous:Voice|undefined;
    if(stroke.from!==undefined) for(let i=this.size-1;i>=0;i--){
      const v=this.voices[i];
      if(v.key===stroke.from && v.stroke.stringId===stroke.stringId){previous=v;break;}
    }
    if(this.size>=64)this.voices.shift();
    this.voices.push(new Voice(this.rate,channel,key,stroke,velocity,s,touch,previous));
  }
  lift(channel:number,key:number){for(const v of this.voices) if(v.channel===channel&&v.key===key)v.lift();}
  clear(channel:number){this.voices=this.voices.filter(v=>v.channel!==channel);}
  render(channels:readonly StringChannel[],master:number,slots:Map<number,number>,outputs:Float32Array[][],start:number,count:number){
    for(let i=this.size-1;i>=0;i--){
      const v=this.voices[i],ch=channels[v.channel];
      if(!ch || !v.render(ch,master,outputs[slots.get(v.channel)??0],start,count)) this.voices.splice(i,1);
    }
  }
}
