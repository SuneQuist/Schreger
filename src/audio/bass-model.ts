import { ContourBlock, ContourVoice } from './contour-voice';
import { companionVelocity } from '../core/physical';
import { excitationLoad } from './excitation';
import { ReleaseContact, exciteString, stringStrain, tuneModes } from './string-excitation';
import { StringBridge, StringCircuit } from './string-circuit';
import { StringHand } from './string-hand';
import { StringProbe, type BassProbe, type StringExcitation } from './string-probe';
import { FretContact } from './fret-contact';
import { physicalResponse } from './physical-response';
import { activeStroke, presetFirst, presetModelGain, replacesSample, type Stroke } from './articulation';
import type { Touch } from './feel';
export type { BassProbe, StringExcitation } from './string-probe';

// Modal approximation of a stiff, damped string. Each pair is displacement
// and quadrature velocity. Moving the fret changes the rotation rate of the
// existing modes, so a connected gesture needn't trigger a new sample.
const MODES = 18;
const TAU = 2 * Math.PI;
const hz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);
const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));

// A fixed count of harmonics gives the lowest strings very little bandwidth.
// Allocate contiguous modes for a nominal bandwidth, with a CPU ceiling for
// low notes and a floor for treble. Actual frequencies include dispersion and
// are culled again in tune() for pitch changes at the current sample rate.
function evolvingModes(quality: 'eco' | 'standard' | 'high', fundamental: number) {
  if (quality === 'eco') return 16;
  return quality === 'high' ? clamp(Math.ceil(7000 / fundamental), 52, 112)
    : clamp(Math.ceil(3500 / fundamental), 36, 80);
}

// Select the nominal harmonic nearest a multiple of the *played* pitch.
// A companion sounding an octave up uses half the harmonic number.
// Ignore missing harmonics instead of retargeting the last mode in the bank.
// Never retune the fundamental or the extra sympathetic oscillator.
function modeIndex(harmonics: Float64Array, ratio:number, interval:number) {
  const harmonic=Math.round(ratio/2**(interval/12));
  return harmonic>1 ? harmonics.indexOf(harmonic) : -1;
}

// Pitched energy, brightness, extra loss per second, contact, collision,
// excitation rise (ms), centre of contact spectrum (Hz).
const profiles = {
  normal:   [0, 0, 0, 0, 0, 0, 0],
  finger:   [1, .17, .05, .13, .18, 8, 970],
  pick:     [.94, .72, .4, .64, .28, 1.6, 3700],
  slap:     [.89, .95, 1.05, 1.15, 1.15, .65, 1950],
  pop:      [1.12, 1, .6, .86, .9, .48, 4800],
  dead:     [.49, .74, 48, 1.82, .81, .55, 1640],
  hammer:   [.65, .21, .5, .26, .31, 3.2, 1750],
  pull:     [.76, .38, .24, .12, .12, 4.8, 1230],
  tap:      [.57, .41, 1.28, .65, .45, .97, 2300],
  slide:    [.81, .22, .23, .06, .12, 7, 1010],
  palmMute: [.82, .27, 8.5, .33, .09, 2.3, 1720]
} as const;

// Read the same resolved controller state as the sample voice. No additional
// pitch wheels or controllers are sent, including for polyphonic slides.
export interface StringChannel {
  midiControllers: Readonly<Int16Array>;
  systemParameters: { gain: number; isMuted: boolean; fineTune: number };
  midiParameters: { pitchWheel: number; pitchWheelRange: number; pressure: number };
}

class Resonator {
  private contour?:ContourVoice;
  private observer?: StringProbe;
  private playerVibrato: number;
  private hand?: StringHand;
  private circuit?: StringCircuit;
  private harmonics: Float64Array;
  private contactModel=false;
  private velocityPickup=false;
  private bridgeModes=0;
  private couplingSin=0;
  private couplingCos=1;
  private sympathetic=false;
  private sympathySin=0;
  private sympathyCos=1;
  bridge?: StringBridge;
  private x: Float64Array;
  private contact?: FretContact;
  private releasePatch?: ReleaseContact;
  private pickup?: Float64Array;
  private neckPickup?: Float64Array;
  private probePickup?: Float64Array;
  private attackTexture=0;
  private residualWeight = 0;
  private residualStep = 0;
  private prior = 0;
  private y: Float64Array;
  private re: Float64Array;
  private im: Float64Array;
  private decay: Float64Array;
  private ratios: Float64Array;
  private modes: number;
  private pan = 0;
  private delay?: Float32Array;
  private cursor = 0;
  private gate = Infinity;
  private end = Infinity;
  private fade = Infinity;
  private retire = Infinity;
  private clearance: number;
  private releaseContact = 0;
  private bend = 0;
  private bendTime = 1;
  private enhanced = false;
  private lastGap = 0;
  private age = 0;
  private fundamental: number;
  private lastFrequency = -1;
  private sourceInterval: number;
  private glide: number;
  private stretch: number;
  private compliance = 0;
  private strain = 0;
  private rng: number;
  private noise = 0;
  private low = 0;
  private body = 0;
  private collision = 0;
  private force: number;
  private impact: number;
  private scrape: number;
  private noiseCut: number;
  private buzz: number;
  private rise: number;
  private release = 1;
  private releaseRate = 1;
  private envelope = 0;
  private volume: number;
  private supportBuffer?: Float32Array;
  private returnStart = Infinity;
  private returnLength = 1;
  private presetHold = 0;
  private presetRamp = 0;
  private t60: number;
  private response: number;
  private strikeDecay: number;
  private buzzDecay: number;
  private contactDecay: number;
  private scrapeDecay: number;
  private previous: number | undefined;
  private filter = 0;
  private readonly liftRate: number;
  private levelMode=-1;
  private initialCorrection=0;
  private lateMode=-1;
  private lateChange=0;
  private lateRatio=0;
  private lateShift=0;
  readonly id: number;
  readonly stringId: string;
  constructor(private rate: number, public channel: number, public key: number,
    velocity: number, stroke: Stroke, touch?: Touch, old?: Resonator, readonly course = 0, probe?: BassProbe) {
    this.id = channel * 128 + key;
    this.stringId = stroke.stringId;
    const { kind, settings: s, from } = stroke;
    const physical = s.physical?.enabled ? physicalResponse(s.physical, course) : undefined;
    const b = physical?.b;
    const frets = physical && s.physical?.frets?.enabled ? s.physical.frets : undefined;
    const v = physical && s.physical?.vibration?.enabled ? s.physical.vibration : undefined;
    const circuit = physical && s.physical?.electronics;
    const e=stroke.expression;
    if (e) this.hand=new StringHand(e,stroke.mute,rate,touch?.release ?? 0,touch?.gesture);
    if (circuit && s.physical)
      this.circuit=new StringCircuit(circuit,rate,s.physical.strings.pickup,stroke.open,Math.min(24,stroke.fret));
    this.modes = v && physical && s.physical
      ? evolvingModes(s.physical.quality, hz(key + physical.interval)) : physical?.modes ?? MODES;
    this.harmonics = new Float64Array(this.modes);
    this.contactModel=!!(frets || v);
    this.velocityPickup=!!v && (stroke.electric ?? true);
    if (frets || v || circuit) this.pickup = new Float64Array(this.modes);
    if (this.circuit?.split) this.neckPickup = new Float64Array(this.modes);
    if (frets?.texture) this.attackTexture = frets.texture * .014;
    const size = this.modes + 1;
    const data = new Float64Array(6 * size);
    this.x = data.subarray(0, size);
    this.y = data.subarray(size, 2 * size);
    this.re = data.subarray(2 * size, 3 * size);
    this.im = data.subarray(3 * size, 4 * size);
    this.decay = data.subarray(4 * size, 5 * size);
    this.ratios = data.subarray(5 * size);

    // Damping is applied to the vibration, independently of how aggressively
    // the note was played. A hard dead strike still has a strong impact.
    const muted = this.hand?.damped ? undefined : stroke.mute ?? (kind === 'palmMute' ? 'palm' : kind === 'dead' ? 'dead' : undefined);
    const dead = muted === 'dead';
    const transition = stroke.transition ?? kind;
    // A connected finger gesture acts at the new fret. Preserve explicit
    // compound strikes such as a picked slide.
    const leftHand = v && from !== undefined && (!stroke.strike || stroke.strike==='finger') &&
      (transition==='hammer' || transition==='pull');
    const gesture = b && b.strike !== 'shared' ? b.strike : leftHand ? transition : stroke.strike ??
      (kind === 'normal' || (this.hand?.damped && kind==='dead') ? 'finger' : kind);
    const [level, bright, loss, contact, buzz, rise, centre] = profiles[gesture];
    const dampingLoss = dead ? 48 : muted === 'heavy' ? 21 : muted === 'palm' ? 8.5 : muted === 'light' ? 2.4 : 0;
    const highMute = dead && (physical || stroke.mute) ? 1 : muted === 'heavy' ? .92 : muted === 'palm' ? .74 : muted === 'light' ? .22 : 0;
    this.rng = (s.variation ? stroke.seed : 65537 * key + (frets || v ? 100 : velocity)) || 1;
    if (b && physical) {
      velocity = companionVelocity(velocity, b.velocity);
      this.pan = (b.pan + 12 * physical.spread) / 200;
      this.gate = Math.max(1, Math.round(rate * stroke.duration * b.duration / 100));
      // Delay the sound rather than the note-on. A connected fret change
      // transfers both the vibrating state and any audio still in flight.
      const offset = Math.round(rate * (b.offset + (course - 1) * .45) / 1000);
      if (offset > 0) {
        if (old?.delay?.length === offset) {
          this.delay = old.delay;
          this.cursor = old.cursor;
        } else this.delay = new Float32Array(offset);
      }
    }
    if (touch?.contour || touch?.fingerprint) this.contour=new ContourVoice(rate,key+(physical?.interval??0),
      touch.contour,touch.fingerprint,velocity,undefined,'model',key,this.delay?.length);
    const impulse = Math.min(1.48, (velocity / 127) ** .88 * (.4 + s.strength / 83) *
      (1 + this.white() * .23 * s.variation / 100));
    // The pair shares the strike effort above, but not the surface grains.
    if (course) this.rng = (this.rng ^ Math.imul(course, 0x9e3779b9)) || 1;
    const pad=excitationLoad(touch?.excitation,impulse);
    const displacement = impulse * (physical?.displacement ?? 1) * (pad?.work ?? 1);
    // A faster, deeper stroke compresses the contact patch. The shortened
    // excitation carries brighter partials with a faster envelope and more
    // initial energy in the contact noise.
    const load = Math.sqrt(impulse * displacement);
    const contactTime = (frets || v ? clamp((.78 / load) ** 1.12, .43, 2.4) : 1)*(pad?.duration ?? 1);
    const movement = v && touch ? clamp(((touch.velocity ?? 0)-(touch.attack ?? 0)*.8)/44,-1,1) : 0;
    const angle = (frets || v ? this.white() * s.variation / 100 : 0)+movement*.32;
    this.force = impulse;
    this.clearance = (physical?.clearance ?? .026) / (.56 + this.force);
    this.enhanced = !!physical;
    const fret = Math.min(24, stroke.fret);
    const gauge = clamp(2 ** ((36 - stroke.open) / 19), .48, 1.78);
    const tension = gauge ** 2 * 2 ** ((stroke.open - 36) / 6);
    const stiffness = (v ? .24 : 1) * (.000018 + .00045 * (s.stiffness / 100) ** 2) *
      gauge ** 2 * 2 ** (fret / 8) / clamp(tension, .62, 1.65) * (physical?.dispersion ?? 1);
    const position = .049 + .386 * s.position / 100 + .022 * angle;
    const colour = clamp(.15 + bright * .6 + .34 * impulse + (touch?.tone ?? 0) * .007 +
      (physical?.brightness ?? 0), .1, 1.35);
    const stringDamping = b?.damping ?? s.damping;
    // An open string loses less energy at the fixed nut than at a finger.
    const magnetic = this.circuit?.pull ?? 0;
    const baseLoss = (.46 + .25 * gauge + stringDamping ** 2 * .00045)*(v && !fret ? .82 : 1) + magnetic*.19;
    const damping = physical ? baseLoss * physical.damping + physical.internalLoss + Math.max(loss, dampingLoss)
      : baseLoss + Math.max(loss, dampingLoss);
    const linked = from !== undefined && !dead;
    const restrike = !!((frets || v) && old && !linked && !dead);
    const residualTransfer=v && old ? (old.key===key ? .009 : .0055) : .007;
    const retain = linked ? s.legato / 100 : restrike ? (frets?.residual ?? 32)*residualTransfer / (1 + .4 * load) : 0;
    this.playerVibrato = touch?.vibrato ? 2 ** (touch.vibrato / 1200) - 1 : 0;
    this.fundamental = hz(key + (physical?.interval ?? 0) + ((touch?.pitch ?? 0) + (physical?.detune ?? 0)) / 100);
    if (magnetic) this.fundamental *= 2 ** (-magnetic * 2.8 / 1200);
    this.sourceInterval = linked ? (from - key) / 12 : 0;
    this.glide = rate * (transition === 'slide' && linked ? Math.min(.19, stroke.duration * .7, .042 + .011 * Math.abs(from - key)) :
      linked ? .003 : 0);
    if (transition === 'bend') {
      this.bend = (stroke.bend ?? 2) / 12;
      this.bendTime = Math.max(1, rate * Math.min(.34, stroke.duration * .68));
    }
    this.stretch = (.0008 + .012 * buzz * impulse * impulse) / Math.sqrt(gauge) * (physical?.pitchRise ?? 1);
    if (v && physical) {
      // Only the short impact part of the pitch rise follows the hand.
      // The remaining tension follows the energy still on this string.
      this.stretch *= .8;
      this.compliance = .68 / (Math.sqrt(gauge) * physical.tension);
    }
    this.strikeDecay = Math.exp(-1 / (rate * .026 * contactTime));
    this.volume = replacesSample(stroke) ? 1 : s.blend / 100;
    if (b) this.volume *= b.volume / (100 * Math.sqrt(b.count));
    else if (presetFirst(stroke)) {
      // Keep simulating from note-on. Fade only the output. Compress the
      // hand-off for short gates and as blend approaches model solo.
      const scale = Math.max(0, Math.min(1, stroke.duration / .18, (1 - this.volume) * 4));
      this.presetHold = Math.round(rate * .04 * scale);
      this.presetRamp = Math.round(rate * .10 * scale);
      this.volume = presetModelGain(stroke);
      // The buffer acts on the rendered string, after the ramp. No shift
      // to the sampled attack, physical state, note-off or recorded score.
      const offset = stroke.supportDelay48 ?? 0;
      if (stroke.duration >= .8 && stroke.duration <= 3 && s.blend <= 75 && !touch?.contour &&
          stroke.supportRate===rate && stroke.supportVelocity===velocity &&
          !touch?.fingerprint && !touch?.excitation && !stroke.noteOffsets &&
          Number.isInteger(offset) && offset > 0 && offset <= 200 && offset % 25 === 0) {
        this.supportBuffer = new Float32Array(Math.max(1, Math.round(offset * rate / 48000)));
        // Known, isolated gates only. Ease back to the unshifted string
        // over 80 ms, ending 20 ms before the planned key lift.
        this.returnStart = Math.round((stroke.duration - .1) * rate);
        this.returnLength = Math.max(1,Math.round(.08 * rate));
      }
    }
    this.t60 = Math.min(14, 8 / damping + .14);
    if (physical) {
      this.end = Math.ceil(this.t60 * rate);
      this.fade = this.end - Math.ceil(.015 * rate);
      this.retire = this.end + (this.delay?.length ?? 0);
    }
    const lift = b ? .002 + .16 * (b.release / 100) ** 2 : .008 + .022 * (1 - s.damping / 100);
    this.liftRate = Math.exp(-1 / (rate * lift * (1 + (touch?.release ?? 0) / 100)));
    const attackMs = rise * (physical?.rise ?? 1) * contactTime + (b ? 65 * (b.attack / 100) ** 2 : 0);
    this.rise = 1 - Math.exp(-1000 / (rate * attackMs * (1 + (touch?.attack ?? 0) / 100)));
    const residual = (stroke.fromVelocity ?? velocity) / 127 * Math.exp(-damping * (stroke.fromAge ?? 0));
    // The string moves toward the frets on the positive axis. Lift a popped
    // string away from them and let it go from rest. Finger and pick release
    // with some initial motion, while a thumb slap is a velocity impulse.
    // Rotate only the new excitation, conserving its modal energy. A connected
    // string keeps its previous phase and can still be hit while vibrating.
    let liftAxis = !v ? 0 : gesture === 'pull' ? -.9 : gesture === 'pop' ? -1 : gesture === 'finger' ? -.8 : gesture === 'pick' ? -.4 : 0;
    if (pad) {
      // Rotate the newly released string toward the finger or fret. Leave
      // inherited modal phases of a legato or restruck string untouched.
      liftAxis=Math.sin(clamp(Math.asin(liftAxis)+pad.blend*(.72*pad.angle+.3*(1-pad.grip)), -Math.PI/2, Math.PI/2));
    }
    const speedAxis = Math.sqrt(1 - liftAxis * liftAxis);
    // The original model reserves three sparse upper modes. In the
    // extended bank the contiguous harmonics keep their phase and respond
    // to the same contact force throughout impact, sustain and release.
    for (let i = 0; i < this.modes; i++) {
      const sparse = physical && !v ? Math.max(0, i - this.modes + 4) : 0;
      const n = i + 1 + 3 * sparse * sparse;
      this.harmonics[i]=n;
      this.ratios[i] = n * Math.sqrt((1 + stiffness * n * n) / (1 + stiffness));
    }
    if (pad) {
      const impact=gesture==='tap'||gesture==='slap'||gesture==='hammer'||dead;
      this.releasePatch=new ReleaseContact(rate,this.harmonics,position,pad,impact,linked ? .38 : 1);
    }
    const length = (s.physical?.strings.scale ?? 34) / 34 * 2 ** (-fret / 12);
    if (v && physical) {
      // Reuse the initial x storage until the strike and residual are combined.
      exciteString(this.x, this.ratios, gesture, position, this.fundamental, rate, length,
        physical.rise * contactTime, load, physical.partialGain, touch?.tone ?? 0, highMute, pad);
    }
    for (let i=0; i<this.modes; i++) {
      const n = this.harmonics[i];
      let lossRate = damping * (1 + (n - 1) * (.095 + stringDamping * .0024 + highMute)) +
        n * n * .046 / colour + .18 * impulse;
      if (physical) {
        const overtoneLoss = damping * (n - 1) * (.095 + stringDamping * .0024) + (n * n - 1) * .046;
        lossRate = damping * (1 + highMute * (n - 1)) + physical.highLoss * overtoneLoss + .18 * impulse;
        if (frets) lossRate += .55 * load * load * (1 + .12 * (n - 1));
        if (v) {
          // A string loses energy through bending, winding and internal
          // drag. The upper register of a stiff bright wire can survive
          // much longer than the initial contact, even at a soft level.
          const flex = physical.highLoss*(.094*(n-1)+.0048*(n*n-1))*(.64+stringDamping*.006);
          lossRate=damping*(1+highMute*(n-1))+flex+.15*impulse+.29*load*load;
        }
      }
      this.decay[i] = Math.exp(-lossRate / (rate * (1 + (touch?.decay ?? 0) / 100)));
      let shape = this.x[i];
      if (!v) {
        const pluck = Math.sin(n * position * Math.PI) / Math.sin(position * Math.PI);
        shape = pluck / n ** (2.12 - colour * .43) * Math.exp(-(n - 1) * .07 / colour);
      }
      if (this.neckPickup && this.circuit) {
        this.pickup![i]=this.circuit.coilWeight(n,false);
        this.neckPickup[i]=this.circuit.coilWeight(n,true);
      } else if (this.pickup) this.pickup[i] = this.circuit?.weight(n) ?? 1;
      if (physical && n > 1) {
        const pickup = Math.sin(n * physical.pickup) / Math.max(.45, Math.sin(physical.pickup));
        if (this.pickup && !this.circuit) this.pickup[i] = pickup;
        if (!v) {
          const overtone = .055 * bright * impulse * Math.sin(n * position * Math.PI) / Math.sqrt(n);
          if (this.pickup) {
            const aperture = (n - 1) * .032 * contactTime * physical.rise;
            shape = (shape + overtone / contactTime) * physical.partialGain / (1 + aperture * aperture);
          } else shape = (shape + overtone) * physical.partialGain * pickup;
        }
      }
      if (e?.harmonic && !e.onset && n===2) shape+=.49*e.harmonic/100;
      const hit = dead && gesture !== 'dead' ? .43 : 1;
      const attack = .045 * level * displacement * hit * shape *
        (linked ? (e?.legato ? .025 : transition === 'slide' ? .04 : .34) * (1 - retain * .55) : 1);
      const energy = retain * (old?.release ?? 1);
      // Never map an old sparse harmonic into a different mode when
      // quality or the extended bank changed between successive notes.
      const k=old && (old.harmonics[i]===n ? i : old.harmonics.indexOf(n));
      const carry=old && k!==undefined && k>=0;
      this.y[i] = attack * speedAxis + energy * (carry ? old.y[k] : v && old ? 0 : .041 * residual * shape / n);
      this.x[i] = attack * liftAxis + (carry ? energy * old.x[k] : 0);
    }
    if ((frets || v || circuit) && physical && s.physical) {
      // Limit total modal energy, including that retained through unusually
      // dense legato runs. The solver can exchange this energy but cannot
      // add to it. A sympathetic mode is computed separately below.
      let energy = 0;
      for (let i=0; i<this.modes; i++) energy += this.x[i] ** 2 + this.y[i] ** 2;
      if (energy > .018) {
        const trim = Math.sqrt(.018 / energy);
        for (let i=0; i<this.modes; i++) { this.x[i] *= trim; this.y[i] *= trim; }
      }
      const pressure = s.physical.contact.impact / 50;
      if (frets && pressure) this.contact = new FretContact(frets, rate, this.ratios, physical.clearance, fret,
        (.28 + frets.direction / 100 + angle * .12) * (.44 + .48 * buzz) * (pad ? 1+.47*pad.angle*pad.blend : 1),
        pressure*(1+movement*.12), 1 / Math.sqrt(physical.rise), physical.roughness, !!v, !!probe && probe.excitation.length<128, v ? physical.partialGain : undefined);
      if (restrike) {
        this.prior = old.filter * old.release * old.envelope;
        this.residualWeight = 1;
        this.residualStep = Math.exp(-1 / (rate * .00065));
      }
    }
    const ratio = hz((stroke.neighbour ?? stroke.open) + (physical?.interval ?? 0)) / this.fundamental;
    const partial = clamp(Math.round(1 / ratio), 1, 4);
    this.ratios[this.modes] = ratio;
    this.decay[this.modes] = Math.exp(-(.92 + damping * .75) / rate);
    if (v && physical) {
      // The uncoupled neighbour starts at rest. Its response is driven
      // only by the actual string displacement and bridge transfer.
      const sympathy=.0025*physical.sympathy;
      const time=bridgeInterval(rate)/rate;
      const exchange=time*(.4+physical.sympathy*.65)*16*v.coupling*.01;
      this.couplingSin=Math.sin(exchange);
      this.couplingCos=Math.cos(exchange);
      this.sympathySin=Math.sin(sympathy*time*1700);
      this.sympathyCos=Math.cos(sympathy*time*1700);
    }
    if (touch?.contour && v && physical)
      this.adjustModes(touch.contour,physical.interval);
    this.hand?.prepare(this.decay,this.harmonics);
    this.y[this.modes] = v ? 0 : .0023 * impulse * Math.exp(-14 * Math.abs(1 - ratio * partial)) * (physical?.sympathy ?? 1);
    this.impact = .075 * (dead && gesture !== 'dead' ? contact + .8 : contact) * impulse * s.contact / 100 *
      (physical?.contact ?? 1) / contactTime;
    this.releaseContact = dead ? 0 : .055 * impulse * (physical?.release ?? 0);
    this.buzz = buzz * s.buzz / 100 * impulse * (physical?.fretGain ?? 1);
    this.scrape = .036 * impulse * s.friction / 100 * (transition === 'slide' && linked ?
      Math.min(1.3, .25 + Math.abs(from - key) * .09) : transition === 'pull' ? .38 : .065) *
      (physical?.scrape ?? 1);
    this.noiseCut = 1 - Math.exp(-TAU * centre * (.63 + .54 * impulse) * (physical?.noisePitch ?? 1) / (rate * contactTime));
    const impactDuration = dead ? .022 : gesture === 'pop' ? .006 : .011;
    this.contactDecay = Math.exp(-1 / (rate * impactDuration * (physical?.noiseTime ?? 1) * contactTime));
    this.scrapeDecay = Math.exp(-1 / Math.max(rate * .018, this.glide * .68));
    this.buzzDecay = Math.exp(-1 / (rate * (.017 + .047 * impulse)));
    this.response = 1 - Math.exp(-TAU * 1260 / rate);
    if (old) {
      this.envelope = retain * old.envelope;
      this.filter = old.filter * old.release * retain;
    }
    if (probe) {
      // Partial diagnostics show the signed spatial sum before nonlinear
      // sensing. The waveform tap carries the actual two-coil response.
      if (this.neckPickup) this.probePickup=this.harmonics.map(n=>this.circuit!.weight(n));
      // Bound the detailed records on long passages. The signal taps keep
      // operating for all notes, including companion strings.
      let report: StringExcitation | undefined;
      if (probe.excitation.length < 128) {
        report = { key, open: stroke.open, fret: stroke.fret, course, velocity, gesture, position,
          riseMs: attackMs * (1 + (touch?.attack ?? 0) / 100), displacement: 0, speed: 0,
          modes: this.modes, highestHz: 0, impacts: 0, partials: [],
          evolving: !!v, frets: !!this.contact, spatial: !!this.pickup, electronics: !!this.circuit };
        probe.excitation.push(report);
      }
      this.observer = new StringProbe(this.x, this.y, report, {
        quality:s.physical?.quality, contact:this.contact?.diagnostics, y:this.y, fretEnabled:!!frets,
        impact:s.physical?.contact.impact, velocityPickup:this.velocityPickup
      });
    }
  }
  private adjustModes(s:NonNullable<Touch['contour']>,interval:number) {
    const cents=this.course?s.partnerTune:s.mainTune;
    const gain=this.course?s.partnerLevel:s.mainLevel;
    const decay=this.course?s.partnerDecay:s.mainDecay;
    const late=this.course?s.partnerLate:s.mainLate;
    if (!(cents||gain||decay||late||s.lateTune))return;
    const slot=modeIndex(this.harmonics,s.modeRatio??16,interval);
    const tail=modeIndex(this.harmonics,s.lateRatio??32,interval);
    // Keep the modes ordered even at the upper end of a dense bank.
    // Neighbouring independently adjusted modes each have half the gap.
    const shifted=(i:number,ct:number,other:number)=>{
      const r=this.ratios[i], j=i+Math.sign(ct);
      const target=r*2**(clamp(ct,-60,60)/1200);
      if (j>=this.modes)return target;
      const limit=r+(this.ratios[j]-r)*(j===other ? .49 : .95);
      return ct<0?Math.max(target,limit):Math.min(target,limit);
    };
    const db=slot>=0 ? clamp(gain||0,-12,12) : 0;
    if (tail>=0) {
      // The late group only changes the pickup weight and instantaneous
      // frequency. Reuse the vibration already present and preserve phase.
      // If the targets coincide, the primary tuning takes precedence.
      const current=slot===tail?db:0;
      const sum=clamp(current+(late||0),-18,18);
      this.lateChange=10**((sum-current)/20)-1;
      if (s.lateTune && !(slot===tail && cents)) {
        this.lateRatio=this.ratios[tail];
        this.lateShift=shifted(tail,s.lateTune,cents?slot:-1)-this.lateRatio;
      }
      if (this.lateChange||this.lateShift)this.lateMode=tail;
    }
    if (slot>=0) {
      if (cents)this.ratios[slot]=shifted(slot,cents,s.lateTune?tail:-1);
      if (decay)this.decay[slot]**=1/(1+clamp(decay,-60,100)*.01);
      if (db) {
        const scale=10**(db/20);
        // Introduce the pickup change after contact. Keep the oscillator
        // running at its selected tuning and decay throughout the attack.
        this.levelMode=slot;
        this.initialCorrection=1/scale-1;
        if (this.pickup)this.pickup[slot]*=scale;
        if (this.neckPickup)this.neckPickup[slot]*=scale;
      }
    }
  }
  private handover() {
    // Use the delivered clock even for a companion with an onset delay.
    const u=clamp(((this.age+(this.delay?.length??0))/this.rate-.1)/.055,0,1);
    return u*u*(3-2*u);
  }
  get coupled() { return !!this.pickup; }
  couple(clock:number) {
    if (this.bridgeModes && this.bridge && this.release>.001 && this.couplingSin) {
      const damp=this.release;
      this.bridge.connect(clock,this.y,this.bridgeModes,this.couplingSin*damp,1-(1-this.couplingCos)*damp);
    }
    if (this.sympathetic && this.sympathySin) {
      const y=this.y[this.modes];
      this.y[this.modes]=this.sympathyCos*y+this.sympathySin*this.y[0];
      this.y[0]=this.sympathyCos*this.y[0]-this.sympathySin*y;
    }
  }
  private white() {
    let v = this.rng;
    v ^= v << 13; v ^= v >>> 17; v ^= v << 5;
    this.rng = v;
    return v / 2147483648;
  }
  releaseKey(fast = false) {
    const action=this.hand?.release;
    if (!fast && action==='ring') return;
    if (!fast && this.releaseRate === 1 && action==='finger') {
      const contact=Math.min(1,26*Math.hypot(this.x[0],this.y[0]));
      this.scrape+=.022*contact;
      this.scrapeDecay=Math.exp(-1/(.016*this.rate));
      this.y[1]+=this.x[0]*.1;
      this.x[0]*=.9;
    }
    if (!fast && action!=='choke' && this.releaseRate === 1 && this.releaseContact) {
      // The lifting finger interrupts the remaining motion. Even a silent
      // string can make a small key-up sound, but a ringing string scrapes.
      const moving = this.pickup ? .24 + Math.min(1, 24 * Math.hypot(this.x[0], this.y[0])) : 1;
      this.impact += moving * this.releaseContact / (1 + this.age / this.rate);
    }
    const releaseRate=this.hand && action && action!=='natural'?this.hand.rateAtLift:this.liftRate;
    this.releaseRate = Math.min(this.releaseRate, fast ? Math.exp(-1 / (.0018 * this.rate)) : releaseRate);
    if (this.enhanced) {
      const remaining = Math.ceil(Math.log(.00008 / this.release) / Math.log(this.releaseRate));
      this.retire = Math.min(this.retire, this.age + Math.max(0, remaining) + (this.delay?.length ?? 0));
    }
  }
  private tune(freq: number) {
    if (Math.abs(freq - this.lastFrequency) < .00004 && !this.hand?.changed) return;
    this.lastFrequency = freq;
    const audible = tuneModes(freq, this.rate, this.ratios, this.decay, this.x, this.y, this.re, this.im);
    this.contact?.tune(TAU * freq / this.rate, audible);
    this.releasePatch?.tune(audible);
    this.observer?.tune(freq, audible, this.rate, this.harmonics, this.ratios, this.decay, this.probePickup ?? this.pickup);
    if (this.bridge) {
      const limit=this.rate*.32/bridgeInterval(this.rate);
      this.bridgeModes=0;
      while (this.bridgeModes<Math.min(4,audible) && freq*this.ratios[this.bridgeModes]<limit) this.bridgeModes++;
      this.sympathetic=!!audible && freq*this.ratios[this.modes]<limit;
    }
  }
  private output(value:number,age:number){
    if (this.presetRamp && age < this.presetHold + this.presetRamp) {
      const t = Math.max(0, (age - this.presetHold) / this.presetRamp);
      value *= t * t * (3 - 2 * t);
    }
    if(age>this.fade)value*=Math.max(0,(this.end-age)/(this.end-this.fade));
    // A companion delay also affects its lifetime. Give this audition
    // its own ring buffer so the original release and retirement are intact.
    const delay = this.delay ?? this.supportBuffer;
    if(!delay || age>=this.returnStart+this.returnLength)return value;
    const delayed=delay[this.cursor];
    delay[this.cursor]=value;
    if(++this.cursor===delay.length)this.cursor=0;
    if (age <= this.returnStart) return delayed;
    const t = (age-this.returnStart)/this.returnLength;
    return delayed + (value-delayed)*t*t*(3-2*t);
  }
  render(ch: StringChannel, master: number, [left, right]: Float32Array[], start: number, count: number,
    scratch:ContourBlock, probe?: BassProbe, offset = 0) {
    const cc = ch.midiControllers, param = ch.midiParameters, system = ch.systemParameters;
    const bend = (param.pitchWheel - 8192) * param.pitchWheelRange / 8192;
    const target = this.fundamental * 2 ** ((bend + system.fineTune / 100) / 12);
    const pan = clamp(cc[10] / 16256 + this.pan, 0, 1) * Math.PI / 2;
    const gain = system.isMuted ? 0 : master * system.gain * this.volume *
      ((cc[7] / 12800) * (cc[11] / 16256)) ** 2 * (cc[67] >= 8192 ? .72 : 1);
    const tone = 1 - Math.exp(-TAU * (480 + 16000 * (cc[74] / 16256) ** 2) / this.rate);
    const l = gain * Math.cos(pan), r = gain * Math.sin(pan);
    const mod = cc[1] / 16256 * .012 + param.pressure / 127 * .003;
    const { x, y, re, im, pickup, neckPickup } = this;
    const batch=this.contour && count>=16 ? this.contour : undefined;
    let pending=0;
    for (let i = start; i < start + count; i++, this.age++) {
      // Retire at the same sample even when a neighbouring event splits a block.
      if (this.age >= this.retire) return false;
      if (this.age === this.gate) this.releaseKey();
      if (!(this.age % 16)) {
        this.hand?.step(this.age,this.decay);
        const t = this.age < this.glide ? this.age / this.glide : 1;
        const slide = this.hand && this.glide ? 1-this.hand.travel(this.glide) : 1 - t * t * (3 - 2 * t);
        const depth = this.playerVibrato
          ? mod + this.playerVibrato * Math.min(1,this.age / (.26 * this.rate)) : mod;
        const vibrato = depth ? depth * Math.sin(this.age * TAU * 5.3 / this.rate) : 0;
        const u = Math.min(1, this.age / this.bendTime);
        const bendPitch=this.hand ? this.bend*this.hand.travel(this.bendTime)+this.hand.bend : this.bend * u * u * (3 - 2 * u);
        const pitch = target * 2 ** (this.sourceInterval * slide + bendPitch);
        const shift = 1 + this.stretch + vibrato;
        if (this.compliance) {
          if (!(this.age % 64)) this.strain = stringStrain(x, y, this.harmonics, this.ratios, this.compliance, this.release);
          this.observer?.freePitch(this.age, pitch, shift, this.rate, this.harmonics, this.ratios,
            this.decay, this.compliance, this.release, this.hand?.changed);
        }
        if (this.lateShift) {
          const ratio=this.lateRatio+this.lateShift*this.handover();
          // A stable root would otherwise leave the rotation cache intact.
          if (ratio!==this.ratios[this.lateMode])this.lastFrequency=-1;
          this.ratios[this.lateMode]=ratio;
        }
        this.tune(pitch * (shift + this.strain));
      }
      this.stretch *= this.strikeDecay;
      let wave = 0, neck = 0;
      for (let n = 0; n <= this.modes; n++) {
        const a = x[n] * re[n] + y[n] * im[n];
        y[n] = y[n] * re[n] - x[n] * im[n];
        x[n] = a;
        // Magnetic sensing sees transverse speed. Read it at the end of
        // free flight, before the next contact impulse. Signed weights
        // retain the pickup nulls and the phase of each contributing mode.
        const sensed = this.velocityPickup ? y[n] : a;
        wave += pickup && n < this.modes ? sensed * pickup[n] : sensed;
        if (neckPickup) neck += n < this.modes ? sensed * neckPickup[n] : sensed;
      }
      if (this.initialCorrection && pickup) {
        const n=this.levelMode;
        const u=clamp(((this.age+(this.delay?.length??0))/this.rate-.012)/.023,0,1);
        const change=(this.velocityPickup?y[n]:x[n])*this.initialCorrection*(1-u*u*(3-2*u));
        wave+=change*pickup[n];
        if (neckPickup)neck+=change*neckPickup[n];
        if (u===1)this.initialCorrection=0;
      }
      if (this.lateChange && pickup) {
        const n=this.lateMode;
        const change=(this.velocityPickup?y[n]:x[n])*this.handover()*this.lateChange;
        wave+=change*pickup[n];
        if (neckPickup)neck+=change*neckPickup[n];
      }
      if (neckPickup) wave=this.circuit!.sense(wave,neck);
      const noise = this.white();
      this.noise += this.noiseCut * (noise - this.noise);
      this.low += this.response * .46 * (noise - this.low);
      const band = this.noise - this.low;
      let drag=0;
      if (this.releasePatch) {
        drag=this.releasePatch.step(y);
        if (this.releasePatch.done) this.releasePatch=undefined;
      }
      if (this.contactModel) {
        this.collision = this.contact?.scatter(x,y,this.release,band) ?? 0;
      } else {
        // One-sided nonlinear contact at the fret. Differentiate displacement
        // beyond the clearance to avoid adding DC to the resonating string.
        const gap = wave - this.clearance;
        let collision = Math.max(0, gap);
        if (this.enhanced) {
          // First-order antiderivative antialiasing of the unilateral contact.
          // This is the exact average of max(0, gap) over a linear sample step.
          const last = this.lastGap;
          if (gap > 0 && last > 0) collision = .5 * (last + gap);
          else if (gap > 0 || last > 0) collision = .5 * Math.max(gap, last) ** 2 / Math.abs(gap - last);
          this.lastGap = gap;
        }
        const edge = collision - (this.previous ?? 0);
        this.previous = collision;
        this.collision += this.response * (edge * 16 - this.collision);
      }
      this.body += this.response * (this.low - this.body);
      const sound = wave + this.buzz * (this.contactModel ? 4 * this.collision : this.collision + .014 * band) +
        this.impact * (band + .62 * this.body + this.attackTexture * (noise-this.noise)) + this.scrape * band + drag * band;
      if (!this.contactModel) this.buzz *= this.buzzDecay;
      this.impact *= this.contactDecay;
      this.scrape *= this.scrapeDecay;
      this.envelope += this.rise * (1 - this.envelope);
      this.release *= this.releaseRate;
      if (probe) this.observer?.sample(probe, offset+i, re, im, x, wave, this.release, l, r, this.contact?.impacts ?? 0);
      this.filter += tone * (sound - this.filter);
      let value = this.filter * this.envelope * this.release;
      if (this.hand) value*=this.hand.modulation;
      if (this.residualWeight > .00001) {
        value += (this.prior - value) * this.residualWeight;
        this.residualWeight *= this.residualStep;
      }
      if (probe?.circuitIn) {
        probe.circuitIn[0][offset+i] += l * value;
        probe.circuitIn[1][offset+i] += r * value;
      }
      if (this.circuit) value=this.circuit.process(value);
      // Pickups compress very large excursions. Keep the low-level region
      // linear and the slope continuous at the knee, including on release.
      if (pickup && Math.abs(value) > .14) {
        const excess = Math.abs(value) - .14;
        value = Math.sign(value) * (.14 + .09 * excess / (.09 + excess));
      }
      if(batch){
        // The contour is downstream of all physical feedback and probes.
        // Finish it before a string can retire, exchange energy, or return
        // to the host. Short spans (including bridge steps) stay scalar.
        const data=scratch.data;
        data[pending++]=value;
        if(pending===data.length || i+1===start+count || this.age+1>=this.retire){
          batch.processBlock(scratch,pending);
          for(let j=0;j<pending;j++){
            const earlier=pending-1-j;
            const sample=this.output(data[j],this.age-earlier);
            left[i-earlier]+=l*sample;
            right[i-earlier]+=r*sample;
          }
          pending=0;
        }
      } else {
        value=this.output(this.contour ? this.contour.process(value) : value,this.age);
        left[i] += l * value;
        right[i] += r * value;
      }
    }
    // A companion delay may still contain the end of a short release.
    return this.enhanced ? this.age < this.retire : this.release > .00008 && this.age < this.t60 * this.rate;
  }
}

// Exchange only the lowest partials at the bridge, below its control
// Nyquist limit, and use an instrument clock independent of block length.
const bridgeInterval = (rate:number) => Math.max(1,Math.floor(rate/4000));

// Bounded polyphony, keyed by physical string, independent of channel leases.
// The same engine is used for audition, transport, analyzer and WAV capture.
export class BassModel {
  private voices: Resonator[] = [];
  private readonly scratch=new ContourBlock();
  private clock=0;
  constructor(private rate: number) {}
  get size() { return this.voices.length; }
  press(channel: number, key: number, velocity: number, stroke: Stroke, touch?: Touch, probe?: BassProbe) {
    if (stroke.struck || stroke.sustained || stroke.sampleOnly || !stroke.settings.enabled || !stroke.settings.blend || !velocity) return;
    if (!this.voices.length) this.clock=0;
    const physical = stroke.settings.physical;
    const c = physical?.enabled && !stroke.companionSample ? physical.companion : undefined;
    const dead = (stroke.kind === 'dead' || stroke.mute === 'dead') &&
      !stroke.expression?.delay && !stroke.expression?.fade && stroke.expression?.pressure!==0;
    const count = c?.enabled && c.volume && !dead ? c.count : 0;
    const v=physical?.enabled && physical.vibration?.enabled ? physical.vibration : undefined;
    const restrike = physical?.enabled && (physical.frets?.enabled ? physical.frets.residual > 0 : !!v);
    let bridge: StringBridge | undefined;
    if (v) {
      const id=stroke.stringId.slice(0,Math.max(0,stroke.stringId.lastIndexOf('/')))+'#'+v.body;
      bridge=this.voices.find(v=>v.bridge?.id===id)?.bridge ?? new StringBridge(id,this.rate,bridgeInterval(this.rate),v);
    }
    const previous: Resonator[] = [];
    for (let i = this.voices.length - 1; i >= 0; i--) {
      const other = this.voices[i];
      if (other.stringId !== stroke.stringId) continue;
      if (!dead && other.course <= count && !previous[other.course] &&
          (stroke.from === other.key || (restrike && stroke.from === undefined && other.coupled))) {
        previous[other.course] = other;
        this.voices.splice(i, 1);
      } else other.releaseKey(true);
    }
    if (!activeStroke(stroke)) return;
    for (let course = 0; course <= count; course++) {
      if (this.voices.length >= 96) this.voices.shift();
      const string=new Resonator(this.rate, channel, key, velocity, stroke, touch, previous[course], course, probe);
      string.bridge=bridge;
      this.voices.push(string);
    }
  }
  lift(channel: number, key: number) {
    for (const voice of this.voices) if (voice.id === channel * 128 + key) voice.releaseKey();
  }
  clear(channel: number) {
    for (let i = this.voices.length - 1; i >= 0; i--)
      if (this.voices[i].channel === channel) this.voices.splice(i, 1);
  }
  render(channels: readonly StringChannel[], master: number, slots: Map<number, number>,
    outputs: Float32Array[][], start: number, frames: number, probe?: BassProbe, offset = 0) {
    const period=bridgeInterval(this.rate);
    let coupled=false;
    for (let i=0;i<this.voices.length;i++) if (this.voices[i].bridge) { coupled=true; break; }
    while (frames>0) {
      const length=coupled ? Math.min(frames,period-this.clock%period) : frames;
      for (let i=this.voices.length-1; i>=0; i--) {
        const voice=this.voices[i], channel=channels[voice.channel];
        if (!channel || !voice.render(channel,master,outputs[slots.get(voice.channel) ?? 0],start,length,this.scratch,probe,offset))
          this.voices.splice(i,1);
        else if (voice.bridge && (this.clock+length)%period===0) voice.couple(this.clock+length);
      }
      this.clock+=length;
      start+=length;
      frames-=length;
    }
  }
}
