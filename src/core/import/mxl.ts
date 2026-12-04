import { parseMusicXml, parseXml } from './musicxml';
import { ScoreArchive } from './zip';
import { MAX_XML_BYTES, type ImportedScore } from './types';

export async function parseMxl(bytes: Uint8Array): Promise<ImportedScore> {
  const archive = new ScoreArchive(bytes);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const container = await archive.read('META-INF/container.xml', 65536);
  const document = parseXml(decoder.decode(container));
  const rootFiles = Array.from(document.getElementsByTagNameNS('*', 'rootfile'));
  const rootFile = rootFiles.find(file => file.getAttribute('media-type') === 'application/vnd.recordare.musicxml+xml') ?? rootFiles[0];
  const path = rootFile?.getAttribute('full-path');

  if (!path || path.startsWith('/') || path.includes('\\') || path.split('/').includes('..'))
    throw Error('Invalid MusicXML archive root file.');

  const score = await archive.read(path, MAX_XML_BYTES);

  return parseMusicXml(decoder.decode(score));
}
