import type { AutomationPoint } from './automation';
import { MAX_AUTOMATION_EVENTS, sliceAutomation } from './automation';
import { MAX_PROJECT_TICKS, type ArrangementSection, type Note, type SoundSettings, type Track } from './project';

export interface ArrangementRun {
  track: Track;
  sourceTrackId: string;
  sectionIds: string[];
  soundOverride: boolean;
  start: number;
  end: number;
}

export const MAX_ARRANGED_NOTES = 200000;

export function sectionSourceStart(section: ArrangementSection): number {
  return section.sourceStart ?? section.start;
}

export function sectionSound(track: Track, section: ArrangementSection): SoundSettings {
  return section.sound ?? track.sound;
}

export function sectionAutomation(track: Track, section: ArrangementSection): AutomationPoint[] | undefined {
  return section.automation ?? track.automation;
}

function soundIdentity(sound: SoundSettings): string {
  return JSON.stringify(Object.keys(sound).filter(key => sound[key as keyof SoundSettings] !== undefined).sort().map(key => {
    const value = sound[key as keyof SoundSettings];
    return key === 'repetition'
      ? [key, sound.repetition.voices, sound.repetition.offsetMs, sound.repetition.random]
      : [key, value];
  }));
}

function automationIdentity(points: readonly AutomationPoint[] | undefined): string {
  return JSON.stringify((points ?? []).map(point => [
    point.parameter, point.tick, point.value, point.curve, point.phase ?? null
  ]));
}

function sourceEnd(track: Track): number {
  let end = track.notes.reduce((latest, note) => Math.max(latest, note.start + note.duration), 0);
  for (const point of track.automation ?? [])
    end = Math.max(end, point.tick + 1);
  return end;
}

// Render only the selected source window. A sustained source note crossing a
// trim is heard from the window edge, without destroying its original duration.
export function createNoteWindowReader(notes: readonly Note[]) {
  const ordered = [...notes].sort((left, right) => left.start - right.start);
  let latestEnd = 0;
  const ends = ordered.map(note => latestEnd = Math.max(latestEnd, note.start + note.duration));

  return (sourceStart: number, duration: number, arrangedStart: number): Note[] => {
    const end = sourceStart + duration;
    const result: Note[] = [];
    let low = 0;
    let high = ordered.length;

    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (ends[middle] <= sourceStart)
        low = middle + 1;
      else
        high = middle;
    }

    for (let index = low; index < ordered.length && ordered[index].start < end; index++) {
      const note = ordered[index];
      const first = Math.max(sourceStart, note.start);
      const last = Math.min(end, note.start + note.duration);
      if (last <= first)
        continue;

      result.push({ ...note, start: arrangedStart + first - sourceStart, duration: last - first });
    }

    return result;
  };
}

export function notesForWindow(notes: readonly Note[], sourceStart: number, duration: number, arrangedStart: number): Note[] {
  return createNoteWindowReader(notes)(sourceStart, duration, arrangedStart);
}

// Playback and file writers share this projection. Consecutive sections with
// the same source progression and settings form one run, so an ordinary split
// does not add an attack to a note that sustains across the boundary.
export function renderTrackSections(track: Track, coalesce = true): ArrangementRun[] {
  if (track.sections === undefined)
    return [{ track, sourceTrackId: track.id, sectionIds: [], soundOverride: false, start: 0, end: sourceEnd(track) }];

  interface Window {
    start: number;
    duration: number;
    sourceStart: number;
    sectionIds: string[];
    soundOverride: boolean;
    sound: SoundSettings;
    automation: AutomationPoint[] | undefined;
    identity: string;
  }

  const windows: Window[] = [];
  const sounds = new WeakMap<SoundSettings, string>();
  const automations = new WeakMap<AutomationPoint[], string>();

  for (const section of [...track.sections].sort((left, right) => left.start - right.start)) {
    const sourceStart = sectionSourceStart(section);
    const sound = sectionSound(track, section);
    const automation = sectionAutomation(track, section);
    const soundOverride = section.sound !== undefined;
    let soundKey = sounds.get(sound);
    if (soundKey === undefined) {
      soundKey = soundIdentity(sound);
      sounds.set(sound, soundKey);
    }
    let automationKey = automation ? automations.get(automation) : '';
    if (automationKey === undefined) {
      automationKey = automationIdentity(automation);
      automations.set(automation!, automationKey);
    }
    const identity = `${soundOverride}:${section.automation !== undefined}:${soundKey}:${automationKey}`;
    const previous = windows.at(-1);

    if (previous && previous.start + previous.duration === section.start &&
        previous.sourceStart + previous.duration === sourceStart && previous.identity === identity) {
      previous.duration += section.duration;
      previous.sectionIds.push(section.id);
    } else {
      windows.push({ start: section.start, duration: section.duration, sourceStart,
        sectionIds: [section.id], soundOverride, sound, automation, identity });
    }
  }

  const readNotes = createNoteWindowReader(track.notes);
  let noteCount = 0;
  let automationCount = 0;
  const runs = new Map<string, ArrangementRun>();
  for (const window of windows) {
    if (window.sourceStart < 0 || window.sourceStart + window.duration > MAX_PROJECT_TICKS)
      throw Error('This arrangement section exceeds the source timeline limit.');

    const effective = { ...track, sound: window.sound, automation: window.automation };
    const notes = readNotes(window.sourceStart, window.duration, window.start);
    noteCount += notes.length;
    if (noteCount > MAX_ARRANGED_NOTES)
      throw Error('Arranged note limit exceeded. Reduce repeated source placements.');

    const automation = sliceAutomation(effective, window.sourceStart, window.sourceStart + window.duration)
      ?.map(point => ({ ...point, tick: point.tick + window.start }));
    automationCount += automation?.length ?? 0;
    if (automationCount > MAX_AUTOMATION_EVENTS)
      throw Error('Arranged automation limit exceeded. Reduce repeated source placements.');

    const identity = coalesce ? window.identity : `${runs.size}:${window.identity}`;
    const previous = runs.get(identity);
    if (previous) {
      previous.sectionIds.push(...window.sectionIds);
      previous.end = Math.max(previous.end, window.start + window.duration);
      previous.track.notes.push(...notes);
      if (automation?.length) {
        previous.track.automation ??= [];
        previous.track.automation.push(...automation);
      }
      continue;
    }

    runs.set(identity, {
      sourceTrackId: track.id,
      sectionIds: [...window.sectionIds],
      soundOverride: window.soundOverride,
      start: window.start,
      end: window.start + window.duration,
      track: {
        ...track,
        id: `${track.id}:section:${window.sectionIds[0]}`,
        sound: window.sound,
        notes,
        sections: undefined,
        automation
      }
    });
  }

  // Disjoint sections can reuse the same configured channels. Each window
  // starts with chased Step controls, preventing interpolation across silence.
  // Their notes were clipped before grouping, so omitted source gaps stay quiet.
  return [...runs.values()];
}

export function arrangedNotes(track: Track): Note[] {
  const runs = renderTrackSections(track);
  if (track.sections === undefined)
    return track.notes;

  const seen = new Set<string>();
  const reserved = new Set(track.notes.map(note => note.id));
  let occurrence = 0;
  return runs.flatMap(run => run.track.notes.map(note => {
    let id = note.id;
    if (seen.has(id)) {
      do {
        id = `${run.sectionIds[0]}:${note.id}:placement:${occurrence++}`;
      } while (seen.has(id) || reserved.has(id));
    }
    seen.add(id);
    return id === note.id ? note : { ...note, id };
  })).sort((left, right) => left.start - right.start || left.key - right.key);
}
