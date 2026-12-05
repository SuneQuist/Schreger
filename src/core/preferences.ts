import { DEFAULT_ZOOM, MIN_EDITOR_ZOOM, MIN_ARRANGEMENT_ZOOM, MIN_SCORE_ZOOM, MAX_ZOOM } from './timeline';

export type Theme = 'dark' | 'light' | 'system';

export interface Preferences {
  theme: Theme;
  zoom: number;
  scoreZoom: number;
  arrangementZoom: number;
  tracksWidth: number;
  soundWidth: number;
}

export const DEFAULT_PREFERENCES: Preferences = {
  theme: 'dark',
  zoom: DEFAULT_ZOOM,
  scoreZoom: DEFAULT_ZOOM,
  arrangementZoom: DEFAULT_ZOOM,
  tracksWidth: 220,
  soundWidth: 236
};

export const PANEL_MIN_WIDTH = 160;
export const PANEL_MAX_WIDTH = 380;

function bounded(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value))
    return fallback;

  return Math.round(Math.max(min, Math.min(max, value)));
}

function timelineZoom(value: unknown, fallback: number, minimum: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value))
    return fallback;

  return Math.max(minimum, Math.min(MAX_ZOOM, Math.round(value * 1000) / 1000));
}

export function normalizePreferences(value: unknown): Preferences {
  if (typeof value !== 'object' || value === null)
    return { ...DEFAULT_PREFERENCES };

  const input = value as Record<string, unknown>;
  const theme = input.theme === 'light' || input.theme === 'system' || input.theme === 'dark'
    ? input.theme
    : DEFAULT_PREFERENCES.theme;

  return {
    theme,
    zoom: timelineZoom(input.zoom, DEFAULT_PREFERENCES.zoom, MIN_EDITOR_ZOOM),
    scoreZoom: bounded(input.scoreZoom, DEFAULT_PREFERENCES.scoreZoom, MIN_SCORE_ZOOM, MAX_ZOOM),
    arrangementZoom: timelineZoom(input.arrangementZoom, DEFAULT_PREFERENCES.arrangementZoom, MIN_ARRANGEMENT_ZOOM),
    tracksWidth: bounded(input.tracksWidth, DEFAULT_PREFERENCES.tracksWidth, PANEL_MIN_WIDTH, PANEL_MAX_WIDTH),
    soundWidth: bounded(input.soundWidth, DEFAULT_PREFERENCES.soundWidth, PANEL_MIN_WIDTH, PANEL_MAX_WIDTH)
  };
}
