export const MAX_IMPORTED_BANKS = 4;
export const MAX_BANK_BYTES = 128 * 1024 * 1024;
export const MAX_LIBRARY_BYTES = 256 * 1024 * 1024;

export interface SoundFontFile {
  id: string;
  name: string;
  data: Blob;
}

// Check the container before sending untrusted bytes to the synthesizer.
// This is intentionally not a complete SF2 parser.
export function validateSoundFont(buffer: ArrayBuffer): void {
  if (buffer.byteLength < 12 || buffer.byteLength > MAX_BANK_BYTES)
    throw Error('SoundFont must be between 12 bytes and 128 MiB.');

  const header = new DataView(buffer);
  const riff = header.getUint32(0, false);
  const size = header.getUint32(4, true);
  const format = header.getUint32(8, false);

  if (riff !== 0x52494646 || format !== 0x7366626b || size + 8 !== buffer.byteLength)
    throw Error('Invalid SoundFont RIFF container. Extract the .sf2 file first.');
}

export async function soundFontId(buffer: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', buffer);

  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function readSoundFont(file: File): Promise<SoundFontFile> {
  if (!file.name.toLowerCase().endsWith('.sf2'))
    throw Error('Choose an extracted .sf2 file. SFZ, WAV and archives are not supported yet.');

  if (file.size > MAX_BANK_BYTES)
    throw Error('SoundFont exceeds the 128 MiB per-file limit.');

  const buffer = await file.arrayBuffer();

  validateSoundFont(buffer);

  // Content identities survive a file rename, a browser restart and project transfer.
  const id = await soundFontId(buffer);

  return {
    id,
    name: file.name.slice(0, 200),
    data: new Blob([buffer], { type: 'application/octet-stream' })
  };
}
