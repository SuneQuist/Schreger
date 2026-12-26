// Presentation precision is independent of musical and audio precision.
const decimal = new Intl.NumberFormat('en-US', {
  useGrouping: false,
  maximumFractionDigits: 2
});

export function formatNumber(value: number): string {
  if (!Number.isFinite(value))
    return '—';

  // Do not display a negative zero after rounding a small negative value.
  return Math.abs(value) < .005 ? '0' : decimal.format(value);
}

export function formatZoom(value: number): string {
  // Fit can use a nonzero scale below one hundredth of a percent.
  return value > 0 && value < .01 ? '<0.01%' : `${formatNumber(value)}%`;
}

// A numeric field displays a rounded view of the original value. Accepting
// that same view must not quantize imported tempo or automation data.
// Normalize explicit edits on change/blur, not during every keystroke.
export function readDisplayedNumber(input: HTMLInputElement, original: number): number {
  const entered = input.valueAsNumber;
  const rounded = Number(formatNumber(entered));
  const displayed = Number(formatNumber(original));
  let value = original;

  if (Number.isFinite(rounded) && rounded !== displayed) {
    const minimum = input.min === '' ? -Infinity : Number(input.min);
    const maximum = input.max === '' ? Infinity : Number(input.max);
    value = Math.max(minimum, Math.min(maximum, rounded));
  }

  input.value = formatNumber(value);
  return value;
}

// Relative fader gain, independent of sample level and peak compression.
export function gainLabel(volume: number): string {
  if (volume <= 0) return '−∞ dB';
  const db = formatNumber(20 * Math.log10(volume / 100));
  return `${Number(db) > 0 ? '+' : ''}${db} dB`;
}
