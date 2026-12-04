import { MAX_IMPORT_BYTES, MAX_XML_BYTES } from '../core/import/types';

export const SCORE_EXTENSIONS = [
  'xml', 'musicxml', 'mxl', 'mid', 'midi', 'pdf', 'png', 'jpg', 'jpeg', 'webp'
] as const;

export type ScoreExtension = typeof SCORE_EXTENSIONS[number];

export const SCORE_FILE_ACCEPT = SCORE_EXTENSIONS.map(extension => `.${extension}`).join(',');

export function validateScoreFile(file: File): ScoreExtension {
  if (!file.size || file.size > MAX_IMPORT_BYTES)
    throw Error('Choose a nonempty score file under 64 MB.');

  const extension = file.name.includes('.')
    ? file.name.split('.').pop()?.toLowerCase()
    : undefined;

  const supported = SCORE_EXTENSIONS.find(candidate => candidate === extension);

  if (!supported)
    throw Error('Choose MusicXML, MXL, MIDI, PDF, PNG, JPEG or WebP.');

  if ((supported === 'xml' || supported === 'musicxml') && file.size > MAX_XML_BYTES)
    throw Error('MusicXML must be under 16 MB.');

  return supported;
}

export function selectScoreFile(files: readonly File[]): File {
  if (files.length !== 1)
    throw Error('Choose or drop one score file at a time.');

  const file = files[0];

  validateScoreFile(file);

  return file;
}
