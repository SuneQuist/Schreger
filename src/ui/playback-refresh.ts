// A dense score may render thousands of elements when the playhead moves.
// Keep those view updates below the screen refresh rate while the Web Audio
// engine continues using AudioContext time for sample-accurate scheduling.
export const PLAYHEAD_PAINT_INTERVAL_MS = 1000 / 30;

export function shouldRefreshPlayhead(lastFrameMs: number, currentFrameMs: number): boolean {
  return !Number.isFinite(lastFrameMs) || currentFrameMs - lastFrameMs >= PLAYHEAD_PAINT_INTERVAL_MS;
}
