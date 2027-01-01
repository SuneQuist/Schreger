import type { DynamicsProbe } from './probe';
import { coefficients, defaultProcessing, eqCompensation, hasProcessing, type EqBand, type ProcessingSettings,
  type MeterReading } from '../core/processing';
import { Compressor, Limiter } from './dynamics';
import { amplitude, db, KWeight, Loudness, Peak4x, PEAK_TAPS, StereoBiquad } from './levels';

const clean = defaultProcessing();

// Morph two stable paths instead of interpolating the poles of high-Q
// filters or discarding ringing state on an abrupt filter-type change.
class Band {
  private current?: StereoBiquad;
  private before?: StereoBiquad;
  private mix = 1;
  private step: number;
  left = 0;
  right = 0;
  constructor(private rate: number) {
    this.step = 1 / Math.round(rate * .007);
  }
  set(band: EqBand | undefined, initial: boolean) {
    const c = band?.enabled ? coefficients(band, this.rate) : undefined;
    const active = c && !(c[0] === 1 && c[1] === 0 && c[2] === 0 && c[3] === 0 && c[4] === 0);
    if (!active && !this.current) return;
    if (active && this.current && c.every((v, i) => this.current!.c[i] === v)) return;
    if (this.mix > .5) this.before = this.current;
    this.current = active ? new StereoBiquad(c) : undefined;
    this.mix = initial ? 1 : 0;
    if (initial) this.before = undefined;
  }
  reset() {
    this.mix = 1;
    this.current?.reset();
    this.before = undefined;
  }
  get active() { return !!this.current || this.mix < 1; }
  filter(l: number, r: number) {
    this.current?.filter(l, r);
    this.left = this.current?.left ?? l;
    this.right = this.current?.right ?? r;
    if (this.mix < 1) {
      this.before?.filter(l, r);
      this.mix = Math.min(1, this.mix + this.step);
      this.left += ((this.before?.left ?? l) - this.left) * (1 - this.mix);
      this.right += ((this.before?.right ?? r) - this.right) * (1 - this.mix);
      if (this.mix === 1) this.before = undefined;
    }
  }
}

export class StereoProcessor {
  private bands: Band[];
  private compressor: Compressor;
  private limiter: Limiter;
  private gain = 1;
  private target = 1;
  private wetWeight: KWeight;
  private dryWeight: KWeight;
  private dryEnergy = 0;
  private wetEnergy = 0;
  private dryMatch = 1;
  private match = 1;
  private dry = false;
  private blend = 0;
  private smooth: number;
  private energyStep: number;
  private matchStep: number;
  private initial = true;
  private observe = true;
  private loudness: Loudness;
  private monitorWeight: KWeight;
  private peak4 = new Peak4x();
  private measureTruePeak = true;
  private configured = false;
  private transparent = true;
  private input = 0;
  private compressorInput = 0;
  private compressorOutput = 0;
  private limiterInput = 0;
  private output = 0;
  private intersample = 0;
  private compressorReduction = 0;
  private limiterReduction = 0;
  private power = 0;
  private samples = 0;

  constructor(private rate: number) {
    this.bands = Array.from({ length: 6 }, () => new Band(rate));
    this.compressor = new Compressor(rate);
    this.limiter = new Limiter(rate);
    this.smooth = 1 - Math.exp(-1 / (rate * .004));
    this.energyStep = 1 - Math.exp(-1 / (rate * .8));
    this.matchStep = 1 - Math.exp(-1 / (rate * .12));
    this.wetWeight = new KWeight(rate);
    this.dryWeight = new KWeight(rate);
    this.monitorWeight = new KWeight(rate);
    this.loudness = new Loudness(rate);
  }

  // This is the display-only interpolator. Limiter.next has its own,
  // independent detector that is always active for true-peak limiting.
  set truePeakDisplay(enabled:boolean) {
    if(this.measureTruePeak === enabled)return;
    this.measureTruePeak=enabled;
    this.intersample=0;
  }

  get monitoring() { return this.observe; }
  set monitoring(value: boolean) {
    if (this.observe === value) return;
    this.observe = value;
    this.resetMeters();
  }

  set(settings: ProcessingSettings = clean) {
    // After any live change the full chain owns the state until reset.
    // Even switching an effect off can leave a crossfade or gain ramp.
    this.configured = hasProcessing(settings);
    if (this.configured) this.transparent = false;
    const eq = settings.eq;
    this.bands.forEach((stage, i) => stage.set(eq.enabled ? eq.bands[i] : undefined, this.initial));
    this.target = amplitude(eqCompensation(eq, this.rate));
    if (this.initial) this.gain = this.target;
    this.compressor.set(settings.compressor, this.initial);
    this.limiter.set(settings.limiter, this.initial);
  }

  compare(dry: boolean) {
    this.dry = dry;
    if (dry) this.transparent = false;
  }

  private clearInterval() {
    this.input = this.output = this.intersample = this.power = this.samples = 0;
    this.compressorInput = this.compressorOutput = this.limiterInput = 0;
    this.compressorReduction = this.limiterReduction = 0;
  }

  resetMeters() {
    this.clearInterval();
    this.monitorWeight.reset();
    this.loudness.reset();
    this.peak4.reset();
  }

  reset() {
    this.resetMeters();
    this.bands.forEach(b => b.reset());
    this.compressor.reset();
    this.limiter.reset();
    this.gain = this.target;
    this.dryWeight.reset();
    this.wetWeight.reset();
    this.dryEnergy = this.wetEnergy = 0;
    this.match = this.dryMatch = 1;
    this.blend = this.dry ? 1 : 0;
    this.transparent = !this.configured && !this.dry;
    this.initial = true;
  }

  // In the default master chain the same sample passes every insert.
  // Compute one peak instead of five. Keep the two loudness histories and
  // match gain current for a later A/B or live settings change.
  private pass(left: Float32Array, right: Float32Array, outL: Float32Array, outR: Float32Array,
    dryL:Float32Array, dryR:Float32Array) {
    let peak = 0;
    let { dryEnergy, wetEnergy, match, power } = this;
    const { energyStep, matchStep, dryMatch, dryWeight, wetWeight, loudness, monitorWeight } = this;
    for (let i=0;i<left.length;i++) {
      const l=left[i], r=right[i];
      dryEnergy += (dryWeight.power(dryL[i],dryR[i])-dryEnergy)*energyStep;
      wetEnergy += (wetWeight.power(l,r)-wetEnergy)*energyStep;
      match += (dryMatch-match)*matchStep;
      peak = Math.max(peak,Math.abs(l),Math.abs(r));
      power += (l*l+r*r)*.5;
      loudness.add(monitorWeight.power(l,r));
    }
    for (let i=Math.max(0,left.length-PEAK_TAPS);i<left.length;i++) this.peak4.push(left[i],right[i]);
    outL.set(left);
    outR.set(right);
    this.dryEnergy=dryEnergy;
    this.wetEnergy=wetEnergy;
    this.match=match;
    this.power=power;
    this.input=Math.max(this.input,peak);
    this.compressorInput=Math.max(this.compressorInput,peak);
    this.compressorOutput=Math.max(this.compressorOutput,peak);
    this.limiterInput=Math.max(this.limiterInput,peak);
    this.output=Math.max(this.output,peak);
  }

  // The optional dry pair can be tapped ahead of other instrument processing.
  // A/B is local monitoring. Both paths share the final limiter.
  process(left: Float32Array, right: Float32Array, outL: Float32Array, outR: Float32Array,
    dryL?: Float32Array, dryR?: Float32Array, probe?:DynamicsProbe, frame=0) {
    this.initial = false;
    const bands = this.bands;
    const dryTarget = this.dry ? 1 : 0;
    const eq = bands[0].active || bands[1].active || bands[2].active ||
      bands[3].active || bands[4].active || bands[5].active;
    if (this.transparent && this.observe && !this.measureTruePeak && !probe &&
        dryL?.length === left.length && dryR?.length === left.length) {
      this.pass(left,right,outL,outR,dryL,dryR);
    } else for (let i = 0; i < left.length; i++) {
      const rawL = dryL?.[i] ?? left[i], rawR = dryR?.[i] ?? right[i];
      let l = left[i], r = right[i];
      if (this.observe) this.input = Math.max(this.input, Math.abs(l), Math.abs(r));
      if (eq) {
        for (let j = 0; j < bands.length; j++) {
          const stage = bands[j];
          if (!stage.active) continue;
          stage.filter(l, r);
          l = stage.left; r = stage.right;
        }
      }
      this.gain += (this.target - this.gain) * this.smooth;
      l *= this.gain; r *= this.gain;
      if (this.observe) this.compressorInput = Math.max(this.compressorInput, Math.abs(l), Math.abs(r));
      if(probe){probe.eq[0][frame+i]=l;probe.eq[1][frame+i]=r;}
      const gain = this.compressor.gain(l, r);
      l *= gain; r *= gain;
      if (this.observe) this.compressorOutput = Math.max(this.compressorOutput, Math.abs(l), Math.abs(r));
      if(probe){probe.compressor[0][frame+i]=l;probe.compressor[1][frame+i]=r;}
      this.dryEnergy += (this.dryWeight.power(rawL, rawR) - this.dryEnergy) * this.energyStep;
      this.wetEnergy += (this.wetWeight.power(l, r) - this.wetEnergy) * this.energyStep;
      this.match += (this.dryMatch - this.match) * this.matchStep;
      this.blend += (dryTarget - this.blend) * this.smooth;
      if (this.blend > 1e-8) {
        l += (rawL * this.match - l) * this.blend;
        r += (rawR * this.match - r) * this.blend;
      }
      if (this.observe) this.limiterInput = Math.max(this.limiterInput, Math.abs(l), Math.abs(r));
      this.limiter.next(l, r);
      l = outL[i] = this.limiter.left;
      r = outR[i] = this.limiter.right;
      if (this.observe) {
        this.output = Math.max(this.output, Math.abs(l), Math.abs(r));
        if (this.measureTruePeak) this.intersample = Math.max(this.intersample, this.peak4.next(l, r));
        else if (i>=left.length-PEAK_TAPS) this.peak4.push(l,r);
        this.power += (l * l + r * r) * .5;
        this.compressorReduction = Math.max(this.compressorReduction, this.compressor.reduction);
        this.limiterReduction = Math.max(this.limiterReduction, this.limiter.reduction);
        this.loudness.add(this.monitorWeight.power(l, r));
      }
    }
    if (this.observe) this.samples += left.length;
    if (this.dryEnergy > 1e-8 && this.wetEnergy > 1e-8)
      this.dryMatch = Math.min(7.943282, Math.max(.125893, Math.sqrt(this.wetEnergy / this.dryEnergy)));
  }

  // Peak, RMS and reduction readings cover the last report interval.
  // Loudness windows and integrated gating persist until a transport reset.
  meters(): MeterReading {
    const outputPeak = db(this.output);
    const result = {
      peak: outputPeak, outputPeak, inputPeak: db(this.input),
      compressorInput: db(this.compressorInput), compressorOutput: db(this.compressorOutput),
      limiterInput: db(this.limiterInput),
      truePeak: db(this.intersample), rms: db(Math.sqrt(this.power / Math.max(1, this.samples))),
      momentary: this.loudness.momentary, shortTerm: this.loudness.shortTerm,
      integrated: this.loudness.integrated(), clipping: this.output >= 1,
      compressorReduction: this.compressorReduction, limiterReduction: this.limiterReduction,
      matchGain: db(this.match)
    };
    this.clearInterval();
    return result;
  }
}
