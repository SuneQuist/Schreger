// A passive tap of the supplied signal. The caller owns its routing.
// An isolated render can use a zero-gain sink to keep the graph active.
export interface OutputMonitor {
  analyser: AnalyserNode;
  close: () => void;
}

export function monitorOutput(context: BaseAudioContext, source: AudioNode): OutputMonitor {
  const analyser = context.createAnalyser();
  analyser.fftSize = 8192;
  analyser.smoothingTimeConstant = .65;
  analyser.minDecibels = -100;
  analyser.maxDecibels = 0;

  source.connect(analyser);

  let closed = false;

  return {
    analyser,
    close() {
      if (closed)
        return;

      closed = true;
      source.disconnect(analyser);
      analyser.disconnect();
    }
  };
}

export const MIN_DISPLAY_HZ = 20;
export const MAX_DISPLAY_HZ = 20000;
export const SPECTRUM_FLOOR_DB = -90;

export function frequencyAt(position: number, minimum: number, maximum: number): number {
  return minimum * (maximum / minimum) ** position;
}

export function frequencyPosition(hz: number, minimum: number, maximum: number): number {
  return Math.log(hz / minimum) / Math.log(maximum / minimum);
}

// Keep the maximum bin in each logarithmic display column so narrow spectral
// peaks are visible even when the canvas has fewer pixels than FFT bins.
export function spectrumColumn(
  bins: ArrayLike<number>,
  sampleRate: number,
  fftSize: number,
  fromHz: number,
  toHz: number
): number {
  if (!bins.length || toHz < fromHz)
    return SPECTRUM_FLOOR_DB;

  const binWidth = sampleRate / fftSize;
  const start = Math.min(bins.length - 1, Math.max(1, Math.ceil(fromHz / binWidth)));
  const end = Math.min(bins.length - 1, Math.max(start, Math.ceil(toHz / binWidth) - 1));
  let peak = SPECTRUM_FLOOR_DB;

  for (let index = start; index <= end; index++)
    peak = Math.max(peak, bins[index]);

  return Math.min(0, peak);
}

export function rmsDecibels(samples: ArrayLike<number>): number {
  if (!samples.length)
    return -Infinity;

  let energy = 0;

  for (let index = 0; index < samples.length; index++)
    energy += samples[index] ** 2;

  return 10 * Math.log10(energy / samples.length);
}

export interface SpectralPeak {
  hz: number;
  db: number;
}

// Strongest spectral component, NOT a pitch detector. Harmonics and chords
// can make this frequency quite different from the fundamental note.
export function strongestPeak(bins: ArrayLike<number>, sampleRate: number, fftSize: number): SpectralPeak | null {
  const binWidth = sampleRate / fftSize;
  const first = Math.max(1, Math.ceil(MIN_DISPLAY_HZ / binWidth));
  const last = Math.min(bins.length - 1, Math.floor(MAX_DISPLAY_HZ / binWidth));
  let peakIndex = -1;
  let peakDb = -80;

  for (let index = first; index <= last; index++) {
    if (bins[index] > peakDb) {
      peakIndex = index;
      peakDb = bins[index];
    }
  }

  if (peakIndex < 0)
    return null;

  // Parabolic interpolation between bins reduces visible jumps for tones.
  const left = bins[peakIndex - 1];
  const right = bins[peakIndex + 1];
  const curvature = left - 2 * peakDb + right;
  const offset = Number.isFinite(curvature) && curvature < 0
    ? Math.max(-.5, Math.min(.5, .5 * (left - right) / curvature))
    : 0;

  return { hz: (peakIndex + offset) * binWidth, db: peakDb };
}
