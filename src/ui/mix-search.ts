import { backgrounds } from '../audio/ambience';
import { isFretted, type Family } from '../core/families';
import { isWind, MUSICIAN_PRESETS } from '../core/musicians';
import { defaultProcessing } from '../core/processing';
import { realismPresets } from '../core/realism-presets';
import { GEOMETRIES, PERSPECTIVES, SPACE_PRESETS, SURFACES } from '../core/space';
import type { Setting } from './sound-search';

type Control = Omit<Setting, 'panel' | 'stage'>;

function options(items: readonly { label: string }[]) {
  return items.map(item => item.label).join(' ');
}

function group(group: string, controls: Control[]): Control[] {
  return controls.map(control => ({ group, ...control }));
}

const follower = {
  requires: 'Rhythmic reference',
  hint: 'Choose another instrument as the rhythmic reference to follow its timing.'
};

const musicians: Control[] = [
  { label: 'A · Original', keywords: 'compare performances bypass humanization' },
  { label: 'B · Performed', keywords: 'compare performances enable humanization' },
  { label: 'Global humanization', keywords: 'humanise humanize humanisation ensemble performance amount' },
  { label: 'Musician preset', keywords: options(MUSICIAN_PRESETS) },
  { label: 'Instrument amount', keywords: 'section humanization player strength', requires: 'Section amount' },
  { label: 'Performance seed', keywords: 'random take repeat' },
  { label: 'Generate new performance', keywords: 'randomize regenerate seed take' },
  { label: 'Freeze performance', keywords: 'lock unlock seed' },
  { label: 'Protect selected', keywords: 'note protection skip humanization' },
  { label: 'Unprotect selected', keywords: 'note protection restore humanization' },
  ...group('Ensemble clock', [
    { label: 'Rhythmic reference', keywords: 'follow leader global tempo beat' },
    { label: 'Follow kick drum', keywords: 'bass drum',
      requires: 'Rhythmic reference', hint: 'Choose a drum track as the rhythmic reference.' },
    { label: 'Ensemble tightness', keywords: 'timing synchronization' },
    { label: 'Shared drift', keywords: 'timing tempo' },
    { label: 'Sync strength', keywords: 'follow synchronization', ...follower },
    { label: 'Independence', keywords: 'timing freedom' },
    { label: 'Response speed', keywords: 'follow reaction', ...follower },
    { label: 'Groove inheritance', keywords: 'follow rhythm', ...follower }
  ]),
  ...group('Timing', [
    { label: 'Beat offset', keywords: 'early late ahead behind delay' },
    { label: 'Timing precision', keywords: 'accuracy jitter' },
    { label: 'Eighth swing', keywords: 'shuffle offbeat' },
    { label: 'Groove', keywords: 'rhythm push pull' },
    { label: 'Length variation', keywords: 'note duration' },
    { label: 'Legato', keywords: 'staccato gap overlap' }
  ]),
  ...group('Expression', [
    { label: 'Velocity consistency', keywords: 'dynamics' },
    { label: 'Intensity', keywords: 'velocity strength' },
    { label: 'Accent strength', keywords: 'emphasis' },
    { label: 'Phrase dynamics', keywords: 'phrasing crescendo' },
    { label: 'Expressiveness' },
    { label: 'Attack & release', keywords: 'articulation' },
    { label: 'Pitch stability', keywords: 'tuning detune' },
    { label: 'Vibrato variation' }
  ]),
  ...group('Movement', [
    { label: 'Physical limits', keywords: 'constraints playability' },
    { label: 'Fatigue', keywords: 'stamina' },
    { label: 'Chord spread', keywords: 'strum roll arpeggiate' },
    { label: 'Show playability checks', keywords: 'warnings physical limits' }
  ])
];

const source = { requires: 'Stage selection', hint: 'Choose a numbered source under Position.' };
const mic = { requires: 'Stage selection', hint: 'Choose the main mic or room mic B under Position.' };
const surfaces = 'material ' + options(SURFACES);
const space: Control[] = [
  { label: 'Enable room', keywords: 'bypass acoustics reverb' },
  { label: 'Environment', keywords: 'room preset venue ' + options(SPACE_PRESETS) },
  { label: 'Perspective', keywords: 'listener ' + options(PERSPECTIVES) },
  ...group('Position', [
    { label: 'Stage selection', keywords: 'position move placement instrument source listener main mic room mic' },
    { label: 'Left to right', keywords: 'pan horizontal x' },
    { label: 'Front to back', keywords: 'depth distance y' },
    { label: 'Height', keywords: 'elevation z' },
    { label: 'Facing', keywords: 'angle direction rotation' },
    { label: 'Directionality', keywords: 'source focus', ...source },
    { label: 'Source width', keywords: 'stereo spread', ...source },
    { label: 'Reflections send', keywords: 'source reverb', ...source },
    { label: 'Microphone', keywords: 'mic type neutral dynamic condenser ribbon', ...mic },
    { label: 'Pattern', keywords: 'microphone polar omni cardioid figure eight', ...mic },
    { label: 'Mic sensitivity', keywords: 'microphone gain volume level', ...mic },
    { label: 'Room mic B blend', keywords: 'second microphone mix' },
    { label: 'Compensate for distance', keywords: 'level compensation' }
  ]),
  ...group('Room shape and surfaces', [
    { label: 'Geometry', keywords: GEOMETRIES.join(' ') },
    { label: 'Walls', keywords: surfaces },
    { label: 'Floor', keywords: surfaces },
    { label: 'Ceiling', keywords: surfaces },
    { label: 'Width', keywords: 'size dimensions' },
    { label: 'Length', keywords: 'size dimensions depth' },
    { label: 'Ceiling height', keywords: 'size dimensions' },
    { label: 'Furnishing & audience', keywords: 'occupancy crowd furniture' },
    { label: 'Scattering', keywords: 'diffusion' },
    { label: 'Air absorption', keywords: 'damping treble' },
    { label: 'Early reflections', keywords: 'echo reverb' },
    { label: 'Late reverb', keywords: 'tail reverberation' },
    { label: 'Pre-delay', keywords: 'predelay reverb' },
    { label: 'Decay', keywords: 'rt60 reverb time' },
    { label: 'Stereo width', keywords: 'spread' }
  ]),
  ...group('Background sound', [
    { label: 'Ambience', keywords: 'ambient noise ' + options(backgrounds) },
    { label: 'Ambience level', keywords: 'ambient volume noise' }
  ])
];

// Both the instrument inserts and the master bus render these controls.
const colour = group('Analogue colour', [
  { label: 'Clean', keywords: 'bypass saturation' },
  { label: 'Tape', keywords: 'saturation' },
  { label: 'Amp', keywords: 'amplifier saturation' },
  { label: 'Drive', keywords: 'tape amp saturation distortion' },
  { label: 'Blend', keywords: 'tape amp saturation wet dry mix' },
  { label: 'Body', keywords: 'wood resonance' }
]);
const effects: Control[] = [
  { label: 'Realism preset', keywords: Object.values(realismPresets).map(preset => preset.name).join(' ') },
  ...colour,
  { label: 'Harmonic saturation', keywords: 'harmonics overtones' },
  { label: 'Cabinet', keywords: 'speaker amp' },
  { label: 'Room', keywords: 'reverb ambience' },
  ...group('Analogue texture', [
    { label: 'Transformer', keywords: 'analog warmth even harmonic saturation asymmetry' },
    { label: 'Tape texture', keywords: 'analog tape grain modulation noise' },
    { label: 'Level drift', keywords: 'analog slow gain fluctuation volume' }
  ]),
  ...group('Mechanical noise', [
    { label: 'Noise source', keywords: 'contact guitar pick piano hammer flute breath strings bow' },
    { label: 'Noise level', keywords: 'contact volume' },
    { label: 'Brightness', keywords: 'tone' },
    { label: 'Noise tail', keywords: 'duration decay' }
  ]),
  ...group('Performance variation', [
    { label: 'Off', keywords: 'disable humanization' },
    { label: 'Natural', keywords: 'enable humanization' },
    { label: 'Timing', keywords: 'humanize jitter' },
    { label: 'Velocity spread', keywords: 'dynamics' },
    { label: 'Detune', keywords: 'pitch tuning cents' },
    { label: 'Attack spread' },
    { label: 'Decay spread' },
    { label: 'Release spread' },
    { label: 'Tone spread' },
    { label: 'Sample start', keywords: 'offset trim' }
  ])
];
const master: Control[] = [
  { label: 'Master volume', target: 'Master', keywords: 'level output gain loudness' },
  ...colour,
  ...group('Recording texture', [
    { label: 'Tape hiss', keywords: 'noise' },
    { label: 'Wow', keywords: 'tape pitch wobble' },
    { label: 'Flutter', keywords: 'tape pitch shimmer' },
    { label: 'Crosstalk', keywords: 'stereo bleed' },
    { label: 'Microphone', keywords: 'mic tone' },
    { label: 'Room', keywords: 'reverb ambience' }
  ])
];

const eq: Control[] = [
  { label: 'Enable EQ', keywords: 'parametric equalizer equaliser bypass' },
  { label: 'Slap bass', keywords: 'preset' },
  // Only the selected band's checkbox is mounted. The band buttons are always available.
  ...defaultProcessing().eq.bands.map((_, i) => ({
    label: `Band ${i + 1} on`, requires: `Band ${i + 1}`, keywords: 'enable bypass',
    hint: `Select band ${i + 1} to switch it on or off.`
  })),
  { label: 'Filter', keywords: 'band type highpass lowpass high pass low pass shelf bell notch hpf lpf' },
  { label: 'Frequency', keywords: 'band hz bass mids treble cutoff' },
  { label: 'Gain', keywords: 'band boost cut db' },
  { label: 'Q', keywords: 'bandwidth resonance quality factor' },
  { label: 'Automatic gain compensation', keywords: 'auto gain level match' }
];
const compressor: Control[] = [
  { label: 'Enable compressor', keywords: 'bypass compression dynamics' },
  { label: 'Slap bass', keywords: 'preset' },
  { label: 'Threshold', keywords: 'compression level' },
  { label: 'Ratio', keywords: 'compression amount' },
  { label: 'Attack', keywords: 'compression time' },
  { label: 'Release', keywords: 'compression recovery time' },
  ...group('Advanced compression', [
    { label: 'Knee', keywords: 'soft hard' },
    { label: 'Makeup', keywords: 'make up gain' },
    { label: 'Wet mix', keywords: 'parallel dry blend' },
    { label: 'Sidechain HP', keywords: 'side chain highpass high pass filter hpf bass' },
    { label: 'Automatic makeup gain', keywords: 'auto make up' }
  ])
];
const limiter: Control[] = [
  { label: 'Enable limiter', keywords: 'limiting bypass clipping' },
  { label: 'Input gain', keywords: 'level loudness' },
  { label: 'Threshold', keywords: 'limiting level' },
  { label: 'Ceiling', keywords: 'peak output maximum' },
  ...group('Advanced limiting', [
    { label: 'Lookahead', keywords: 'look ahead' },
    { label: 'Release', keywords: 'recovery time' },
    { label: 'True-peak limiting', keywords: 'truepeak intersample clipping' }
  ])
];

function inserts(panel: 'effects' | 'eq' | 'compressor', controls: Control[]): Setting[] {
  const keywords = 'instrument track ' + (panel === 'compressor' ? 'compressor' : panel === 'effects' ? 'fx' : '');
  return controls.map(control => ({ panel, ...control, keywords: keywords + ' ' + (control.keywords ?? '') }));
}

const settings: Setting[] = [
  ...musicians.map<Setting>(control => ({ panel: 'musicians', ...control })),
  ...space.map<Setting>(control => ({ panel: 'space', ...control })),
  ...inserts('effects', effects),
  ...inserts('eq', eq),
  ...inserts('compressor', compressor),
  ...master.map<Setting>(control => ({ panel: 'master', stage: 'effects', ...control })),
  ...eq.map<Setting>(control => ({ panel: 'master', stage: 'eq', ...control })),
  ...compressor.map<Setting>(control => ({ panel: 'master', stage: 'compressor', ...control })),
  ...limiter.map<Setting>(control => ({ panel: 'master', stage: 'limiter', ...control }))
];

export function mixSettings(family: Family): Setting[] {
  // Match the movement and pitch controls available in MusicianPanel.
  const movement = isFretted(family) || isWind(family) ||
    family === 'piano' || family === 'keys' || family === 'drums' || family === 'bowed';
  return settings.filter(item => {
    if (item.panel !== 'musicians') return true;
    if (item.label === 'Vibrato variation') return family !== 'drums';
    if (item.label === 'Physical limits' || item.label === 'Show playability checks') return movement;
    return true;
  });
}
