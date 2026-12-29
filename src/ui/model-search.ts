import { ARTICULATIONS } from '../core/articulation';
import { FAMILIES, isFretted, type Family } from '../core/families';
import { isStruck } from '../core/modelling';
import { FRET_MATERIALS, MATERIALS, PICKUPS } from '../core/physical';
import { DRUM_TECHNIQUES, impactControls } from '../core/struck';
import { isSustained } from '../core/sustained';
import type { Setting } from './sound-search';
import { sustainedControls } from './sustained-controls';

function choices(options: readonly { label: string }[]) {
  return options.map(option => option.label).join(' ');
}

// Include useful option names without turning each option into a separate result.
const aliases: Partial<Record<string, string>> = {
  'Instrument family': 'auto ' + choices(FAMILIES),
  'Audition articulation': 'technique preview ' + choices(ARTICULATIONS),
  'Articulation audition velocity': 'preview force',
  'Simulation blend': 'model mix',
  'Model blend': 'simulation mix',
  'Quality': 'eco standard high',
  'Exciter': 'pickup tine reed',
  'Drum key': 'midi kick snare tom cymbal hi-hat',
  'Edit this key only': 'override individual drum',
  'Technique': choices(DRUM_TECHNIQUES),
  'Snare wires': 'snap rattle',
  'Head tension': 'drum pitch tuning',
  'Dampers': 'damping sustain',
  'Mechanism': 'hammer key noise',
  'Unison spread': 'detune tuning',
  'Embouchure': 'lips',
  'Tube colour': 'tube color',
  'Wave shape': 'waveform saw square',
  'Natural vibrato': 'pitch modulation',
  'Fret buzz': 'rattle',
  'Playing position': 'pluck neck bridge',
  'Friction': 'slide noise',
  'Upper harmonics': 'overtones',
  'Gauge': 'thickness',
  'Sympathy': 'sympathetic resonance',
  'Winding': 'roundwound flatwound half-round plain',
  'Material': choices(MATERIALS),
  'Fret material': FRET_MATERIALS.join(' '),
  'Restitution': 'bounce',
  'Pickup preset': 'original sensing ' + choices(PICKUPS),
  'Active electronics': 'buffer passive',
  'Neck blend': 'bridge balance',
  'Companion strings': 'paired doubling course',
  'Per string': 'count partners',
  'Companion material': 'follow main ' + choices(MATERIALS),
  'Strike': 'follow main finger pick slap pop tap',
  'Companion voice': 'alternate sample preset',
  'Interval': 'octave pitch semitones',
  'Detune': 'fine tuning cents',
  'Delay': 'offset timing',
  'Eight-string bass': '8 string octave'
};

export function modelSettings(family: Family): Setting[] {
  const settings: Setting[] = [];
  const name = FAMILIES.find(item => item.id === family)!.label;
  function add(panel: Setting['panel'], labels: string[], options: Pick<Setting, 'group' | 'requires' | 'hint'> = {}) {
    for (const label of labels)
      settings.push({ panel, label, keywords: aliases[label], ...options });
  }

  add('model', ['Instrument family', `Apply ${name} colour`]);

  if (isStruck(family)) {
    add('impact', ['Impact simulation']);
    if (family === 'drums') add('impact', ['Drum key', 'Edit this key only']);
    add('impact', [
      'Quality', 'Simulation blend',
      ...(family === 'keys' ? ['Exciter'] : []),
      ...(family === 'drums' ? ['Technique'] : []),
      ...impactControls(family).map(([, label]) => label)
    ], { requires: 'Impact simulation', hint: 'Enable Impact simulation to edit this setting.' });
  } else if (isSustained(family)) {
    const simulation = `${name} simulation`;
    add('sustain', [simulation]);
    add('sustain', ['Balanced', 'Soft', 'Bright'], { group: 'Presets' });
    add('sustain', ['Model blend', ...sustainedControls(family).map(([label]) => label)], {
      requires: simulation, hint: `Enable ${simulation} to edit this setting.`
    });
  } else if (isFretted(family)) {
    add('articulation', ['String simulation', 'Audition articulation', 'Articulation audition velocity']);
    add('articulation', [
      'Simulation blend', 'Strike strength', 'String stiffness', 'Damping', 'Playing position',
      'Fret buzz', 'Contact noise', 'Friction', 'Legato strength', 'Articulation variation'
    ], { requires: 'String simulation', hint: 'Enable String simulation to edit this setting.' });
    add('articulation', [
      'Contact hardness', 'Contact duration', 'Displacement', 'Fret impact',
      'Noise brightness', 'Noise duration', 'Release noise'
    ], { group: 'Contact and release' });

    // The physical model toolbar is shared by three panels. Give it one destination.
    add('strings', ['Physical model', 'Quality', `Load ${name} model`]);
    if (family === 'bass') add('strings', ['Eight-string bass']);
    add('material', [
      'Material', 'Simulation blend', 'Material damping', 'Upper harmonics', 'Harmonic decay', 'Stiffness',
      'Density', 'Roughness', 'Impact hardness', 'Inharmonicity', 'Resonance'
    ]);

    const electric = family === 'bass' || family === 'electric';
    add('strings', [
      'Winding', 'Gauge', 'Action height', 'Playing position', 'Fret buzz', 'String damping', 'Tension', 'Sympathy',
      electric ? 'Pickup position' : 'Listening point', 'Scale length', 'Evolving harmonics'
    ]);
    add('strings', ['Bridge coupling'], {
      requires: 'Evolving harmonics', hint: 'Enable Evolving harmonics to adjust Bridge coupling.'
    });
    add('strings', ['Body tuning'], {
      requires: 'Evolving harmonics', hint: 'Enable Evolving harmonics and raise Bridge coupling above zero.'
    });
    if (electric) {
      add('strings', ['Pickup preset']);
      add('strings', [
        'Active electronics', 'Neck blend', 'Pickup height', 'Pickup angle', 'Sensing width',
        'Magnetic pull', 'Electrical resonance', 'Cable capacitance', 'Pickup tone', 'Pickup volume',
        'Bridge distance', 'Neck distance', 'Bridge aperture', 'Neck aperture',
        'Bridge tone', 'Neck tone', 'Magnetic saturation'
      ], {
        group: 'Pickup circuit', requires: 'Pickup preset',
        hint: 'Choose a single-coil, humbucker or split-coil pickup to edit its circuit.'
      });
    }

    add('strings', ['Dynamic fret contact']);
    add('strings', [
      'Fret material', 'Fret hardness', 'Restitution', 'Fret friction', 'Strike direction', 'Residual energy',
      'Rebound time', 'Fret chatter', 'Attack texture'
    ], {
      group: 'Fret contact', requires: 'Dynamic fret contact',
      hint: 'Enable Dynamic fret contact to edit this setting.'
    });
    add('strings', ['Companion strings']);
    add('strings', [
      'Per string', 'Companion material', 'Strike', 'Companion voice', 'Interval',
      'Relative volume', 'Velocity response', 'Delay', 'Detune', 'Duration', 'Damping',
      'Attack', 'Release', 'Pan', 'Mechanical noise'
    ], {
      group: 'Companion strings', requires: 'Companion strings',
      hint: 'Enable Companion strings to edit this setting.'
    });
  }

  return settings;
}
