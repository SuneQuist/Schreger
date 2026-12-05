import { copyPatch, gm, patchId, type Patch } from './project';
import type { ImportedPart } from './import/types';
import { validateSoundFont } from './soundfont';

// A bank's catalog is usable without an AudioContext or a synthesizer.
export interface CatalogBank {
  id: string;
  name: string;
  size: number;
  presets: Patch[];
}

// The parser owns its sample storage. The catalog retains only plain patches.
interface ParsedSoundBank {
  presets: readonly Patch[];
  destroySoundBank(): void;
}

export function readCatalogBank(
  id: string,
  name: string,
  buffer: ArrayBuffer,
  parse: (buffer: ArrayBuffer) => ParsedSoundBank
): CatalogBank {
  validateSoundFont(buffer);

  const bank = parse(buffer);

  try {
    const presets = bank.presets.map(preset => copyPatch({
      name: preset.name,
      program: preset.program,
      bankMSB: preset.bankMSB,
      bankLSB: preset.bankLSB,
      isDrum: preset.isDrum,
      bankId: id === 'generaluser' ? undefined : id
    }));

    if (!presets.length)
      throw Error('SoundFont contains no instruments.');

    return { id, name, size: buffer.byteLength, presets };
  } finally {
    bank.destroySoundBank();
  }
}

export interface InstrumentOption {
  id: string;
  instrument: Patch;
  bankName: string;
}

function normalized(text: string): string {
  return text.toLowerCase()
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

export function catalogOptions(banks: readonly CatalogBank[]): InstrumentOption[] {
  const options = new Map<string, InstrumentOption>();

  for (const bank of banks) {
    for (const instrument of bank.presets) {
      const id = patchId(instrument);

      if (!options.has(id))
        options.set(id, { id, instrument, bankName: bank.name });
    }
  }

  return [...options.values()].sort((left, right) =>
    left.instrument.name.localeCompare(right.instrument.name) ||
    left.bankName.localeCompare(right.bankName) || left.id.localeCompare(right.id)
  );
}

export function searchInstruments(options: readonly InstrumentOption[], query: string): InstrumentOption[] {
  const words = normalized(query).split(' ').filter(Boolean);

  return options.filter(option => {
    const instrument = option.instrument;
    const address = `${instrument.bankMSB}:${instrument.bankLSB}:${instrument.program}`;
    const category = instrument.isDrum ? 'drums percussion kit' : 'melodic instrument';
    const searchable = normalized(`${instrument.name} ${option.bankName} ${category} ${address}`);

    return words.every(word => searchable.includes(word));
  });
}

export function preferredInstrument(part: ImportedPart, presets: readonly Patch[], selected: Patch): Patch {
  const compatible = presets.filter(preset => preset.isDrum === part.percussion);
  const standard = compatible.filter(preset =>
    !preset.bankId && preset.bankMSB === 0 && preset.bankLSB === 0
  );

  // MIDI program numbers in the import model are already zero-based.
  const addressMatch = part.program === undefined || part.bankMSB === undefined ? undefined :
    [...compatible].sort((a, b) => Number(Boolean(a.bankId)) - Number(Boolean(b.bankId))).find(preset =>
      preset.program === part.program && preset.bankMSB === part.bankMSB && preset.bankLSB === (part.bankLSB ?? 0));
  if (addressMatch)
    return copyPatch(addressMatch);

  const programMatch = part.program === undefined ? undefined :
    standard.find(preset => preset.program === part.program) ??
    compatible.find(preset => preset.program === part.program && preset.bankMSB === 0 && preset.bankLSB === 0);

  if (programMatch)
    return copyPatch(programMatch);

  if (!presets.length && part.program !== undefined)
    return { ...gm(part.program, part.name.slice(0, 200), part.percussion), bankMSB: part.bankMSB ?? 0, bankLSB: part.bankLSB ?? 0 };

  const partName = ` ${normalized(part.name)} `;
  const named = [...standard, ...compatible].filter(preset => {
    const name = normalized(preset.name);

    return name.length > 0 && partName.includes(` ${name} `);
  });

  // Prefer the longest matching name (e.g. "Electric Piano" over "Piano").
  named.sort((left, right) => right.name.length - left.name.length);

  const selectedMatch = compatible.find(preset => patchId(preset) === patchId(selected));
  const fallback = standard.find(preset => preset.program === 0) ?? compatible[0];
  const unavailable = selected.isDrum === part.percussion ? selected :
    gm(0, part.percussion ? 'Standard Kit' : 'Grand Piano', part.percussion);

  return copyPatch(named[0] ?? selectedMatch ?? fallback ?? unavailable);
}

export interface ImportChoice {
  enabled: boolean;
  destination: string;
  instrument: Patch;
}

export function initialImportChoices(
  parts: readonly ImportedPart[],
  presets: readonly Patch[],
  selected: Patch
): ImportChoice[] {
  return parts.map(part => ({
    enabled: part.notes.length > 0,
    destination: 'new',
    instrument: preferredInstrument(part, presets, selected)
  }));
}
