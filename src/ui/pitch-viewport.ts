// The piano roll is remounted for each instrument. Remember the *pitch*, not
// scrollTop: touch devices use taller rows and string/percussion layouts have
// different vertical coordinates. Horizontal positions can still be restored
// per track, but the current pitch register follows you between instruments.
export interface PitchViewportRow {
  key: number;
  string?: number;
}

export function isPitchViewport(rows: readonly PitchViewportRow[], percussion: boolean): boolean {
  return !percussion && rows.length === 128 && rows[0]?.key === 127 && rows[127]?.key === 0 &&
    rows[0].string === undefined && rows[127].string === undefined;
}

export function pitchAtViewportCenter(
  rows: readonly PitchViewportRow[], scrollTop: number, viewportHeight: number,
  rowHeight: number, headerHeight: number
): number {
  const center = scrollTop + Math.max(0, viewportHeight - headerHeight) / 2;
  const row = Math.max(0, Math.min(rows.length - 1,
    Math.floor(Math.max(0, center - headerHeight) / rowHeight)));
  return rows[row]?.key ?? 72;
}

export function scrollToCenterPitch(
  rows: readonly PitchViewportRow[], key: number, viewportHeight: number,
  rowHeight: number, headerHeight: number
): number {
  const nearest = rows.reduce((best, row, index) =>
    Math.abs(row.key - key) < Math.abs(rows[best].key - key) ? index : best, 0);
  const center = headerHeight + (nearest + .5) * rowHeight;
  const maxScroll = Math.max(0, headerHeight + rows.length * rowHeight - viewportHeight);
  const visualCenter = Math.max(0, viewportHeight - headerHeight) / 2;
  return Math.max(0, Math.min(maxScroll, center - visualCenter));
}
