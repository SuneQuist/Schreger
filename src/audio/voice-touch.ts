import { activeStroke, presetFirst, presetModelGain, supportedLink, type Stroke } from './articulation';
import { courseOffset } from '../core/physical';
import type { SamplePartner } from './companion';
import type { Touch } from './feel';

export interface AttackShape {
  stem?:import('./stem').Stem;
  touch?: Touch;
  companion?: SamplePartner;
  stroke?: Stroke;
  attenuation: number;
}

// SpessaSynth 4.4 uses the SF2 generator indices. Keep this adapter isolated
// from the timing planner. No controllers, cached samples or presets are edited.
interface SourceVoice {
  generators: Int16Array;
  sampleData?: Float32Array;
  sample: { sampleRate: number };
  loopStart: number;
}
export interface VoiceSource {
  getVoices(channel: number, key: number, velocity: number): SourceVoice[];
}

export function shapeVoices(voices: SourceVoice[], shape: AttackShape, toneCC = 64, clarity = 0) {
  const { touch, attenuation } = shape;
  if (!voices.length || voices.some(v => !(v.generators instanceof Int16Array) || v.generators.length < 54))
    return voices;
  // Skip only near-silent pre-roll. Protect transients and keep linked stereo
  // samples aligned. Leave unusual address mappings and short zones alone.
  let skip = 0;
  if (touch?.start && voices[0].sample) {
    const rate = voices[0].sample.sampleRate;
    skip = Math.min(384, Math.floor(touch.start * rate / 1000));
    for (const v of voices) {
      const g = v.generators;
      const data = v.sampleData;
      if (!data || !v.sample || v.sample.sampleRate !== rate || g[0] || g[4] ||
          g[1] || g[12] || data.length < skip + 64 || (g[54] && v.loopStart <= skip + 32)) {
        skip = 0;
        break;
      }
      for (let i = 0; i < skip; i++) {
        if (Math.abs(data[i]) > .0001) { skip = Math.max(0, i - 8); break; }
      }
    }
  }
  return voices.map(v => {
    const g = v.generators.slice();
    const scale = (index: number, percent: number) => {
      if (percent && g[index] !== -32768)
        g[index] = Math.max(-32767, Math.min(32767, g[index] + Math.round(1200 * Math.log2(1 + percent / 100))));
    };
    if (touch) {
      g[0] += skip;
      g[52] += Math.round(touch.pitch);
      // The sampled voice owns its vibrato LFO. Add depth locally and
      // retain the bank's tuning, modulation wheel and channel pressure.
      if (touch.vibrato) g[6] = Math.min(12000,g[6] + Math.round(touch.vibrato));
      scale(34, touch.attack);
      scale(36, touch.decay);
      scale(38, touch.release);
      scale(8, touch.tone);
      // Per-note equivalent of the default bipolar CC74 modulator, in
      // cents. Read the channel at note-on and leave every other key alone.
      if (touch.noteTone && g[8] !== -32768) {
        const base = Math.round(toneCC * 100 / 127);
        const effective = Math.max(0, Math.min(100, base + touch.noteTone));
        const cents = (Math.round(effective * 127 / 100) - toneCC) * (4800 / 64);
        g[8] = Math.max(-32767, Math.min(32767, g[8] + cents));
      }
    }
    // Sample-domain edits are private to the struck key. The string model
    // owns explicitly linked attacks and dead strikes.
    if (activeStroke(shape.stroke) && (shape.stroke.struck || shape.stroke.sustained)) {
      // Share a single strike between the model and the sample. Taper the
      // sample onset as its weight decreases. Leave a zero blend untouched.
      const wet = (shape.stroke.struck ?? shape.stroke.sustained!).blend / 100;
      g[48] = Math.min(1440,g[48] + Math.round(-200 * Math.log10(Math.max(.001,1-wet))));
      // A several-millisecond taper on a short drum hit can remove the
      // beater completely. Ease only the added taper, never the bank attack.
      const taper=shape.stroke.struck?.family==='drums' ? (1-clarity)**2 : 1;
      if (g[34] !== -32768 && taper) g[34] = Math.max(g[34],Math.round(1200*Math.log2((.001 + .006*wet)*taper)));
    } else if (activeStroke(shape.stroke) && supportedLink(shape.stroke)) {
      // The physical voice already carries the previous string's motion.
      // Keep the destination's sampled body and soften its second contact.
      const wet=shape.stroke.settings.blend/100;
      g[48]=Math.min(1440,g[48]+Math.round(-100*Math.log10(Math.max(.01,1-wet*wet))));
      if(g[34]!==-32768)g[34]=Math.max(g[34],Math.round(1200*Math.log2(.003)));
    } else if (activeStroke(shape.stroke) && presetFirst(shape.stroke) && !shape.companion) {
      // Preserve the preset envelope and filter. Keep touch and any
      // independent crossfade attenuation on this private copy.
      const wet = presetModelGain(shape.stroke);
      const cb = Math.round(-100 * Math.log10(Math.max(1e-6, 1 - wet * wet)));
      if (cb) g[48] = Math.min(1440, g[48] + cb);
    } else if (activeStroke(shape.stroke) && shape.stroke.inferred) {
      // The private oscillator already shapes the attack and damping.
      // Keep the installed filter and envelope intact at the chosen blend.
      const wet=shape.stroke.settings.blend/100;
      g[48]=Math.min(1440,g[48]+Math.round(-200*Math.log10(Math.max(.001,1-wet))));
    } else if (activeStroke(shape.stroke)) {
      const { settings } = shape.stroke;
      const kind = shape.stroke.kind === 'normal' ? 'finger' : shape.stroke.kind;
      const weight = settings.blend / 100;
      const limit = (index: number, seconds: number) => {
        if (g[index] !== -32768) g[index] = Math.min(g[index], Math.round(1200 * Math.log2(seconds)));
      };
      g[48] = Math.min(1440, g[48] + Math.round(-200 * Math.log10(Math.max(.001, 1 - weight))));
      if (shape.stroke.mute && shape.stroke.mute !== 'dead' && shape.stroke.expression?.pressure!==0) {
        const amount = (shape.stroke.mute === 'heavy' ? 1 : shape.stroke.mute === 'palm' ? .72 : .34) *
          (shape.stroke.expression?.pressure ?? 100)/100;
        limit(35, .02); limit(36, .34 - amount * .3); limit(38, .1 - amount * .075);
        g[37] = Math.max(Math.round(780 * amount), g[37]);
        g[8] = Math.max(1500, Math.min(11500 - Math.round(4600 * amount), g[8]));
      } else if (kind === 'palmMute') {
        limit(35, .012); limit(36, .12); limit(38, .045);
        g[37] = Math.max(600, g[37]);
        g[8] = Math.max(1500, Math.min(8500, g[8] - 2000));
      } else if (kind === 'finger' || kind === 'tap' || kind === 'hammer' || kind === 'pull') {
        g[34] = Math.max(g[34], -9000);
        g[8] = Math.max(1500, g[8] - 1300);
        if (kind !== 'finger') g[48] = Math.min(1440, g[48] + 45);
      } else {
        limit(34, .002);
        g[8] = Math.min(13500, g[8] + 900);
      }
      limit(38, .035 + .11 * (1 - settings.damping / 100));
    }
    const e=touch?.gesture?.actions.expression??(activeStroke(shape.stroke)?shape.stroke.expression:undefined);
    // Inferred modulation follows an evolving private clock. Stacking the
    // fixed-depth SF2 generator on it would apply vibrato twice.
    if(e && !touch?.gesture) {
      if(e.vibrato) g[6]=Math.min(12000,g[6]+Math.round(e.vibrato));
      if(e.tremolo) g[13]=Math.min(960,g[13]+Math.round(e.tremolo*1.25));
      if(e.vibrato || e.tremolo) {
        const freq=Math.round(1200*Math.log2((e.rate??5.4)/8.176));
        const start=Math.round(1200*Math.log2(Math.max(.001,(e.onset??0)/1000)));
        if(e.vibrato){g[23]=start; g[24]=freq;}
        if(e.tremolo){g[21]=start; g[22]=freq;}
      }
    }
    if(e?.release && e.release!=='natural') {
      const time=e.release==='ring'?2.4:e.release==='choke'?.006:e.release==='gradual'?(e.releaseMs??420)/1000:.12;
      g[38]=Math.round(1200*Math.log2(Math.max(.001,time)));
    }
    if (shape.companion) {
      const { parent, index } = shape.companion;
      const c = parent.settings.physical!.companion;
      const spread = courseOffset(index, c.count);
      const gain = c.volume / 100 * parent.settings.blend / 100 / Math.sqrt(c.count);
      const mute = parent.mute === 'heavy' ? 1 : parent.mute === 'palm' || parent.kind === 'palmMute' ? .74 : parent.mute ? .35 : 0;
      const loss = Math.max(mute, c.damping / 100);
      const strike = c.strike === 'shared' ? parent.strike ?? parent.kind : c.strike;
      const bright = strike === 'slap' || strike === 'pop' || strike === 'pick';
      g[48] = Math.min(1440,g[48] + Math.round(-200 * Math.log10(Math.max(.001,gain))));
      g[52] += Math.round(c.detune + 3.5 * spread);
      g[17] = Math.min(500,Math.max(-500,g[17] + Math.round(5 * (c.pan + 12 * spread))));
      g[8] = Math.max(1500,Math.min(13500,g[8] + (bright ? 650 : -550) - Math.round(mute * 4800)));
      const tc = (seconds:number) => Math.round(1200 * Math.log2(seconds));
      g[34] = tc(.001 + (bright ? .025 : .05) * (c.attack / 100) ** 2);
      g[35] = Math.min(g[35],tc(.01 + .16 * (1 - loss)));
      g[36] = Math.min(g[36],tc(.04 + 1.1 * (1 - loss) ** 2));
      g[37] = Math.max(g[37],Math.round(780 * loss ** 2));
      g[38] = tc(.01 + .4 * (c.release / 100) * (1 - loss));
    }
    if (attenuation) g[48] = Math.min(1440, g[48] + Math.round(attenuation));
    return { ...v, generators: g };
  });
}
