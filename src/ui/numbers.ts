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

function commitNumber(input: HTMLInputElement, entered: number, fallback: number): number {
  const minimum = input.min === '' ? -Infinity : Number(input.min);
  const maximum = input.max === '' ? Infinity : Number(input.max);
  const value = Number.isFinite(entered) ? Math.max(minimum, Math.min(maximum, entered)) : fallback;
  input.value = formatNumber(value);
  return value;
}

// Accepting a displayed value must not quantize the original. Some controls
// edit hundredths, while timings and gestures also accept higher precision.
function readDecimal(input: HTMLInputElement, original: number, precise: boolean): number {
  const entered = precise ? input.valueAsNumber : Number(formatNumber(input.valueAsNumber));
  const display = formatNumber(original);
  if (entered === Number(display)) {
    input.value = display;
    return original;
  }
  return commitNumber(input, entered, original);
}

export function readDisplayedNumber(input: HTMLInputElement, original: number): number {
  return readDecimal(input, original, false);
}

export function readPreciseNumber(input: HTMLInputElement, original: number): number {
  return readDecimal(input, original, true);
}

export function readInteger(input: HTMLInputElement, fallback: number): number {
  return commitNumber(input, Math.round(input.valueAsNumber), fallback);
}

// Relative fader gain, independent of sample level and peak compression.
export function gainLabel(volume: number): string {
  if (volume <= 0) return '−∞ dB';
  const db = formatNumber(20 * Math.log10(volume / 100));
  return `${Number(db) > 0 ? '+' : ''}${db} dB`;
}
