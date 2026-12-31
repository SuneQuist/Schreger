import { applyAutoPerformance, interpretBass } from './auto-performance';
import { familyOf } from './modelling';
import type { Project, Track } from './project';

// This is the boundary between the written part and its playback realization.
// Family-specific interpreters return gestures, never sample data or score
// edits. A performance can be frozen before slicing or repeating the part.
export function performanceSnapshot(written: Track, project: Project): Track {
  if (!written.autoPerformance?.enabled) return written;
  const performed = familyOf(written) === 'bass'
    ? applyAutoPerformance(written, interpretBass(written, project)) : written;
  const snapshot = {...performed};
  delete snapshot.autoPerformance;
  return snapshot;
}
