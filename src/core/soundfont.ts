export const MAX_IMPORTED_BANKS = 4;
export const MAX_BANK_BYTES = 256 * 1024 * 1024;
export const MAX_LIBRARY_BYTES = 256 * 1024 * 1024;
export const SOUNDFONT_ACCEPT = '.sf2,.sf3';

// Pin the optional download to the owner-supplied MuseScore General v0.2 SF3.
// A local import of the exact same bytes has the same project/library identity.
export const MUSESCORE_GENERAL = {
  id: '5b85b6c2c61d10b2b91cddd41efcce7b25cd31c8271d511c73afafbef20b6fa3',
  name: 'MuseScore General',
  filename: 'MuseScore_General.sf3',
  path: 'soundfonts/musescore-general.sf3',
  size: 39900972
} as const;

export interface SoundFontFile {
  id: string;
  name: string;
  data: Blob;
}

export function isSoundFontFilename(name: string): boolean {
  return /\.sf[23]$/i.test(name);
}

// Check the common SF2/SF3 RIFF container before passing bytes to SpessaSynth.
// This is intentionally not a complete SoundFont/sample decoder.
export function validateSoundFont(buffer: ArrayBuffer): void {
  if (buffer.byteLength < 12 || buffer.byteLength > MAX_BANK_BYTES)
    throw Error('SoundFont must be between 12 bytes and 256 MiB.');

  const header = new DataView(buffer);
  const riff = header.getUint32(0, false);
  const size = header.getUint32(4, true);
  const format = header.getUint32(8, false);

  if (riff !== 0x52494646 || format !== 0x7366626b || size + 8 !== buffer.byteLength)
    throw Error('Invalid SoundFont RIFF container. Extract the .sf2 or .sf3 file first.');
}

// SF3 uses the same RIFF form as SF2, so the version is in INFO/ifil.
// Sniff it rather than trusting a user-controlled filename.
export function soundFontVersion(buffer: ArrayBuffer): number | undefined {
  validateSoundFont(buffer);

  const view = new DataView(buffer);

  for (let offset = 12; offset + 8 <= buffer.byteLength;) {
    const size = view.getUint32(offset + 4, true);
    const end = offset + 8 + size;

    if (end > buffer.byteLength)
      return undefined;

    if (size >= 4 && view.getUint32(offset, false) === 0x4c495354 &&
      view.getUint32(offset + 8, false) === 0x494e464f) {
      for (let field = offset + 12; field + 8 <= end;) {
        const length = view.getUint32(field + 4, true);

        if (field + 8 + length > end)
          return undefined;

        if (length >= 4 && view.getUint32(field, false) === 0x6966696c)
          return view.getUint16(field + 8, true);

        field += 8 + length + (length % 2);
      }
    }

    offset = end + (size % 2);
  }

  return undefined;
}

// These are stored-file limits, not guarantees about decoded sample memory.
// The default bank is not included in the additional-library allowance.
export function checkSoundFontCapacity(banks: readonly { id: string; size: number }[], size: number): void {
  const imported = banks.filter(bank => bank.id !== 'generaluser');
  const total = imported.reduce((sum, bank) => sum + bank.size, 0);

  if (!Number.isSafeInteger(size) || size < 12 || size > MAX_BANK_BYTES)
    throw Error('SoundFont must be between 12 bytes and 256 MiB.');

  if (imported.length >= MAX_IMPORTED_BANKS)
    throw Error('The current library supports four additional SoundFonts.');

  if (total + size > MAX_LIBRARY_BYTES)
    throw Error('Additional SoundFont file-size limit reached (256 MiB total).');
}

export async function soundFontId(buffer: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', buffer);

  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function readSoundFont(file: File): Promise<SoundFontFile> {
  if (!isSoundFontFilename(file.name))
    throw Error('Choose an extracted .sf2 or .sf3 file. SFZ, WAV and archives are not supported.');

  if (file.size < 12 || file.size > MAX_BANK_BYTES)
    throw Error('SoundFont must be between 12 bytes and 256 MiB.');

  const buffer = await file.arrayBuffer();
  validateSoundFont(buffer);

  // Content identities survive a file rename, a browser restart and project transfer.
  const id = await soundFontId(buffer);

  return {
    id,
    name: id === MUSESCORE_GENERAL.id ? MUSESCORE_GENERAL.name : file.name.slice(0, 200),
    data: file.slice(0, file.size, 'application/octet-stream')
  };
}

// Only download from this installation's own asset path, on explicit request.
// Limit the streamed body before allocation beyond the known file size.
export async function downloadMuseScoreGeneral(base: string, request = fetch): Promise<SoundFontFile> {
  const response = await request(`${base}${MUSESCORE_GENERAL.path}`);

  if (!response.ok || !response.body)
    throw Error('Optional MuseScore General library unavailable. Import MuseScore_General.sf3 from your computer instead.');

  const buffer = new ArrayBuffer(MUSESCORE_GENERAL.size);
  const bytes = new Uint8Array(buffer);
  const reader = response.body.getReader();
  let received = 0;
  let finished = false;

  try {
    for (;;) {
      const { done, value } = await reader.read();

      if (done) {
        finished = true;
        break;
      }

      if (received + value.byteLength > bytes.length)
        throw Error('The optional SoundFont is larger than expected. Import it manually if it is another version.');

      bytes.set(value, received);
      received += value.byteLength;
    }
  } finally {
    if (!finished)
      await reader.cancel().catch(() => {});

    reader.releaseLock();
  }

  if (received !== bytes.length || await soundFontId(buffer) !== MUSESCORE_GENERAL.id)
    throw Error('MuseScore General download is incomplete or differs from the supported version. Import a verified local file instead.');

  validateSoundFont(buffer);

  return { id: MUSESCORE_GENERAL.id, name: MUSESCORE_GENERAL.name, data: new Blob([buffer], { type: 'application/octet-stream' }) };
}
