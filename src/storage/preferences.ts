import { DEFAULT_PREFERENCES, normalizePreferences, type Preferences } from '../core/preferences';

const KEY = 'music-studio-view-preferences';

export function loadPreferences(): Preferences {
  try {
    const text = localStorage.getItem(KEY);

    return text ? normalizePreferences(JSON.parse(text)) : { ...DEFAULT_PREFERENCES };
  } catch {
    return { ...DEFAULT_PREFERENCES };
  }
}

export function savePreferences(preferences: Preferences): void {
  localStorage.setItem(KEY, JSON.stringify(preferences));
}
