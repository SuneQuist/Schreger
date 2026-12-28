import { activeStroke, type Stroke } from './articulation';
import type { Touch } from './feel';

export interface AttackShape {
  touch?: Touch;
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

export function shapeVoices(voices: SourceVoice[], shape: AttackShape) {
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
      scale(34, touch.attack);
      scale(36, touch.decay);
      scale(38, touch.release);
      scale(8, touch.tone);
    }
    // Sample-domain edits are private to the struck key. The string model
    // owns linked attacks and dead strikes, which never reach this hook.
    if (activeStroke(shape.stroke)) {
      const { kind, settings } = shape.stroke;
      const weight = settings.blend / 100;
      const limit = (index: number, seconds: number) => {
        if (g[index] !== -32768) g[index] = Math.min(g[index], Math.round(1200 * Math.log2(seconds)));
      };
      g[48] = Math.min(1440, g[48] + Math.round(-200 * Math.log10(Math.max(.001, 1 - weight))));
      if (kind === 'palmMute') {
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
    if (attenuation) g[48] = Math.min(1440, g[48] + Math.round(attenuation));
    return { ...v, generators: g };
  });
}
