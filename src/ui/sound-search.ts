import { excitationControls } from '../core/fingerprint';
import { contourKnobs } from '../core/contour';
import { AUTOMATION_PARAMETERS, parameters, type AutomationParameter } from '../core/automation';
import { isFretted, type Family } from '../core/families';
import { isStruck } from '../core/modelling';
import { isSustained } from '../core/sustained';
import { mixSettings } from './mix-search';
import { modelSettings } from './model-search';
import { soundHelp } from './sound-help';

const commonPages = {
  sound: 'Sound', shaping: 'Shaping', automation: 'Automation', model: 'Model',
  musicians: 'Musicians', test: 'Velocity test', reference: 'Reference',
  effects: 'Effects', eq: 'EQ', compressor: 'Dynamics', space: 'Recording Space', master: 'Master'
};
const stages = { effects: 'Level & FX', eq: 'Master EQ', compressor: 'Compressor', limiter: 'Limiter' };

export type Page = keyof typeof commonPages | 'impact' | 'sustain' | 'strings' | 'material' | 'articulation';
export const advancedPages: readonly Page[] = ['test', 'reference', 'master'];
export type Stage = keyof typeof stages;
export type AnalyzerView = 'spectrum' | 'waveform' | 'harmonics';

export interface Setting {
  panel: Page;
  stage?: Stage;
  label: string;
  group?: string;
  keywords?: string;
  target?: string;
  // Focus the disclosure summary for a section rather than activating a control.
  summary?: string;
  // A dependent control can be absent until the user enables its parent.
  requires?: string;
  hint?: string;
  parameter?: AutomationParameter;
  analyzer?: AnalyzerView;
  pageOnly?: boolean;
}

export function panelNames(family: Family): Partial<Record<Page, string>> {
  if (isFretted(family))
    return { ...commonPages, articulation: 'Articulation', strings: 'Strings', material: 'Material' };
  if (isStruck(family))
    return { ...commonPages, impact: family === 'drums' ? 'Kit' : family === 'metal' ? 'Metal' : 'Hammer' };
  if (isSustained(family)) {
    const sustain = family === 'bowed' ? 'Bow' : family === 'voice' ? 'Voice' :
      family === 'synth' ? 'Oscillator' : family === 'freeReed' ? 'Bellows' : 'Breath';
    return { ...commonPages, sustain };
  }
  return commonPages;
}

const controls: Setting[] = [
  { panel: 'sound', label: 'Harmonic reference', analyzer: 'harmonics', keywords: 'fundamental hz pitch' },
  { panel: 'sound', label: 'Volume', keywords: 'instrument level loudness gain' },
  { panel: 'sound', label: 'Pan', keywords: 'balance stereo' },
  { panel: 'sound', label: 'Pitch', keywords: 'transpose tuning bend semitones' },
  ...['Reverb', 'Chorus', 'Echo'].map(label => ({ panel: 'sound' as const, label, group: 'Space' })),
  ...['Voices', 'Spread', 'Random timing'].map(label => ({ panel: 'sound' as const, label, group: 'Repetition' })),
  ...['Attack', 'Decay', 'Release'].map(label => ({ panel: 'shaping' as const, label, group: 'Envelope', keywords: 'adsr' })),
  { panel:'shaping',label:'Advanced excitation',summary:'[data-excitation] > summary',keywords:'performance pressure contact pluck'},
  ...excitationControls.map(([labelKey,label,help])=>({panel:'shaping' as const,label,group:'Advanced excitation',keywords:labelKey+' '+help})),
  { panel: 'shaping', label: 'Harmonic shaping', summary:'.contours > summary', keywords:'selected notes offsets partials' },
  ...contourKnobs.map(k=>({panel:'shaping' as const,label:k.label,group:'Harmonic shaping',keywords:'partial '+k.group+' '+k.help})),
  { panel: 'shaping', label: 'Tone', group: 'Filter', keywords: 'cutoff brightness' },
  { panel: 'shaping', label: 'Resonance', group: 'Filter' },
  { panel: 'shaping', label: 'Glide time', group: 'Portamento' },
  { panel: 'shaping', label: 'Glide enabled', group: 'Portamento' },
  { panel: 'shaping', label: 'Soft pedal' },
  { panel: 'shaping', label: 'Audition velocity' },
  { panel: 'shaping', label: 'Alternate preset', keywords: 'sample variation round robin velocity layers' },
  { panel: 'shaping', label: 'Switching', keywords: 'round robin velocity split', requires: 'Alternate preset',
    hint: 'Choose an alternate preset to change switching.' },
  ...['Alternate from velocity', 'Crossfade'].map(label => ({
    panel: 'shaping' as const, label, group: 'Sample variation', requires: 'Alternate preset',
    hint: 'Choose an alternate preset and set Switching to Velocity split.'
  })),
  ...parameters.map(parameter => {
    const { label, cc } = AUTOMATION_PARAMETERS[parameter];
    return { panel: 'automation' as const, label, parameter, target: 'Parameter',
      keywords: cc >= 0 ? 'midi cc' + cc + ' cc ' + cc : 'midi' };
  }),
  { panel: 'automation', label: 'Transition', keywords: 'curve smooth linear step' },
  { panel: 'automation', label: 'Snap', keywords: 'grid division' },
  { panel: 'automation', label: 'Automation tick' },
  { panel: 'automation', label: 'Automation value', requires: 'Automation switch value' },
  { panel: 'automation', label: 'Follow' },
  { panel: 'test', label: 'Test source', keywords: 'soundfont model sample' },
  { panel: 'test', label: 'Test note', keywords: 'key pitch' },
  { panel: 'reference', label: 'Reference recording', target: 'Choose a WAV or MP3', requires: 'Replace recording',
    keywords: 'compare import file clip wav mp3' },
  ...['Start', 'Length'].map(label => ({ panel: 'reference' as const, label, target: label + ' · s',
    keywords: 'trim clip window', requires: 'Choose a WAV or MP3', hint: 'Load a recording to trim it.' })),
  { panel: 'reference', label: 'Compare with', keywords: 'passage test note selection' },
  ...['Pitch', 'Velocity'].map(label => ({ panel: 'reference' as const, label, group: 'Test note',
    requires: 'Compare with', hint: 'Choose Test note under Compare with.' })),
  { panel: 'reference', label: 'Source start', target: 'Source start · s', keywords: 'passage',
    requires: 'Compare with', hint: 'Choose Source passage under Compare with.' },
  { panel: 'reference', label: 'Match reference', keywords: 'automatic tune knobs adjust selected notes timbre target fit compare sound' },
  { panel:'reference',label:'Instrument fingerprint',summary:'[data-fingerprint] > summary',
    keywords:'resonance resonator capture merge profile blend add reference preset frequency gain decay sensitivity pitch follow' },
  { panel: 'reference', label: 'Matching priorities', target:'Attack texture priority', requires:'Matching depth',
    hint:'Choose Deep to adjust matching priorities.', keywords:'weights scores fundamental harmonic decay noise brightness envelope' },
  { panel: 'reference', label: 'Matching depth', keywords: 'quick detailed deep match fitting waveform' },
  { panel: 'reference', label: 'Parameter locks', summary: 'details[data-match-locks] > summary',
    keywords: 'lock knobs panels freeze protect matching reference' },
  { panel: 'reference', label: 'Compare audio', keywords: 'analyze analyse reference spectrum waves' },
  { panel: 'reference', label: 'Signal inspection', summary: 'details[data-inspection] > summary',
    keywords: 'inspect waveform spectrum harmonics frequency analysis compare time window band expected pitch partial spectrogram overlay onset trace' },
  { panel: 'reference', label: 'Match RMS level', keywords: 'loudness compare volume' },
  { panel: 'reference', label: 'Spectrum window', requires: 'Compare audio', hint: 'Compare audio to inspect the spectrum.' },
  { panel: 'reference', label: 'Inspect partial', requires: 'Compare audio', hint: 'Compare audio to inspect harmonics.' },
  { panel: 'sound', label: 'Spectrum', analyzer: 'spectrum', keywords: 'frequencies analyser fft' },
  { panel: 'sound', label: 'Waveform', analyzer: 'waveform', keywords: 'analyser' },
  { panel: 'sound', label: 'Harmonics', analyzer: 'harmonics', keywords: 'analyser overtones' },
];

function normalize(text: string) {
  return text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ').trim();
}

export function settingIndex(family: Family, isDrum=false) {
  const names = panelNames(family);
  const pages = Object.entries(names).map(([panel, label]) => ({ panel: panel as Page, label, pageOnly: true }));
  const items: Setting[] = [...pages, ...controls, ...modelSettings(family), ...mixSettings(family)];
  if (isDrum) items.push(
    { panel: 'sound', label: 'Drum mic', keywords: 'direct room drums kit distance stage pan kick snare left right position' },
    { panel: 'sound', label: 'Drum clarity', keywords: 'kick bass snare attack muffled underwater drums transient' }
  );
  if (family !== 'other')
    items.push({ panel: 'reference', label: 'Audition source', keywords: 'model sample blend' });
  if (isFretted(family)) {
    for (const label of ['Test technique', 'Single string'])
      items.push({ panel: 'test', label, requires: 'Test source', hint: 'Select Model only or Current blend to use this option.' });
  }

  return items.filter(item => names[item.panel]).map(item => {
    const page = item.analyzer ? 'Analyzer' : names[item.panel];
    const stage = item.stage === 'eq' ? 'EQ' : item.stage && stages[item.stage];
    const advanced = advancedPages.includes(item.panel) ? 'Advanced' : undefined;
    const path = item.pageOnly ? advanced ?? 'Panel' : [advanced, page, stage, item.group].filter(Boolean).join(' · ');
    const title = normalize(item.label);
    const location = normalize(path);
    const description = item.analyzer || item.pageOnly || item.parameter ? '' : soundHelp(item.label);
    const terms = normalize([item.keywords, item.target, description].filter(Boolean).join(' '));
    return { ...item, path, title, location, terms };
  });
}
export type SearchResult = ReturnType<typeof settingIndex>[number];

// Prefer the control name over the panel name and descriptive matches.
// All words must be present, in any order, e.g. "attack master".
export function searchSettings(index: SearchResult[], text: string) {
  const query = normalize(text);
  if (!query) return [];
  const tokens = query.split(' ');
  const scored: { result: SearchResult; score: number }[] = [];
  for (const result of index) {
    const { title, location, terms } = result;
    let score = title === query ? 100 : title.startsWith(query) ? 42 : title.includes(query) ? 28 : 0;
    // Exact group searches list the pages before individual controls.
    if (result.pageOnly && location === query) score += 80;
    for (const token of tokens) {
      if (title.split(' ').includes(token)) score += 12;
      else if (title.includes(token)) score += 8;
      else if (location.includes(token)) score += 4;
      else if (terms.split(' ').includes(token)) score += 2;
      else if (terms.includes(token)) score += 1;
      else { score = -1; break; }
    }
    if (score >= 0) scored.push({ result, score });
  }
  return scored.sort((a, b) => b.score - a.score).map(row => row.result);
}
