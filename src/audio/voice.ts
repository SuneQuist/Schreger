import { TempoMap } from '../core/tempo';
import type { AudioClip, Project } from '../core/project';
import type { PlaybackWindow } from './transport';

// Session audio is deliberately separate from JSON, recovery and shareable scores.
export interface VoiceTake {
  buffer: AudioBuffer;
  tick: number;
  volume: number;
  offsetMs: number;
  enabled: boolean;
}

export const MAX_VOICE_SECONDS = 300;

export function voiceSlice(at: number, duration: number, start: number, end: number) {
  const first = Math.max(start, at);
  const last = Math.min(end, at + duration);
  if (last <= first) return null;
  return { delay: first - start, offset: first - at, duration: last - first };
}

export function voiceTime(project: Project, take: VoiceTake) {
  return new TempoMap(project).secondsAt(take.tick) + take.offsetMs / 1000;
}

// Schedule original PCM at its natural rate. A tempo edit moves the anchor
// but never transposes or time-stretches the recorded performance.
export class VoicePlayer {
  private nodes = new Set<AudioBufferSourceNode>();
  private gain: GainNode;
  private regions: { at: number; offset: number; length: number }[];
  private arrangementEnd: number;
  private next: number;
  private first = true;

  constructor(private context: BaseAudioContext, output: AudioNode, private take: VoiceTake,
    project: Project, private region: PlaybackWindow, start: number, clips?: AudioClip[]) {
    const tempo = new TempoMap(project);
    this.regions = clips
      ? clips.map(c => ({ at: tempo.secondsAt(c.tick), offset: c.offset, length: c.length }))
      : [{ at: tempo.secondsAt(take.tick) + take.offsetMs / 1000, offset: 0, length: take.buffer.duration }];
    this.arrangementEnd = tempo.duration;
    this.next = start;
    this.gain = context.createGain();
    this.gain.gain.value = take.volume * project.masterVolume / 10000;
    this.gain.connect(output);
  }

  route(output:AudioNode) {
    this.gain.disconnect();
    this.gain.connect(output);
  }

  level(volume: number) {
    this.gain.gain.setTargetAtTime(this.take.volume * volume / 10000, this.context.currentTime, .01);
  }

  pump(now: number, horizon: number) {
    const { end, start, loop, loopStart } = this.region;
    while (this.next <= horizon) {
      const from = this.first ? start : loopStart;
      const span = end - from;
      if (span <= 0) break;
      const time = this.next;
      this.next = loop ? time + span : Infinity;
      this.first = false;
      if (this.next < now) {
        this.next += Math.floor((now - this.next) / span) * span;
        continue;
      }
      for (const clip of this.regions) {
        const slice = voiceSlice(clip.at, clip.length, from, Math.min(end, this.arrangementEnd));
        if (!slice) continue;
        const due = time + slice.delay;
        const late = Math.max(0, now - due);
        if (late >= slice.duration) continue;
        const source = this.context.createBufferSource();
        source.buffer = this.take.buffer;
        source.connect(this.gain);
        this.nodes.add(source);
        source.onended = () => { source.disconnect(); this.nodes.delete(source); };
        source.start(due + late, clip.offset + slice.offset + late, slice.duration - late);
      }
    }
  }

  stop() {
    this.gain.disconnect();
    for (const source of this.nodes) {
      source.onended = null;
      source.stop();
      source.disconnect();
    }
    this.nodes.clear();
  }
}

export function voiceWav(buffer: AudioBuffer): Blob {
  const samples = buffer.getChannelData(0);
  const data = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(data);
  const ascii = (pos: number, text: string) =>
    new Uint8Array(data, pos, text.length).set(new TextEncoder().encode(text));
  ascii(0, 'RIFF');
  view.setUint32(4, data.byteLength - 8, true);
  ascii(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, buffer.sampleRate, true);
  view.setUint32(28, buffer.sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const sample = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, Math.round(sample * (sample < 0 ? 32768 : 32767)), true);
  }
  return new Blob([data], { type: 'audio/wav' });
}
