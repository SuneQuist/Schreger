// Performance gestures are independent of written score accents and the bank's
// program number. An absent gesture has the same meaning as Normal.
export const ARTICULATIONS = [
  { id: 'normal',   label: 'Normal',        short: '' },
  { id: 'finger',   label: 'Finger',        short: 'F' },
  { id: 'pick',     label: 'Pick',          short: 'Pk' },
  { id: 'slap',     label: 'Slap',          short: 'S' },
  { id: 'pop',      label: 'Pop',           short: 'P' },
  { id: 'dead',     label: 'Dead note (X)', short: 'X' },
  { id: 'hammer',   label: 'Hammer-on',     short: 'H' },
  { id: 'pull',     label: 'Pull-off',      short: 'PO' },
  { id: 'tap',      label: 'Tap',           short: 'T' },
  { id: 'slide',    label: 'Slide',         short: 'Sl' },
  { id: 'palmMute', label: 'Palm mute',     short: 'PM' }
] as const;

export type Articulation = typeof ARTICULATIONS[number]['id'];

export interface ArticulationSettings {
  enabled: boolean;
  blend: number;
  strength: number;
  stiffness: number;
  damping: number;
  buzz: number;
  contact: number;
  friction: number;
  position: number;
  legato: number;
  variation: number;
}

export const DEFAULT_ARTICULATION: Readonly<ArticulationSettings> = Object.freeze({
  enabled: true,
  blend: 65,
  strength: 55,
  stiffness: 40,
  damping: 40,
  buzz: 35,
  contact: 45,
  friction: 30,
  position: 40,
  legato: 80,
  variation: 12
});
