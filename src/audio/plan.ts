import { audibleTracks, clamp, type Project, type Track } from '../core/project';
import { TempoMap } from '../core/tempo';

export interface Lane {
  track: Track;
  voice: number;
  lane: number;
}

export interface Event {
  time: number;
  lane: number;
  key: number;
  velocity: number;
  on: boolean;
}

export interface PlaybackPlan {
  lanes: Lane[];
  events: Event[];
  end: number;
}

// Stable per-note/per-voice random number, unaffected by unrelated edits.
export function random01(seed: number, id: string, voice: number): number {
  let hash = (seed ^ Math.imul(voice + 1, 0x9e3779b9)) >>> 0;

  for (let index = 0; index < id.length; index++)
    hash = Math.imul(hash ^ id.charCodeAt(index), 16777619) >>> 0;

  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x7feb352d);
  hash ^= hash >>> 15;
  hash = Math.imul(hash, 0x846ca68b);
  hash ^= hash >>> 16;

  return (hash >>> 0) / 4294967296;
}

export function buildPlan(project: Project): PlaybackPlan {
  const lanes: Lane[] = [];
  const events: Event[] = [];
  const tempo = new TempoMap(project);

  let end = tempo.duration;

  for (const track of audibleTracks(project)) {
    if (!track.notes.length)
      continue;

    const repetition = track.sound.repetition;

    for (let voice = 0; voice < repetition.voices; voice++) {
      // A lane can host different pitches, but not overlapping instances of the same pitch.
      const available: {
        index: number;
        keyEnd: Map<number, number>;
      }[] = [];
      const notes = track.notes.map(note => {
        const spread = voice === 0
          ? 0
          : repetition.random
            ? random01(project.seed, note.id, voice) * repetition.offsetMs
            : repetition.offsetMs * voice / Math.max(1, repetition.voices - 1);

        const start = tempo.secondsAt(note.start) + spread / 1000;
        const finish = tempo.secondsAt(note.start + note.duration) + spread / 1000;

        return { note, start, finish };
      })
        .sort((left, right) => left.start - right.start || left.note.id.localeCompare(right.note.id));

      for (const { note, start, finish } of notes) {
        let lane = available.find(candidate => (candidate.keyEnd.get(note.key) ?? -1) <= start + 1e-9);

        if (!lane) {
          lane = { index: lanes.length, keyEnd: new Map() };

          lanes.push({ track, voice, lane: available.length });
          available.push(lane);
        }

        lane.keyEnd.set(note.key, finish);
        events.push({
          time: start,
          lane: lane.index,
          key: note.key,
          velocity: note.velocity,
          on: true
        }, {
          time: finish,
          lane: lane.index,
          key: note.key,
          velocity: 0,
          on: false
        });

        end = Math.max(end, finish);
      }
    }
  }

  // At equal timestamps, note-off must precede note-on on a reused lane.
  events.sort((left, right) =>
    left.time - right.time ||
    Number(left.on) - Number(right.on) ||
    left.lane - right.lane ||
    left.key - right.key
  );

  if (lanes.length > 256)
    throw Error('Too many simultaneous voice channels (limit 256). Reduce layering or overlaps.');

  if (events.length > 640000)
    throw Error('Playback event limit exceeded.');

  return { lanes, events, end };
}

export function voiceSettings(track: Track, voice: number) {
  const sound = track.sound;
  const voiceCount = sound.repetition.voices;

  const spread = voiceCount > 1 ? voice / (voiceCount - 1) * 2 - 1 : 0;

  return {
    volume: clamp(sound.volume / Math.sqrt(voiceCount), 0, 100),
    pan: clamp(sound.pan + spread * 12, -100, 100),
    pitch: clamp(sound.pitch + (track.instrument.isDrum ? 0 : spread * .055), -12, 12)
  };
}
