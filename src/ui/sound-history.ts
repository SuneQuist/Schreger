import { activeImpact, activeSustained } from '../core/modelling';
import { sectionsForTrack } from '../core/arrangement';
import { sectionSound, sectionSourceStart } from '../core/arrangement-render';
import { barBoundaries, barTicks, songTicks, type Project } from '../core/project';

// Projects contain JSON values. Ignore absent versus undefined properties,
// while keeping array order and every defined structural value significant.
function equalValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') return false;
  if (Array.isArray(left) || Array.isArray(right))
    return Array.isArray(left) && Array.isArray(right) && left.length === right.length &&
      left.every((value, index) => equalValue(value, right[index]));

  const first = left as Record<string, unknown>;
  const second = right as Record<string, unknown>;
  const keys = Object.keys(first).filter(key => first[key] !== undefined);
  return keys.length === Object.keys(second).filter(key => second[key] !== undefined).length &&
    keys.every(key => Object.hasOwn(second, key) && equalValue(first[key], second[key]));
}

/** Sound-only history can keep the current transport and held notes running. */
export function canApplySoundHistory(previous: Project, next: Project): boolean {
  const { tracks: previousTracks, masterVolume: _previousMaster, mixEffects: _previousMix, space: _previousSpace, ...previousStructure } = previous;
  const { tracks: nextTracks, masterVolume: _nextMaster, mixEffects: _nextMix, space: _nextSpace, ...nextStructure } = next;
  if (!equalValue(previousStructure, nextStructure) || previousTracks.length !== nextTracks.length) return false;

  const measure = barTicks(previous);
  const total = songTicks(previous);
  const boundaries = barBoundaries(previous, previous.bars);

  return previousTracks.every((previousTrack, index) => {
    const nextTrack = nextTracks[index];
    const { sound: previousSound, drumClarity: _previousClarity, drumInRoom: _previousDrumRoom, mixEffects: _beforeEffects, articulation: _beforeArticulation, sections: _previousSections, ...previousTrackStructure } = previousTrack;
    const { sound: nextSound, drumClarity: _nextClarity, drumInRoom: _nextDrumRoom, mixEffects: _afterEffects, articulation: _afterArticulation, sections: _nextSections, ...nextTrackStructure } = nextTrack;
    // A held voice owns its initial settings. Existing scheduled attacks
    // use a live cell, so changing only the current exciter can keep playing.
    if (previousTrack.modelling !== nextTrack.modelling) {
      const a=activeSustained(previousTrack), b=activeSustained(nextTrack);
      if(a?.enabled && b?.enabled && a.family===b.family)
        nextTrackStructure.modelling={...nextTrack.modelling,
          sustained:{...nextTrack.modelling?.sustained,[a.family]:a}};
      const before = activeImpact(previousTrack), after = activeImpact(nextTrack);
      if (before?.enabled && after?.enabled && before.family === after.family) {
        nextTrackStructure.modelling = { ...nextTrack.modelling,
          impacts:{ ...nextTrack.modelling?.impacts, [before.family]:before } };
      }
    }
    // Rebuild the plan when an undo changes string allocation, companion
    // presets, or sampled gates. Other knobs affect only future attacks.
    const beforeModel = _beforeArticulation?.physical, afterModel = _afterArticulation?.physical;
    if (!!beforeModel?.enabled !== !!afterModel?.enabled ||
      ((beforeModel?.companion.alternate || afterModel?.companion.alternate) &&
        !equalValue(beforeModel?.companion, afterModel?.companion))) return false;
    if (!equalValue(previousTrackStructure, nextTrackStructure) ||
      !equalValue(previousSound.repetition, nextSound.repetition)) return false;

    // The first section sound edit materializes the existing implicit windows.
    // Their generated IDs and placement stay the same, so this is still a
    // sound edit rather than an arrangement edit.
    const before = sectionsForTrack(previousTrack, measure, total, boundaries);
    const after = sectionsForTrack(nextTrack, measure, total, boundaries);
    if (before.length !== after.length) return false;

    return before.every((previousSection, sectionIndex) => {
      const nextSection = after[sectionIndex];
      const { sound: _previousSound, sourceStart: _previousSource, ...previousSectionStructure } = previousSection;
      const { sound: _nextSound, sourceStart: _nextSource, ...nextSectionStructure } = nextSection;
      return equalValue(previousSectionStructure, nextSectionStructure) &&
        sectionSourceStart(previousSection) === sectionSourceStart(nextSection) &&
        equalValue(sectionSound(previousTrack, previousSection).repetition, sectionSound(nextTrack, nextSection).repetition);
    });
  });
}
