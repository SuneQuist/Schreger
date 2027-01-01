import { BodyMotion } from './body-motion';
import { LayerMotion } from './layer-motion';
import { StrikeTreble } from './strike-treble';
import { ContactLeak } from './contact-leak';
import { SampleRise } from './sample-rise';
import { ContactReturn } from './contact-return';
import { BridgeVoice } from './bridge-voice';
import { PartialPath, ContactEdge } from './partial-path';
import { TrebleVoice } from './treble-voice';
import { RingVoice } from './ring-voice';
import { NoteDetail } from './note-detail';
import { AttackShape } from './attack-shape';
import { ResonanceVoice, SampleContact } from './resonance-voice';
import type { Excitation, Fingerprint } from '../core/fingerprint';
import { partials, type Contour } from '../core/contour';

// Two transposed direct-form shelves. A short control block keeps the audio
// loop allocation-free, even for an entire chord of moving filters.
class Shelf {
  private readonly c:number;
  private readonly s:number;
  private a1=0; private a2=0; private b0=1; private b1=0; private b2=0;
  private z1=0; private z2=0;
  constructor(rate:number,hz:number) {
    const w=2*Math.PI*Math.min(.42,hz/rate);
    this.c=Math.cos(w); this.s=Math.sin(w);
  }
  set(db:number) {
    const a=10**(Math.max(-24,Math.min(24,db))/40);
    const p=a+1, m=a-1, r=Math.sqrt(2*a)*this.s;
    const d=1/(p-m*this.c+r);
    this.b0=a*(p+m*this.c+r)*d;
    this.b1=-2*a*(m+p*this.c)*d;
    this.b2=a*(p+m*this.c-r)*d;
    this.a1=2*(m-p*this.c)*d;
    this.a2=(p-m*this.c-r)*d;
  }
  process(x:number) {
    const y=this.b0*x+this.z1;
    this.z1=this.b1*x-this.a1*y+this.z2;
    this.z2=this.b2*x-this.a2*y;
    return y;
  }
}

// Track a narrow band around each active partial in quadrature. Only add
// the difference from the original band. No oscillator sounds in silence.
class Partial {
  private readonly c:number; private readonly s:number;
  private dc:number; private ds:number;
  private readonly shifted:number;
  private readonly bend:number;
  private readonly alpha:number;
  private i=0; private q=0; private i2=0; private q2=0;
  private x=1; private y=0; private u=1; private v=0;
  private gain=1;
  private readonly staticGain:boolean;
  private moved=0;
  constructor(rate:number, root:number, h:number, private db:number, private drift:number,
    detune:number, private transfer:number, phase:number, settle:number, private tail:number) {
    this.staticGain=!(drift||tail||transfer);
    if(this.staticGain)this.gain=10**(Math.min(18,db)/20);
    const w=2*Math.PI*root*h/rate;
    this.c=Math.cos(w); this.s=Math.sin(w);
    const shifted=this.shifted=w*2**(detune/1200);
    this.u=Math.cos(phase*Math.PI/180); this.v=Math.sin(phase*Math.PI/180);
    this.bend=settle*Math.PI/180;
    this.dc=Math.cos(shifted); this.ds=Math.sin(shifted);
    this.alpha=1-Math.exp(-2*Math.PI*Math.min(90,root*.34)/rate);
  }
  set(stage:number, motion:number, delta:number) {
    // Smooth phase through the block by changing angular velocity.
    // Once settled, the partial returns to its original tuning.
    if(this.bend){
      const step=this.shifted+this.bend*delta/16;
      this.dc=Math.cos(step);
      this.ds=Math.sin(step);
    }
    if(this.staticGain)return;
    this.moved=this.transfer*stage;
    this.gain=10**(Math.min(18,this.db+stage*this.drift+this.tail*motion)/20)*Math.sqrt(1-this.moved*this.moved);
  }
  // A single, constant-coefficient span. Read the unshifted input for
  // every harmonic and accumulate deltas in the same order as process().
  add(data:Float64Array, dry:Float64Array, start:number, end:number) {
    const {alpha,c,s,dc,ds,moved,gain}=this;
    let {x,y,u,v,i,q,i2,q2}=this;
    for(let n=start;n<end;n++){
      const input=dry[n];
      i+=alpha*(input*x-i);
      q+=alpha*(input*y-q);
      i2+=alpha*(i-i2);
      q2+=alpha*(q-q2);
      const original=i2*x+q2*y, shifted=i2*u+q2*v;
      let delta=gain*shifted-original;
      if (moved) {
        const other=i2*v-q2*u;
        delta+=moved*(shifted*shifted-other*other)/Math.sqrt(i2*i2+q2*q2+1e-12);
      }
      data[n]+=2*delta;
      const a=x*c-y*s,b=u*dc-v*ds;
      y=y*c+x*s; x=a;
      v=v*dc+u*ds; u=b;
    }
    this.x=x;this.y=y;this.u=u;this.v=v;
    this.i=i;this.q=q;this.i2=i2;this.q2=q2;
  }
  process(input:number) {
    const {x,y,u,v,alpha}=this;
    this.i+=alpha*(input*x-this.i);
    this.q+=alpha*(input*y-this.q);
    this.i2+=alpha*(this.i-this.i2);
    this.q2+=alpha*(this.q-this.q2);
    const a=this.i2, b=this.q2;
    const original=a*x+b*y;
    const shifted=a*u+b*v;
    this.x=x*this.c-y*this.s; this.y=y*this.c+x*this.s;
    this.u=u*this.dc-v*this.ds; this.v=v*this.dc+u*this.ds;
    let delta=this.gain*shifted-original;
    if (this.moved) {
      const other=a*v-b*u;
      delta+=this.moved*(shifted*shifted-other*other)/Math.sqrt(a*a+b*b+1e-12);
    }
    return 2*delta;
  }
}

// Shared scratch for a single serial rendering loop. Voice history never
// enters this buffer. A workspace costs 3 KiB regardless of polyphony.
export class ContourBlock {
  readonly data=new Float64Array(128);
  readonly dry=new Float64Array(128);
  readonly phase=new Float64Array(128);
}

export class ContourVoice {
  private readonly recovery?:LayerMotion|BodyMotion;
  private readonly lower?:Shelf;
  private readonly upper?:Shelf;
  private readonly bands:Partial[]=[];
  private age=0;
  private readonly initial:number; private readonly late:number; private readonly air:number;
  private readonly attack:number; private readonly onset:number; private readonly decay:number;
  private readonly detail?:NoteDetail;
  private readonly ring?:RingVoice;
  private readonly paths?:PartialPath;
  private readonly returns?:ContactReturn;
  private readonly edge?:ContactEdge;
  private readonly bridge?:BridgeVoice;
  private readonly treble?:TrebleVoice;
  private readonly quick?:StrikeTreble;
  private readonly development?:AttackShape;
  private readonly profile?:ResonanceVoice;
  private readonly attackModel?:SampleContact;
  private motionScale=0;
  private motion=0;
  private readonly rise?:SampleRise;
  private readonly leak?:ContactLeak;
  private readonly attackLevel:number;
  private readonly sustainLevel:number;
  private readonly levelScale:number;
  private swellRate=0;
  private swellStart=0;
  private swellEnd=0;
  constructor(rate:number,key:number,settings:Contour={},fp?:Fingerprint,velocity=90,contact?:Excitation,layer:'sample'|'model'='model',detailKey=key,offsetFrames=0) {
    if(settings.phraseDepth>0 && settings.phraseSeconds>0){
      const db=Math.min(3,settings.phraseDepth);
      this.swellRate=1/(rate*settings.phraseSeconds);
      this.swellStart=1-10**(-db/20);
      this.swellEnd=1-10**(-.75*db/20);
    }
    this.recovery=settings.autoMotion?new BodyMotion(rate,detailKey,layer,settings):LayerMotion.create(rate,layer,settings);
    if(layer==='sample'&&settings.sampleRise)this.rise=new SampleRise(rate,settings);
    if(this.rise&&settings.sampleGrip&&settings.samplePress&&settings.sampleLeak)this.leak=new ContactLeak(rate,settings);
    this.attackLevel=10**((settings[layer+'Attack']??0)/20);
    this.sustainLevel=10**((settings[layer+'Sustain']??0)/20);
    this.levelScale=this.attackLevel===1 && this.sustainLevel===1 ? 0 : 1/(rate*.04);
    if(fp?.blend) this.profile=new ResonanceVoice(rate,key,velocity,fp);
    if(contact?.blend) this.attackModel=new SampleContact(rate,velocity,contact);
    this.initial=settings.strike??0; this.late=settings.ring??0; this.air=settings.air??0;
    this.attack=1000/(rate*(settings.fast??22));
    this.onset=1000/(rate*(settings.transition??29));
    this.decay=1000/(rate*(settings.slow??480));
    if(this.initial||this.late) this.lower=new Shelf(rate,2150);
    if(this.air) this.upper=new Shelf(rate,4500);
    const root=440*2**((key-69)/12);
    // An octave companion shares the played note's detail bands. Its own
    // partials and existing fingerprint continue to follow the companion.
    const played=detailKey===key?root:440*2**((detailKey-69)/12);
    this.paths=PartialPath.create(rate,played,settings,offsetFrames);
    this.bridge=BridgeVoice.create(rate,played,settings,offsetFrames);
    this.returns=ContactReturn.create(rate,played,settings,offsetFrames);
    this.edge=ContactEdge.create(rate,played,settings,offsetFrames);
    this.detail=NoteDetail.create(rate,played,settings);
    if(settings.trebleQuick)this.quick=StrikeTreble.create(rate,settings,offsetFrames);
    else this.treble=TrebleVoice.create(rate,settings,offsetFrames);
    this.ring=RingVoice.create(rate,played,settings,offsetFrames);
    this.development=AttackShape.create(rate,played,settings,offsetFrames);
    for(const h of partials) {
      if (root*h>rate*.46) break;
      const gain=settings['gain'+h]??0, bloom=settings['bloom'+h]??0, tune=settings['tune'+h]??0;
      const transfer=h===1 && root*2<rate*.46 ? (settings.transfer??0)*.007 : 0;
      const phase=settings['phase'+h]??0, settle=settings['settle'+h]??0, tail=settings['tail'+h]??0;
      if(settle||tail) this.motionScale=1/(.07*rate);
      if(gain||bloom||tune||transfer||phase||settle||tail)
        this.bands.push(new Partial(rate,root,h,gain,bloom,tune,transfer,phase,settle,tail));
    }
  }
  private update(n:number){
    const t=n*this.onset, stage=1-Math.exp(-t*t);
    if(this.lower||this.upper){
      const late=stage*Math.exp(-n*this.decay);
      this.lower?.set(this.initial*Math.exp(-n*this.attack)+this.late*late);
      this.upper?.set(this.air*late);
    }
    const m=(n+16)*this.motionScale;
    const next=m*m/(1+m*m);
    for (let i=0;i<this.bands.length;i++) this.bands[i].set(stage,this.motion,next-this.motion);
    this.motion=next;
  }
  process(input:number) {
    if(this.attackModel) input=this.attackModel.process(input);
    const n=this.age++;
    if((n&15)===0&&(this.bands.length||this.lower||this.upper))this.update(n);
    let y=input;
    for(let i=0;i<this.bands.length;i++) y+=this.bands[i].process(input);
    if(this.lower) y=this.lower.process(y);
    if(this.upper) y=this.upper.process(y);
    if(this.detail) y=this.detail.process(y,n);
    if(this.profile) y=this.profile.process(y);
    if(this.development)y=this.development.process(y,n);
    if(this.ring)y=this.ring.process(y,n);
    if(this.treble)y=this.treble.process(y,n);
    if(this.edge)y=this.edge.process(y,n);
    if(this.paths)y=this.paths.process(y,n);
    if(this.bridge)y=this.bridge.process(y,n);
    if(this.returns)y=this.returns.process(y,n);
    y=this.level(y,n);
    if(this.recovery)y=this.recovery.process(y,n);
    return this.quick?this.quick.process(y,n):y;
  }
  // Same causal chain as process(). Batch independent filters over the
  // current render span, never across MIDI events or control boundaries.
  // Caller supplies 0..128 frames. The unused suffix is never read as audio.
  processBlock({data,dry,phase}:ContourBlock, count:number){
    const from=this.age, {bands,lower,upper,detail,profile,development,ring,treble,edge,paths,bridge,returns:contact,attackModel}=this;
    this.age+=count;
    if(attackModel)for(let i=0;i<count;i++)data[i]=attackModel.process(data[i]);
    if(bands.length||lower||upper){
      dry.set(data);
      for(let i=0;i<count;){
        if(((i+from)&15)===0)this.update(i+from);
        const limit=Math.min(count,i+16-((i+from)&15));
        for(let j=0;j<bands.length;j++)bands[j].add(data,dry,i,limit);
        if(lower)for(let j=i;j<limit;j++)data[j]=lower.process(data[j]);
        if(upper)for(let j=i;j<limit;j++)data[j]=upper.process(data[j]);
        i=limit;
      }
    }
    if(detail)for(let i=0;i<count;i++)data[i]=detail.process(data[i],from+i);
    if(profile)profile.block(data,dry,count);
    if(development)for(let i=0;i<count;i++)data[i]=development.process(data[i],from+i);
    if(ring)for(let i=0;i<count;i++)data[i]=ring.process(data[i],from+i);
    if(treble)for(let i=0;i<count;i++)data[i]=treble.process(data[i],from+i);
    if(edge)for(let i=0;i<count;i++)data[i]=edge.process(data[i],from+i);
    if(paths)paths.block(data,dry,from,count);
    if(bridge)for(let i=0;i<count;i++)data[i]=bridge.process(data[i],from+i);
    if(contact)for(let i=0;i<count;i++)data[i]=contact.process(data[i],from+i);
    if(this.swellRate||this.levelScale||(this.rise&&from<this.rise.end))for(let i=0;i<count;i++)data[i]=this.level(data[i],from+i);
    if(this.recovery instanceof BodyMotion)this.recovery.block(data,dry,phase,from,count);
    else if(this.recovery)for(let i=0;i<count;i++)data[i]=this.recovery.process(data[i],from+i);
    if(this.quick)for(let i=0;i<count;i++)data[i]=this.quick.process(data[i],from+i);
  }
  private level(y:number,n:number){
    if(this.rise&&n<this.rise.end){
      const sample=y;
      y=this.rise.process(y,n);
      if(this.leak&&n<this.leak.end)y+=this.leak.process(sample,n);
    }
    if(this.swellRate){
      // A cubic fade on either side of a 55% apex. The release tail keeps
      // its end gain, including when a block straddles the release.
      const x=Math.min(1,n*this.swellRate);
      const u=x<.55?1-x/.55:(x-.55)/.45;
      y*=1-(x<.55?this.swellStart:this.swellEnd)*u*u*(3-2*u);
    }
    if(!this.levelScale) return y;
    // Smoothly hand off between 40 and 80 ms, without re-exciting the resonator.
    const u=n*this.levelScale-1;
    if(u<=0) return y*this.attackLevel;
    if(u>=1) return y*this.sustainLevel;
    return y*(this.attackLevel+(this.sustainLevel-this.attackLevel)*u*u*(3-2*u));
  }
}
