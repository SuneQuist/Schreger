import type { AutomationParameter } from '../core/automation';

// A real-time input channel has the same MIDI semantics as the sequencer.
// Reference-count duplicate pitches so releasing one touch cannot silence
// another finger holding the same MIDI key.
export interface PerformanceVoice {
  now(): number;
  press(key: number, velocity: number): void;
  release(key: number): void;
  control?(parameter: AutomationParameter, value: number): void;
  close(): void;
}

export function heldVoice(
  now: () => number,
  noteOn: (key: number, velocity: number) => void,
  noteOff: (key: number) => void,
  silence: () => void,
  changeControl?: (parameter: AutomationParameter, value: number) => void
): PerformanceVoice {
  const counts = new Map<number, number>();
  let closed = false;

  return {
    now,
    press(key, velocity) {
      if (closed)
        return;

      const count = counts.get(key) ?? 0;
      if (!count)
        noteOn(key, velocity);

      counts.set(key, count + 1);
    },
    release(key) {
      if (closed)
        return;

      const count = counts.get(key) ?? 0;
      if (count === 1) {
        counts.delete(key);
        noteOff(key);
      } else if (count > 1) {
        counts.set(key, count - 1);
      }
    },
    control(parameter, value) {
      if (!closed) changeControl?.(parameter, value);
    },
    close() {
      if (closed)
        return;

      closed = true;
      counts.clear();
      silence();
    }
  };
}
