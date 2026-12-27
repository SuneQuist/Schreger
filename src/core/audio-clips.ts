import { clamp, MEDIA, MAX_AUDIO_CLIPS, uid, type AudioClip, type AudioMedia, type AudioTrack, type Project } from './project';
import { TempoMap } from './tempo';

export type AudioEdit = 'move' | 'left' | 'right';
export type AudioSelection = { trackId: string; clipId: string };
export const MIN_CLIP = .01;

export function makeAudioTrack(media: AudioMedia, name: string, tick: number, volume = 100): AudioTrack {
  const length = media.buffer.duration;
  return { id: uid(), name: name.trim().slice(0, 200) || 'Audio', sourceSeconds: length,
    volume, solo: false, muted: false, clips: [{ id: uid(), tick, offset: 0, length }], [MEDIA]: media };
}

export function clipEnd(map: TempoMap, clip: AudioClip) {
  return map.tickAt(map.secondsAt(clip.tick) + clip.length);
}

export function audioEnd(project: Project) {
  if (!project.audioTracks?.length) return 0;
  const map = new TempoMap(project);
  let end = 0;
  for (const track of project.audioTracks)
    for (const clip of track.clips) end = Math.max(end, clipEnd(map, clip));
  // Floating point drift at exact bar lines must not grow the song by a bar.
  return Math.ceil(end - 1e-6);
}

export function audibleAudio(project: Project) {
  const tracks = project.audioTracks ?? [];
  const solo = tracks.some(t => t.solo && !t.muted) || project.tracks.some(t => t.solo && !t.muted);
  return tracks.filter(t => !t.muted && (!solo || t.solo) && t.volume > 0);
}

export function clipCount(project: Project) {
  return project.audioTracks?.reduce((sum, t) => sum + t.clips.length, 0) ?? 0;
}

export function splitAudio(project: Project, track: AudioTrack, clip: AudioClip, tick: number) {
  const map = new TempoMap(project);
  const left = map.secondsAt(tick) - map.secondsAt(clip.tick);
  if (left < MIN_CLIP || clip.length - left < MIN_CLIP) return track;
  if (clipCount(project) >= MAX_AUDIO_CLIPS) throw Error('Audio clip limit reached.');
  const right = { id: uid(), tick, offset: clip.offset + left, length: clip.length - left };
  return { ...track, clips: track.clips.flatMap(c => c.id === clip.id ? [{ ...clip, length:left }, right] : [c]) };
}

// Convert both edges through the tempo map. Seconds in the source stay
// independent of the number of beats covered by a trim.
export function editAudio(map: TempoMap, track: AudioTrack, original: AudioClip, edit: AudioEdit, tick: number): AudioClip {
  const start = map.secondsAt(original.tick);
  const end = start + original.length;
  const min = Math.min(original.length, MIN_CLIP);
  let before = 0, after = Infinity;
  for (const other of track.clips) {
    if (other.id === original.id) continue;
    const at = map.secondsAt(other.tick);
    if (at < start) before = Math.max(before, at + other.length);
    else after = Math.min(after, at);
  }
  // Existing overlaps can arise from tempo edits. Always permit shortening.
  before = Math.min(before, start);
  after = Math.max(after, end);
  const time = map.secondsAt(Math.max(0, tick));
  if (edit === 'move') {
    const at = clamp(time, before, after - original.length);
    return { ...original, tick: map.tickAt(at) };
  }
  if (edit === 'left') {
    const at = clamp(time, Math.max(before, start - original.offset), end - min);
    return { ...original, tick: map.tickAt(at), offset: Math.max(0, original.offset + (at - start)), length: end - at };
  }
  return { ...original, length: clamp(time - start, min, Math.min(after - start, track.sourceSeconds - original.offset)) };
}

export function updateAudio(project: Project, id: string, next: AudioTrack | null): Project {
  const audioTracks = (project.audioTracks ?? []).flatMap(t => t.id !== id ? [t] : next?.clips.length ? [next] : []);
  return { ...project, audioTracks: audioTracks.length ? audioTracks : undefined };
}
