import type { AutomationPoint, ImportedSound } from '../automation';
import type { Note, Project, TempoChange, MeterChange } from '../project';

export interface ImportedPart {
  name: string;
  notes: Note[];
  percussion: boolean;
  program?: number;
  bankMSB?: number;
  bankLSB?: number;
  sound?: ImportedSound;
  automation?: AutomationPoint[];
  duration: number;
}

export interface ImportedScore {
  embeddedProject?: Project;
  title: string;
  parts: ImportedPart[];
  warnings: string[];
  // Nonfatal source-format compatibility details, separate from timing warnings.
  compatibility?: string[];
  meter?: [number, number];
  meterChanges?: MeterChange[];
  // Signature identifies accidentals, including the relative major of a minor key.
  keySignature?: string;
  tempos: TempoChange[];
  duration: number;
}

export const MAX_IMPORT_BYTES = 64 * 1024 * 1024;
export const MAX_XML_BYTES = 16 * 1024 * 1024;
export const MAX_IMPORT_NOTES = 20000;
export const MAX_IMPORT_PARTS = 64;
