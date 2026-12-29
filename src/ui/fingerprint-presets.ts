import { readFingerprint, type Fingerprint } from '../core/fingerprint';

export interface FingerprintPreset { name:string; fingerprint:Fingerprint }
export const fingerprintStorageKey = 'schreger.reference.fingerprints.1';

// readFingerprint returns only validated numbers, never comparison audio.
export function readFingerprintPresets():FingerprintPreset[] {
  const raw = localStorage.getItem(fingerprintStorageKey);
  if (!raw) return [];
  if (raw.length > 512000) throw Error('Fingerprint storage exceeds its limit.');
  const rows:unknown = JSON.parse(raw);
  if (!Array.isArray(rows)) throw Error('Invalid fingerprint storage.');
  const valid = new Map<string,Fingerprint>();
  for (const row of rows.slice(0,40)) {
    if (typeof row?.name !== 'string') continue;
    const name = row.name.trim();
    if (!name || name.length>48) continue;
    try { valid.set(name,readFingerprint(row.fingerprint)); } catch { /* Skip just this malformed entry. */ }
  }
  return Array.from(valid, ([name,fingerprint])=>({name,fingerprint}));
}

export function updateFingerprintPreset(name:string, fingerprint?:Fingerprint) {
  name = name.trim();
  if (!name || name.length>48) throw Error('Choose a name up to 48 characters long.');
  // Re-read before writing to preserve changes from other browser tabs.
  const next = readFingerprintPresets().filter(item=>item.name!==name);
  if (fingerprint) {
    if (next.length>=40) throw Error('Remove a fingerprint preset before saving another.');
    next.unshift({name,fingerprint:readFingerprint(fingerprint)});
  }
  localStorage.setItem(fingerprintStorageKey,JSON.stringify(next));
  return next;
}
