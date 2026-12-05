import { instrumentFamily } from '../core/instruments';
import type { EditorLayout, Patch } from '../core/project';

// Yarndings is a decorative alphabet. These are identity symbols rather than
// literal pictures of instruments, selected to remain distinct at small sizes.
const instrumentGlyphs: Record<EditorLayout, string> = {
  keyboard: 'k',
  percussion: 'n',
  tablature: 'X',
  strings: 'P',
  melodic: 'e',
  mallet: 'q'
};

export function instrumentGlyph(instrument: Patch): string {
  return instrumentGlyphs[instrumentFamily(instrument)];
}

// Avoid displaying the symbol font's underlying ASCII characters when it is
// unavailable. The CSS dot stays visible until a real face has been loaded.
export async function loadInstrumentSymbols(): Promise<void> {
  if (!document.fonts)
    return;

  try {
    const faces = await document.fonts.load('17px "Schreger Symbols"', 'knXPeq');

    if (faces.some(face => face.status === 'loaded'))
      document.documentElement.dataset.instrumentSymbols = 'ready';
  } catch {
    // Optional branding must never prevent startup or offline composition.
  }
}
