import { clamp, type Note } from '../core/project';

export interface VelocityBar { note: Note; x: number }

// Give coincident pitches separate handles. Keep the fan within the space
// before the next note onset, independent of the current selection.
export function velocityBars(notes: readonly Note[], scale: number, left: number, width: number): VelocityBar[] {
  const ordered = notes.filter(n => n.start * scale >= left - 1 && n.start * scale < left + width)
    .sort((a, b) => a.start - b.start || a.key - b.key);
  const bars: VelocityBar[] = [];
  for (let i = 0; i < ordered.length;) {
    let end = i + 1;
    while (end < ordered.length && ordered[end].start === ordered[i].start) end++;
    const start = ordered[i].start * scale - left;
    const available = Math.min(width, (ordered[end]?.start ?? Infinity) * scale - left) - start;
    const gap = Math.min(12, available / (end - i));
    for (let j = i; j < end; j++)
      bars.push({ note: ordered[j], x: start + gap * (j - i + .5) });
    i = end;
  }
  return bars;
}

export function shiftedVelocities(notes: readonly Note[], delta: number): Map<string, number> {
  return new Map(notes.map(n => [n.id, clamp(n.velocity + Math.round(delta), 0, 127)]));
}

export function velocityAt(y: number, height: number) {
  return clamp(Math.round(127 * (height - 7 - y) / Math.max(1, height - 14)), 0, 127);
}

// Fill every crossed handle, including during fast pointer movements.
export function drawVelocities(bars: readonly VelocityBar[], values: Map<string, number>,
  fromX: number, fromY: number, toX: number, toY: number, height: number, allowed: ReadonlySet<string>) {
  for (const { note, x } of bars) {
    if (allowed.size && !allowed.has(note.id)) continue;
    if (x < Math.min(fromX, toX) - 6 || x > Math.max(fromX, toX) + 6) continue;
    const t = fromX === toX ? 1 : clamp((x - fromX) / (toX - fromX), 0, 1);
    values.set(note.id, velocityAt(fromY + t * (toY - fromY), height));
  }
}
