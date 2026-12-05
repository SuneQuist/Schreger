import type { Note, TempoChange } from '../project';

export interface ImportedPart {
  name: string;
  notes: Note[];
  percussion: boolean;
  program?: number;
  duration: number;
}

export interface ImportedScore {
  title: string;
  parts: ImportedPart[];
  warnings: string[];
  meter?: [number, number];
  // Signature identifies accidentals, including the relative major of a minor key.
  keySignature?: string;
  tempos: TempoChange[];
  duration: number;
}

export const MAX_IMPORT_BYTES = 64 * 1024 * 1024;
export const MAX_XML_BYTES = 16 * 1024 * 1024;
export const MAX_IMPORT_NOTES = 20000;
export const MAX_IMPORT_PARTS = 64;
