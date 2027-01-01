import { fetchAudioAsset } from './audio-assets';
import { BasicSoundBank, SoundBankLoader } from 'spessasynth_core';
import { MAX_BANK_BYTES, validateSoundFont, soundFontVersion, soundFontId, type SoundFontFile } from '../core/soundfont';
import { readCatalogBank, type CatalogBank } from '../core/catalog';

// Use the same SoundFont parser as the playback engine, including its
// GS/XG/GM2 bank and percussion interpretation. No audio device is opened.
export function inspectSoundFont(id: string, name: string, buffer: ArrayBuffer): CatalogBank {
  return readCatalogBank(id, name, buffer, data => SoundBankLoader.fromArrayBuffer(data));
}

export async function inspectImportedBank(file: SoundFontFile): Promise<CatalogBank> {
  if (file.data.size > MAX_BANK_BYTES)
    throw Error('SoundFont exceeds the 256 MiB per-file limit.');

  const buffer = await file.data.arrayBuffer();

  validateSoundFont(buffer);

  if (await soundFontId(buffer) !== file.id)
    throw Error('SoundFont contents do not match the saved library identity.');

  if ((soundFontVersion(buffer) ?? 2) >= 3)
    await BasicSoundBank.ready;

  return inspectSoundFont(file.id, file.name, buffer);
}

export async function loadDefaultCatalog(base: string, retain?:(bytes:Blob)=>void): Promise<CatalogBank> {
  const response = await fetchAudioAsset(base, 'soundfonts/generaluser.sf2');

  if (!response.ok)
    throw Error(`SoundFont HTTP ${response.status}`);

  const bytes=await response.blob();
  const catalog=inspectSoundFont('generaluser', 'GeneralUser GS', await bytes.arrayBuffer());
  retain?.(bytes);
  return catalog;
}
