import { FAMILIES, isFretted } from './families';
import { STRUCK_FAMILIES } from './struck';
import { isSustained } from './sustained';

// Relative to the active instrument so later edits to shared knobs still work.
// Retain the family tag if a note is pasted onto an unrelated instrument.
export interface NoteColour {
  profile: string;
  offsets: Record<string, number>;
}

const fields = new Map<string, readonly string[]>();
for (const { id } of FAMILIES) {
  fields.set(id + ':sound', ['tone']);
  if (isFretted(id)) fields.set(id + ':material', ['harmonics', 'decay', 'hardness', 'pickup']);
  if (isSustained(id)) fields.set(id + ':sustained', ['colour', 'resonance', 'release']);
  if (STRUCK_FAMILIES.some(f => f === id)) fields.set(id + ':impact', ['hardness', 'damping']);
}

export function readNoteColour(raw: unknown): NoteColour {
  const invalid = (): never => { throw Error('Invalid note colour settings.'); };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return invalid();
  const { profile, offsets } = raw as NoteColour;
  const keys = fields.get(profile);
  if (!keys || !offsets || typeof offsets !== 'object' || Array.isArray(offsets)) return invalid();
  const entries = Object.entries(offsets);
  if (!entries.length || entries.some(([name, n]) => !keys.includes(name) || !Number.isFinite(n) || Math.abs(n) > 100))
    return invalid();
  return { profile, offsets: Object.fromEntries(entries) };
}
