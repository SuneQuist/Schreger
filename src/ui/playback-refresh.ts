import type { TempoMap } from '../core/tempo';

// A dense score may render thousands of elements when the playhead moves.
// Keep those view updates below the screen refresh rate while the Web Audio
// engine continues using AudioContext time for sample-accurate scheduling.
export const PLAYHEAD_PAINT_INTERVAL_MS = 1000 / 30;

export function shouldRefreshPlayhead(lastFrameMs: number, currentFrameMs: number): boolean {
  return !Number.isFinite(lastFrameMs) || currentFrameMs - lastFrameMs >= PLAYHEAD_PAINT_INTERVAL_MS;
}

// Converting the final second back to ticks can land a fraction of a tick
// short at some tempos. Keep the end marker exact, including during release.
export function playheadTick(tempo: TempoMap, elapsed: number, totalTicks: number): number {
  return elapsed >= tempo.duration ? totalTicks : Math.min(totalTicks, tempo.tickAt(elapsed));
}
