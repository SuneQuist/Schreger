import { gestureDepth, gesturePhase, type Gesture } from './gesture-voice';
import { excitationLoad, StrikePulse } from './excitation';
import { drumHit } from './drum-clarity';
import { ContourVoice } from './contour-voice';
import { impactFor, type StruckFamily, type StruckSettings } from '../core/struck';
import type { Expression } from '../core/expression';
import { replacesSample, type Stroke } from './articulation';
import type { StringChannel } from './bass-model';
import type { Touch } from './feel';

const TAU = Math.PI * 2;
const hz = (key:number) => 440 * 2 ** ((key - 69) / 12);
const clip = (n:number, min:number, max:number) => Math.min(max, Math.max(min, n));
// Approximate normal modes of a circular membrane, a cast bell and vibrating bars.
// Each table is relative to the lowest radiating mode.
const membrane = [1,1.594,2.136,2.295,2.653,2.917,3.156,3.501,3.599,3.648,4.059,4.231,4.604,4.831,5.04];
const bell = [1,1.994,2.386,3.008,4.026,5.411,6.802,8.205,9.392,11.774,13.16,15.2,17.1,19.12];
const tine = [1, 2, 3, 6.267, 17.55, 34.39, 56.84, 84.92];
const reed = [1, 2, 3, 4, 5, 6.27, 7, 8, 11, 17.55];

function kit(key:number) {
  if (key === 35 || key === 36) return 'kick';
  if ([37,38,39,40].includes(key)) return 'snare';
  if ([42,44,46].includes(key)) return 'hat';
  if ([49,51,52,53,55,57,59,80,81].includes(key)) return 'cymbal';
  if ([54,56,58,67,68].includes(key)) return 'bell';
  if ([75,76,77].includes(key)) return 'block';
  return 'tom';
}

// Constant-radius rotation with strictly dissipative per-mode losses.
// Allocation and trigonometry happen at excitation or pitch changes only.
class Modes {
  readonly x: Float64Array;
  readonly y: Float64Array;
  private cos: Float64Array;
  private sin: Float64Array;
  private loss: Float64Array;
  private omega: Float64Array;
  private hit: Float64Array;
  private tuned = 0;
  count = 0;
  constructor(private rate:number, n:number) {
    const data = new Float64Array(n * 7);
    this.x = data.subarray(0,n);
    this.y = data.subarray(n,2*n);
    this.cos = data.subarray(2*n,3*n);
    this.sin = data.subarray(3*n,4*n);
    this.loss = data.subarray(4*n,5*n);
    this.omega = data.subarray(5*n,6*n);
    this.hit = data.subarray(6*n);
  }
  add(frequency:number, amplitude:number, decay:number) {
    if (frequency >= .47 * this.rate || this.count === this.x.length) return;
    const i = this.count++;
    this.omega[i] = TAU * frequency / this.rate;
    this.hit[i] = amplitude;
    this.loss[i] = Math.exp(-decay / this.rate);
  }
  tune(multiplier:number) {
    if (Math.abs(this.tuned - multiplier) < .00004) return;
    this.tuned = multiplier;
    for (let i=0; i<this.count; i++) {
      const w = this.omega[i] * multiplier;
      if (w >= .94 * Math.PI) {
        this.cos[i] = this.sin[i] = 0;
        continue;
      }
      this.cos[i] = Math.cos(w) * this.loss[i];
      this.sin[i] = Math.sin(w) * this.loss[i];
    }
  }
  // Existing vibrations and injected energy share a bounded amplitude budget.
  excite(force:number) {
    let energy = 0;
    for (let i=0; i<this.count; i++) {
      this.y[i] += this.hit[i] * force;
      energy += this.x[i] ** 2 + this.y[i] ** 2;
    }
    if (energy > .0121) {
      const scale = .11 / Math.sqrt(energy);
      for (let i=0; i<this.count; i++) {
        this.x[i] *= scale;
        this.y[i] *= scale;
      }
    }
  }
  inherit(old:Modes, carry:number) {
    for (let i=0; i<Math.min(this.count,old.count); i++) {
      // Only carry genuinely corresponding modes across a construction edit.
      if (Math.abs(this.omega[i] / old.omega[i] - 1) > .04) continue;
      this.x[i] = carry * old.x[i];
      this.y[i] = carry * old.y[i];
    }
  }
  step() {
    const {x,y,cos,sin} = this;
    let wave = 0;
    for (let i=0; i<this.count; i++) {
      const a = x[i] * cos[i] + y[i] * sin[i];
      y[i] = y[i] * cos[i] - x[i] * sin[i];
      x[i] = a;
      wave += a;
    }
    return wave;
  }
}

class ImpactVoice {
  private pulse?:StrikePulse;
  private contour?:ContourVoice;
  readonly id: string;
  readonly family: StruckFamily;
  private playerVibrato: number;
  private modes: Modes;
  private age = 0;
  private end: number;
  private tail: number;
  private fade: number;
  private off = false;
  private choke = false;
  private envelope = 0;
  private release = 1;
  private releaseLoss: number;
  private attack: number;
  private gain: number;
  private rng: number;
  private contact = 0;
  private contactLevel: number;
  private contactDecay: number;
  private contactTone: number;
  private clarity:number;
  private snare: number;
  private rattle = 0;
  private noise = 0;
  private low = 0;
  private filter = 0;
  private tuning: number;
  private stretch = 0;
  private recovery: number;
  private coupling: number;
  private nextHit = Infinity;
  private repeat = false;
  private muteAt = Infinity;
  private gesture?:Expression;
  private motion?:Gesture;
  private level=1;
  private liftGain=1;

  constructor(private rate:number, readonly channel:number, readonly key:number, velocity:number,
    stroke:Stroke, s:StruckSettings, touch?:Touch, old?:ImpactVoice, clarity=0) {
    if (touch?.contour || touch?.fingerprint) this.contour=new ContourVoice(rate,key,touch.contour,touch.fingerprint,velocity);
    this.id = stroke.stringId;
    this.family = s.family;
    this.motion=touch?.gesture;
    const e=this.gesture=stroke.expression;
    this.gain = replacesSample(stroke) ? 1 : s.blend / 100;
    const hit = impactFor(s, key);
    const p=e?.attack==='Soft hammer'?{...hit,hardness:hit.hardness*.35,noise:hit.noise*.6}
      :e?.attack==='Stick'?{...hit,hardness:70+.3*hit.hardness,position:.68*hit.position+30}:hit;
    const drum = s.family === 'drums', piano = s.family === 'piano', keys = s.family === 'keys';
    const part = drum ? kit(key) : undefined;
    this.clarity = drum && drumHit(key) ? clarity : 0;
    const plate = part === 'hat' || part === 'cymbal';
    const technique = drum ? e?.attack==='Ghost'?'ghost':e?.attack==='Brush'?'brush':e?.attack==='Rim'?'rim':p.technique : undefined;
    const brush = technique === 'brush', rim = technique === 'rim' || part === 'snare' && key === 37;
    const q = s.quality === 'eco' ? 8 : s.quality === 'standard' ? 15 : 25;
    this.modes = new Modes(rate,q + 8);
    this.rng = (p.variation ? stroke.seed : 65537 * key + velocity) || 1;
    const gesture = this.white() * p.variation / 100;
    const speed = clip(velocity / 127 * (1 + .09 * gesture), .001, 1.08) *
      (technique === 'ghost' ? .38 : brush ? .6 : 1);
    // Heavier strikers carry more momentum. A compressed felt tip stiffens
    // under load, shortening the contact and admitting higher modes.
    const tip=excitationLoad(touch?.excitation,speed);
    const mass = 2 ** ((p.mass - 50) / 52);
    const energy = .5 * mass * speed ** 2 * (tip ? tip.work**2 : 1);
    const compression = Math.cbrt(energy);
    const hardness = 2 ** ((p.hardness - 50) / 38) * (rim ? 1.65 : brush ? .27 : 1) *
      (.58 + (piano ? 1.35 : .94) * compression);
    const position = clip(p.position / 100 + gesture * .035 + (tip ? tip.angle*tip.blend*.16 : 0),0,1);
    const duration = Math.sqrt(mass / hardness) / hardness ** .35 * (tip?.duration ?? 1);
    if (tip) {
      // Soft felt yields for longer than a metal tip. Spread only the
      // compliant part over time, retaining a direct initial impact.
      const seconds=(piano ? .0008 : keys ? .00046 : brush ? .0022 : drum ? .00038 : .00024)*duration;
      const share=tip.blend*clip((.52+.22*tip.grip+.17*tip.residual)/Math.sqrt(tip.stiff),.18,.96);
      this.pulse=new StrikePulse(rate,seconds,share);
    }
    const force = Math.sqrt(2 * energy) * 2 / (1 + mass);
    const strike = (piano ? .058 : keys ? .065 : .063) * force;
    const stiffness = p.stiffness / 100, body = p.resonance / 100, colour = p.character / 100;
    const loss = 2 ** ((p.damping - 50) / 30) / (.63 + .77 * body) / (1 + (touch?.decay ?? 0) / 100);
    const tilt = (1 + (touch?.tone ?? 0) / 100)*(tip ? tip.edge/Math.sqrt(tip.width) : 1);
    const base = drum ? kitPitch(key,part!) * 2 ** ((stiffness - .5) * 1.45) : hz(key);
    const cutoff = Math.max(1.15 * base,(piano ? 2350 : keys ? 3700 : 7300) * tilt / duration);
    const pulse = (frequency:number) => 1 / (1 + (frequency / cutoff) ** 2);
    const add = (ratio:number, level:number, damping:number) =>
      this.modes.add(base * ratio, strike * level * pulse(base * ratio), damping * loss);
    let loss0 = 1;
    this.coupling = body;
    if (piano) {
      loss0 = .72 + .0021 * base;
      const hammer = Math.PI * (.06 + .2 * position);
      const unison = key < 35 ? 1 : key < 49 || s.quality === 'eco' ? 2 : 3;
      const spread = .058 * colour;
      const B = (.000018 + .00046 * stiffness ** 2) * (1 + .0013 * base);
      for (let n=1; n<=q; n++) {
        const frequency = n * Math.sqrt((1 + B * n*n) / (1 + B));
        const count = n <= 3 ? unison : 1;
        const shape = Math.sin(n * hammer) / Math.sin(hammer) / n ** (1.72 - .27 * compression);
        for (let j=0; j<count; j++) {
          const offset = count === 3 ? j - 1 : count === 2 ? j - .5 : 0;
          add(frequency * 2 ** (offset * spread / 12),shape / count,loss0 + .052 * (n*n - 1));
        }
      }
      // Broad, fixed soundboard resonances receive an impulse from the bridge.
      for (const f of [97,237,459]) {
        const detuning = Math.abs(f / base - Math.max(1,Math.round(f / base)));
        this.modes.add(f, strike * body * .14 / (1 + 6 * detuning), 15 + f / 23);
      }
    } else if (keys) {
      loss0 = 1.14 + base * .0014;
      const ratios = s.pickup === 'tine' ? tine : reed;
      for (let i=0; i<Math.min(q,ratios.length); i++) {
        const n = ratios[i];
        // Non-contact pickup response is approximated with two band-limited
        // harmonics of the tine's displacement. Reed pickups have a weaker
        // even harmonic and stronger upper resonance.
        const pickup = i === 1 || i === 2;
        const amount = i === 0 ? 1 : pickup ? (i === 1 ? .66 : .42) * colour * force ** (i * .66) *
          (s.pickup === 'reed' ? i === 1 ? .49 : 1.45 : 1) :
          .48 * body * Math.cos(i * (.07 + position) * .79) / Math.sqrt(n);
        add(i > 2 ? n * (1 + .09 * (stiffness - .5)) : n, amount, loss0 * n ** (pickup ? .94 : .8));
      }
    } else if (plate || !drum || part === 'bell') {
      loss0 = part === 'hat' ? key === 46 ? 6 : 35 : plate ? 2.9 : 1.2;
      const damping = loss0 / (.68 + stiffness * .6);
      for (let i=0; i<q; i++) {
        const f = plate ? 1 + i * .637 + .183 * Math.sin(i * 3.19) :
          (bell[i] ?? (2 * i - 7 + .28 * Math.sin(i)));
        const ratio = f * (1 + .095 * colour * Math.sin(i * 2.38) + .019 * stiffness * Math.sin(i));
        const amp = Math.cos((.04 + position * .37) * i * Math.PI) / (1 + i) ** (plate ? .29 : .68);
        add(ratio,amp,damping * (1 + .083 * i + .009 * i*i));
      }
    } else {
      const kick = part === 'kick';
      loss0 = kick ? 9 : part === 'block' ? 22 : 6.7;
      const radius = rim ? .92 : .08 + .81 * position;
      for (let i=0; i<Math.min(q,membrane.length); i++) {
        const ratio = membrane[i];
        const node = i === 0 ? 1 - .63 * radius : Math.sin((i + 1) * Math.PI * radius);
        add(ratio, node / ratio ** (kick ? 1.45 : .85),loss0 * (1 + .55 * i));
      }
      // Coupled air and shell modes sit below and above the main head.
      add(.76,body * .44,loss0 * .88);
      add(rim ? 5.1 : 2.74,body * (rim ? .94 : .37),loss0 * 2.6);
      if (rim) add(9.4,.69,loss0 * 4.5);
      // Tension rebounds quickly after the hit. A long downward sweep
      // through the body of the drum sounds like portamento.
      this.stretch = (kick ? 1.35 : .35) * energy / (.65 + stiffness) * (1-.85*this.clarity);
    }

    this.playerVibrato = touch?.vibrato ? 2 ** (touch.vibrato / 1200) - 1 : 0;
    this.tuning = 2 ** ((touch?.pitch ?? 0) / 1200);
    this.recovery = Math.exp(-1 / (rate * (.022-.016*this.clarity)));
    this.tail = Math.round(rate * Math.min(14, .1 + 9 / (loss * loss0)));
    this.end = this.tail;
    this.fade = this.end - Math.ceil(.012 * rate);
    const lift = .012 + .082 * (1 - p.damping / 100) ** 2;
    this.releaseLoss = 1 / (rate * lift * (1 + (touch?.release ?? 0) / 100));
    this.attack = 1 - Math.exp(-1 / (rate * duration * (piano ? .0017 : .00055) * (1 + (touch?.attack ?? 0) / 100)));
    this.contactTone = 1 - Math.exp(-TAU * Math.min(rate * .4, (4400+4100*this.clarity) / duration) / rate);
    const linger=tip ? 1+tip.blend*tip.residual*(.48+tip.slip) : 1;
    this.contactDecay = Math.exp(-1 / (rate * duration * (brush ? .065 : plate ? .095 : .008)*linger));
    this.contactLevel = (p.noise / 100) * strike * Math.sqrt(hardness) *
      (brush ? 4.2 : plate ? 2.4 : piano ? .62 : part === 'snare' ? 1.35 : .9) *
      (tip ? 1+tip.blend*(tip.slip-.15) : 1);
    if (!brush) this.contactLevel*=1+this.clarity*(part==='kick' ? .58 : .22);
    this.snare = part === 'snare' ? colour * p.noise / 100 : 0;
    if (old) {
      this.modes.inherit(old.modes,old.release * old.envelope * (.22 + .58 * body));
      this.filter = old.filter * old.release;
      this.envelope = .5 * old.envelope;
    }
    const flam = technique === 'flam';
    this.repeat = technique === 'roll';
    if (flam || this.repeat) this.nextHit = Math.round(rate * (flam ? .029 : .061));
    if(e?.release==='gradual') this.liftGain=Math.exp(-9/(rate*Math.max(.003,(e.releaseMs??420)/1000)));
    if (technique === 'choke') this.muteAt = Math.round(.046 * rate);
    this.strike(flam ? .42 : this.repeat ? .68 : 1);
  }

  private white() {
    let x = this.rng;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.rng = x;
    return x / 2147483648;
  }
  private strike(force:number) {
    this.modes.excite(this.pulse ? this.pulse.start(force) : force);
    this.contact = this.contactLevel * force;
  }
  couple(key:number, velocity:number) {
    // Shared soundboard transfer is strongest between matching low partials.
    if (!this.coupling || this.off || this.family !== 'piano') return;
    const ratio = 2 ** (Math.abs(this.key - key) / 12);
    if (ratio > 5) return;
    const resonance = Math.exp(-90 * Math.abs(ratio - Math.round(ratio)));
    this.modes.excite(.065 * this.coupling * resonance * velocity / 127);
  }
  lift(choke = false) {
    if(!choke && this.gesture?.release==='ring') return;
    if(this.gesture?.release==='choke') choke=true;
    if (!this.off && this.family !== 'drums')
      this.contact += this.contactLevel * .23 / (1 + this.age / this.rate);
    this.off = true;
    if (choke) this.choke = true;
  }
  render(ch:StringChannel, master:number, [left,right]:Float32Array[], start:number, count:number) {
    const cc = ch.midiControllers, param = ch.midiParameters, system = ch.systemParameters;
    const gain = system.isMuted ? 0 : master * system.gain * this.gain *
      ((cc[7]/12800) * (cc[11]/16256)) ** 2 * (cc[67] >= 8192 ? .72 : 1);
    const pan = clip(cc[10] / 16256, 0, 1) * Math.PI / 2;
    const l = gain * Math.cos(pan), r = gain * Math.sin(pan);
    const bend = (param.pitchWheel - 8192) * param.pitchWheelRange / 8192;
    const tuning = this.tuning * 2 ** ((bend + system.fineTune / 100) / 12);
    const mod = cc[1] / 16256 * .012 + param.pressure / 127 * .003;
    const tone = 1 - Math.exp(-TAU * (480 + (16000+15000*this.clarity) * (cc[74]/16256) ** 2) / this.rate);
    const pedal = this.family === 'keys' || this.family === 'piano' ? clip(cc[64]/16256,0,1) : 0;
    const lift = this.off && this.gesture?.release==='gradual' ? this.liftGain : this.off && this.family !== 'drums' ? Math.exp(-this.releaseLoss * (1 - pedal)**2) : 1;
    const choke = Math.exp(-1 / (.004 * this.rate));

    for (let i=start; i<start+count; i++,this.age++) {
      if (this.age >= this.end || this.release < .00003) return false;
      if (this.age === this.nextHit) {
        if (!this.repeat || !this.off) {
          this.strike(this.repeat ? .68 : 1);
          this.end = this.age + this.tail;
          this.fade = this.end - Math.ceil(.012 * this.rate);
        }
        this.nextHit = this.repeat && !this.off ? this.age + Math.round(.061 * this.rate) : Infinity;
      }
      if (!(this.age % 32)) {
        const depth = this.playerVibrato
          ? mod + this.playerVibrato * Math.min(1,this.age / (.26 * this.rate)) : mod;
        const vibrato = depth ? depth * Math.sin(TAU * 5.3 * this.age / this.rate) : 0;
        let movement=0;
        const e=this.gesture;
        if(e && (e.vibrato||e.tremolo)) {
          const time=this.age/this.rate-(e.onset??0)/1000;
          const weight=this.motion?gestureDepth(this.motion,this.age/this.rate):clip(time*75,0,1)*(e.span?clip((e.span/1000-time)*75,0,1):1);
          const phase=this.motion?gesturePhase(this.motion,this.age/this.rate):Math.sin(TAU*(e.rate??5.4)*time);
          movement=weight*phase*(e.vibrato??0)*.00057762;
          this.level=1-weight*(1-phase)*(e.tremolo??0)/200;
        }
        this.modes.tune(tuning * (1 + this.stretch + vibrato + movement));
      }
      this.stretch *= this.recovery;
      const impulse=this.pulse?.step();
      if (impulse) this.modes.excite(impulse);
      const wave = this.modes.step();
      // Snare wires rattle only while the rear membrane exceeds their gap.
      const collision = Math.max(0,Math.abs(wave) - .0015);
      this.rattle += .013 * (collision * this.snare - this.rattle);
      this.noise += this.contactTone * (this.white() - this.noise);
      this.low += .065 * (this.noise - this.low);
      const sound = wave + (this.noise - this.low) * (this.contact + 6 * this.rattle);
      this.contact *= this.contactDecay;
      this.envelope += this.attack * (1 - this.envelope);
      this.filter += tone * (this.envelope * sound - this.filter);
      this.release *= this.choke || this.age >= this.muteAt ? choke : lift;
      const fade = this.age > this.fade ? (this.end - this.age) / (this.end - this.fade) : 1;
      const signal=this.filter*this.release;
      const out=(this.contour ? this.contour.process(signal) : signal)*fade*this.level;
      left[i] += l * out;
      right[i] += r * out;
    }
    return this.age < this.end;
  }
}

function kitPitch(key:number, part:ReturnType<typeof kit>) {
  switch (part) {
    case 'kick': return key === 36 ? 58 : 50;
    case 'snare': return key === 37 ? 430 : key === 40 ? 214 : 186;
    case 'hat': return key === 46 ? 564 : 718;
    case 'cymbal': return key > 79 ? 1280 : 274 + (key - 49) * 9;
    case 'bell': return 510 + (key - 54) * 19;
    case 'block': return 740 + (key - 76) * 160;
    case 'tom': return 106 * 2 ** (clip(key - 41,-10,35) / 15);
  }
}

export class StruckModel {
  private voices: ImpactVoice[] = [];
  constructor(private rate:number) {}
  get size() { return this.voices.length; }
  press(channel:number, key:number, velocity:number, stroke:Stroke, touch?:Touch, clarity=0) {
    const s = stroke.struck;
    if (!s?.enabled || !s.blend || stroke.sampleOnly || !velocity) return;
    let old:ImpactVoice | undefined;
    for (let i=this.voices.length - 1; i>=0; i--) {
      const other = this.voices[i];
      if (other.id !== stroke.stringId || other.family !== s.family) continue;
      if (other.key === key) {
        old = other;
        this.voices.splice(i,1);
      } else if (s.family === 'drums' && other.key === 46 && (key === 42 || key === 44))
        other.lift(true);
      else if (s.family === 'piano') other.couple(key,velocity);
    }
    if (this.voices.length >= 64) this.voices.shift();
    this.voices.push(new ImpactVoice(this.rate, channel, key, velocity, stroke, s, touch, old, clarity));
  }
  lift(channel:number, key:number) {
    for (const voice of this.voices) if (voice.channel === channel && voice.key === key) voice.lift();
  }
  clear(channel:number) {
    for (let i=this.voices.length - 1; i>=0; i--)
      if (this.voices[i].channel === channel) this.voices.splice(i,1);
  }
  render(channels:readonly StringChannel[], master:number, slots:Map<number,number>,
    outputs:Float32Array[][], start:number, frames:number) {
    for (let i=this.voices.length - 1; i>=0; i--) {
      const voice = this.voices[i];
      const channel = channels[voice.channel];
      if (!channel || !voice.render(channel,master,outputs[slots.get(voice.channel) ?? 0],start,frames))
        this.voices.splice(i,1);
    }
  }
}
