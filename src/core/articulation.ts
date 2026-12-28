import { formatNumber } from '../ui/numbers';
import { isSustained } from './sustained';
import { readExpression, type Expression } from './expression';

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
  physical?: import('./physical').PhysicalSettings;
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

// Compound gestures are optional. A quick articulation remains the fallback
// when opening these scores in an older version of the editor.
export const strikes = ['finger','pick','slap','pop','tap'] as const;
export const mutes = ['none','light','palm','heavy','dead'] as const;
export const transitions = ['normal','hammer','pull','slide','bend'] as const;
export interface NoteActions {
  expression?: Expression;
  strike: typeof strikes[number];
  mute: typeof mutes[number];
  transition: typeof transitions[number];
  bend: number;
}

export function quickActions(kind?: Articulation): NoteActions {
  return {
    strike: kind === 'slap' || kind === 'pick' || kind === 'pop' || kind === 'tap' ? kind : 'finger',
    mute: kind === 'dead' ? 'dead' : kind === 'palmMute' ? 'palm' : 'none',
    transition: kind === 'hammer' || kind === 'pull' || kind === 'slide' ? kind : 'normal',
    bend: 2
  };
}

export function fallbackTechnique(a: NoteActions): Articulation {
  if (a.expression?.family) return 'normal';
  if (a.mute === 'dead' && a.expression?.delay) return a.strike;
  if (a.mute === 'dead') return 'dead';
  if (a.transition !== 'normal' && a.transition !== 'bend') return a.transition;
  if (a.strike === 'finger' && a.mute === 'palm') return 'palmMute';
  return a.strike;
}

export function readActions(raw: unknown): NoteActions {
  if (!raw || typeof raw !== 'object') throw Error('Invalid playing actions.');
  const a = raw as NoteActions;
  if (!strikes.includes(a.strike) || !mutes.includes(a.mute) || !transitions.includes(a.transition) ||
      !Number.isFinite(a.bend) || a.bend < -12 || a.bend > 12 || (a.mute === 'dead' && !a.expression?.delay && a.transition !== 'normal'))
    throw Error('Invalid strike, damping or transition.');
  const expression = a.expression === undefined ? undefined : readExpression(a.expression);
  if (expression) {
    const {family,legato,release,fingerMute,delay,fade,pressure,growl,harmonic,vibrato,tremolo}=expression;
    const pitched=family && isSustained(family);
    const invalid=family && (a.strike!=='finger' || a.mute!=='none' || release==='finger' ||
        (a.transition!=='normal' && !(pitched && (a.transition==='bend'||a.transition==='slide'))) ||
        (legato && !pitched) || (vibrato && !pitched && family!=='keys') ||
        (harmonic && family!=='bowed'));
    if (invalid || (legato && a.transition!=='normal') ||
      (fingerMute && a.mute!=='heavy') ||
      (a.mute==='none' && (delay || fade || pressure!==undefined)) ||
      (a.mute==='dead' && !delay && (legato||vibrato||tremolo||harmonic||release==='ring')) ||
      (growl && family!=='brass' && family!=='reed' && family!=='voice'))
      throw Error('Incompatible playing actions.');
  }
  return { strike:a.strike, mute:a.mute, transition:a.transition, bend:a.bend, ...(expression && {expression}) };
}

export function actionLabel(a: NoteActions, short = false) {
  const technique = ARTICULATIONS.find(v => v.id === a.strike)!;
  const mute = short ? { none:'', palm:'PM', heavy:'HM', light:'LM', dead:'X' } :
    { none:'', palm:'Palm mute', heavy:'Heavy mute', light:'Light mute', dead:'Dead note' };
  const semitones = formatNumber(a.bend);
  const bend = (Number(semitones) > 0 ? '+' : '') + semitones;
  const link = a.transition === 'bend' ? (short ? 'B' + bend : 'Bend ' + bend + ' st') :
    ARTICULATIONS.find(v => v.id === a.transition)?.[short ? 'short' : 'label'];
  const e=a.expression;
  const labels={natural:'',ring:'Let ring',gradual:'Gradual mute',choke:'Choke',finger:'Finger release'};
  return [e?.attack ? short ? e.attack.slice(0,3) : e.attack : short ? technique.short : technique.label,
    e?.fingerMute?'Finger mute':mute[a.mute], e?.delay && !short && ('after ' + formatNumber(e.delay) + ' ms'),
    a.transition !== 'normal' && link, e?.legato && 'Legato', e?.vibrato && (short?'V':'Vibrato'),
    e?.tremolo && (short?'Tr':'Tremolo'),e?.harmonic && (short?'Harm':'Harmonic'),e?.growl && (short?'Gr':'Growl'),
    e?.release && labels[e.release]]
    .filter(Boolean).join(short ? '·' : ' · ');
}
