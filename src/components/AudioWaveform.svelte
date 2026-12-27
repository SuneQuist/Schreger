<script module lang="ts">
  const peaks = new WeakMap<AudioBuffer, Float32Array[]>();
  const stride = 256;
  function channelPeaks(buffer: AudioBuffer) {
    const cached = peaks.get(buffer);
    if (cached) return cached;
    const result = Array.from({ length: buffer.numberOfChannels }, (_, i) => {
      const samples = buffer.getChannelData(i);
      const envelope = new Float32Array(Math.ceil(samples.length / stride));
      for (let b = 0; b < envelope.length; b++) {
        const end = Math.min(samples.length, (b + 1) * stride);
        let max = 0;
        for (let j = b * stride; j < end; j++) max = Math.max(max, Math.abs(samples[j]));
        envelope[b] = max;
      }
      return envelope;
    });
    peaks.set(buffer, result);
    return result;
  }
</script>

<script lang="ts">
  import type { AudioClip } from '../core/project';
  import { clipEnd } from '../core/audio-clips';
  import type { TempoMap } from '../core/tempo';
  let { buffer, clip, map, pixels }: { buffer: AudioBuffer; clip: AudioClip; map: TempoMap; pixels: number } = $props();
  let canvas: HTMLCanvasElement;
  $effect(() => {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const width = Math.min(4096, Math.max(2, Math.ceil(pixels)));
    const height = 88;
    canvas.width = width;
    canvas.height = height;
    const start = map.secondsAt(clip.tick);
    const step = (clipEnd(map, clip) - clip.tick) / width;
    const channels = channelPeaks(buffer);
    const band = height / channels.length;
    const sample = (x: number) => Math.round(buffer.sampleRate *
      (clip.offset + map.secondsAt(clip.tick + x * step) - start));
    channels.forEach((values, i) => {
      const mid = band * (i + .5);
      const samples = buffer.getChannelData(i);
      ctx.fillStyle = '#ffffff52';
      ctx.fillRect(0, mid, width, 1);
      ctx.fillStyle = '#d2f5ee';
      let first = Math.max(0, sample(0));
      for (let x = 0; x < width; x++) {
        const end = Math.min(buffer.length, Math.max(first + 1, sample(x + 1)));
        let peak = 0;
        if (end - first < stride) {
          for (let j = first; j < end; j++) peak = Math.max(peak, Math.abs(samples[j]));
        } else {
          for (let b = Math.floor(first / stride); b < Math.ceil(end / stride); b++) peak = Math.max(peak, values[b]);
        }
        const amplitude = Math.min(1, peak) * (band / 2 - 2);
        ctx.fillRect(x, mid - amplitude, 1, Math.max(1, amplitude * 2));
        first = end;
      }
    });
  });
</script>
<canvas bind:this={canvas} aria-hidden="true"></canvas>
<style>
  canvas { width:100%; height:100%; display:block; pointer-events:none; }
</style>
