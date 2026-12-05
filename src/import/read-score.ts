import { parseMusicXml } from '../core/import/musicxml';
import { parseMxl } from '../core/import/mxl';
import { parseMidi } from '../core/import/midi';
import type { ImportedScore } from '../core/import/types';
import { validateScoreFile } from './score-file';
import { recognizeScore } from './recognition';

export async function readScore(
  file: File,
  baseUrl: string,
  signal: AbortSignal,
  progress: (text: string) => void,
  recognitionAllowed = true
): Promise<ImportedScore> {
  const extension = validateScoreFile(file);
  const title = file.name.replace(/\.[^.]+$/, '');

  signal.throwIfAborted();

  switch (extension) {
    case 'musicxml':
    case 'xml':
      return parseMusicXml(await file.text());

    case 'mxl':
      return parseMxl(new Uint8Array(await file.arrayBuffer()));

    case 'mid':
    case 'midi':
      return parseMidi(new Uint8Array(await file.arrayBuffer()), title);

    case 'pdf':
    case 'png':
    case 'jpg':
    case 'jpeg':
    case 'webp':
      if (!recognitionAllowed)
        throw Error('PDF and image recognition is not included in this public release. Import MusicXML, MXL or MIDI instead.');

      return recognizeScore(file, baseUrl, signal, progress);

    default:
      throw Error('Choose MusicXML, MXL, MIDI, PDF, PNG, JPEG or WebP.');
  }
}
