import type { SustainedFamily } from '../core/sustained';

// Ordered like timbreKeys. Soundboard search and the knobs use these names together.
type Control = [label: string, help: string];
const fields: Record<SustainedFamily, Control[]> = {
  bowed: [
    ['Bow speed', 'A faster stroke puts more energy into the string.'],
    ['Bow pressure', 'Higher pressure brings out bright, biting overtones.'],
    ['Contact position', 'Move away from the bridge to change which overtones ring.'],
    ['Bow friction', 'Adds a soft scrape at contact and through each stroke.'],
    ['Body resonance', 'Emphasises the warm body and upper ring of the violin family.']
  ],
  brass: [
    ['Breath pressure', 'Harder blowing makes the note louder and brighter.'],
    ['Embouchure', 'Tighter lips give high harmonics more bite.'],
    ['Tube colour', 'Shifts the strongest tube resonance up or down.'],
    ['Breath noise', 'Mixes turbulent air into the pitched buzz.'],
    ['Bell resonance', 'Emphasises the frequencies radiating from the bell.']
  ],
  flute: [
    ['Breath pressure', 'A stronger air jet produces a fuller tone.'],
    ['Jet brightness', 'Raises the whistle above a breathy fundamental.'],
    ['Air angle', 'Changes the balance of even and odd harmonics.'],
    ['Air leakage', 'Adds a soft rush of air to the pitched note.'],
    ['Bore resonance', 'Makes the upper register more prominent.']
  ],
  reed: [
    ['Breath pressure', 'Higher pressure drives the reed harder.'],
    ['Reed bite', 'Brings out the upper harmonics of the reed.'],
    ['Bore shape', 'Shift from hollow odd harmonics to a more open sound.'],
    ['Air leakage', 'Adds a quiet hiss to each note.'],
    ['Bore resonance', 'Emphasises the nasal ring of the air column.']
  ],
  freeReed: [
    ['Bellows pressure', 'More pressure makes the reed stronger and louder.'],
    ['Reed brightness', 'Lets more high overtones through.'],
    ['Reed shape', 'Changes which parts of the reed buzz stand out.'],
    ['Air leakage', 'Mixes in a little escaping air.'],
    ['Case resonance', 'Emphasises the midrange of the instrument.']
  ],
  voice: [
    ['Breath support', 'More air gives the vowel more strength.'],
    ['Vocal brightness', 'Lifts the higher harmonics of the sung pitch.'],
    ['Vowel', 'Move from oo through ah towards ee.'],
    ['Breathiness', 'Adds flowing air around the voice.'],
    ['Vowel focus', 'Makes the peaks that define each vowel stronger.']
  ],
  synth: [
    ['Oscillator level', 'Drive the oscillator for a stronger, brighter note.'],
    ['Filter cutoff', 'Open the filter to hear more high harmonics.'],
    ['Wave shape', 'Blend a bright saw wave into a hollow square wave.'],
    ['Noise', 'Add a small amount of filtered noise.'],
    ['Filter resonance', 'Emphasise the band around the cutoff.']
  ]
};

export function sustainedControls(family: SustainedFamily): Control[] {
  return [
    ...fields[family],
    [family === 'synth' ? 'Pitch drift' : 'Natural vibrato', 'Lets pitch and colour fluctuate gently after the attack.'],
    ['Release', 'Higher values let the note fade for longer after key up.']
  ];
}
