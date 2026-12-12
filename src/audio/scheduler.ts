// Soundboard section settings change only at arrangement boundaries or on an
// explicit live edit. Avoid a full scan of all synth channels every timer tick.
export function soundBoundaryDue(nextBoundary: number | undefined, now: number): boolean {
  return nextBoundary !== undefined && now >= nextBoundary;
}
