import type { Track } from './project';

// Reordering the sidebar is separate from dragging an instrument into its
// arrangement lane, which places another section.
export const TRACK_REORDER_TYPE = 'application/x-schreger-track-order';

// targetIndex describes the final array position, after removing the source.
// Keep track identities and all nested musical data exactly as they are.
export function reorderTrack(tracks: Track[], id: string, targetIndex: number): Track[] {
  const sourceIndex = tracks.findIndex(track => track.id === id);

  if (sourceIndex < 0 || !Number.isInteger(targetIndex))
    return tracks;

  const destination = Math.max(0, Math.min(tracks.length - 1, targetIndex));

  if (sourceIndex === destination)
    return tracks;

  const reordered = [...tracks];
  const [track] = reordered.splice(sourceIndex, 1);
  reordered.splice(destination, 0, track);

  return reordered;
}

export function moveTrack(tracks: Track[], id: string, direction: -1 | 1): Track[] {
  const index = tracks.findIndex(track => track.id === id);

  return index < 0 ? tracks : reorderTrack(tracks, id, index + direction);
}

// A row's upper/lower half is an insertion boundary in the original list.
// Account for the removed source before converting it to a final position.
export function trackDropIndex(
  tracks: readonly Track[], sourceId: string, targetId: string, edge: 'before' | 'after'
): number | null {
  const source = tracks.findIndex(track => track.id === sourceId);
  const target = tracks.findIndex(track => track.id === targetId);

  if (source < 0 || target < 0)
    return null;

  const boundary = target + (edge === 'after' ? 1 : 0);

  return boundary - (source < boundary ? 1 : 0);
}
