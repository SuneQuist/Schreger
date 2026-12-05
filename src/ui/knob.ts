export interface KnobRange {
  min: number;
  max: number;
  step: number;
}

export function knobValue(value: number, range: KnobRange): number {
  const stepped = range.min + Math.round((value - range.min) / range.step) * range.step;
  const bounded = Math.min(range.max, Math.max(range.min, stepped));

  return Number(bounded.toFixed(8));
}

export function knobFraction(value: number, range: KnobRange): number {
  return (knobValue(value, range) - range.min) / (range.max - range.min);
}

export function draggedKnob(start: number, displacement: number, range: KnobRange, fine = false): number {
  const sensitivity = fine ? 1200 : 160;
  const value = start + displacement * (range.max - range.min) / sensitivity;

  return knobValue(value, range);
}
