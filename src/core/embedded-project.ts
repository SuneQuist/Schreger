import { parseProject, songTicks, type Project } from './project';
import { MAX_IMPORT_BYTES, type ImportedScore } from './import/types';

// A versioned, opt-in copy of the native project. Never merge its notes or
// controls into a score that may have been edited in another application.
const prefix = 'Schreger/1\n';
const maxBytes = 20_000_000;
const utf8 = new TextEncoder();
const midiTag = 0x53636872; // Schr
export const projectField = 'schreger-project';

export function projectPayload(project: Project): string {
  // MIDI / MusicXML never expose recordings, sample names or local cache IDs.
  const instruments=new Set(project.tracks.map(t=>t.id));
  const space=project.space && { ...project.space, sources:Object.fromEntries(
    Object.entries(project.space.sources).filter(([id])=>instruments.has(id))) };
  const clean = parseProject(JSON.stringify({ ...project, space, audioTracks: undefined }));
  const text = prefix + JSON.stringify(clean);
  if (utf8.encode(text).length > maxBytes)
    throw Error('This project is too large to embed. Save it separately and export the standard score.');
  return text;
}

// Keep MThd, track count, timing and every MTrk byte unchanged. The optional
// private chunk follows the final track and uses the same big-endian framing.
export function appendMidiProject(score: Uint8Array, project: Project): Uint8Array<ArrayBuffer> {
  const payload = utf8.encode(projectPayload(project));
  const length = score.length + 8 + payload.length;
  if (length > MAX_IMPORT_BYTES) throw Error('Combined MIDI exceeds 64 MB. Save the project separately.');
  const result = new Uint8Array(length);
  result.set(score);
  const view = new DataView(result.buffer);
  view.setUint32(score.length, midiTag);
  view.setUint32(score.length + 4, payload.length);
  result.set(payload, score.length + 8);
  return result;
}

export function midiPayload(bytes: Uint8Array): string | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  if (bytes.length < 14 || view.getUint32(0) !== 0x4d546864 || view.getUint32(4) < 6) return;
  let offset = 8 + view.getUint32(4);
  const tracks = view.getUint16(10);
  if (!tracks) return;
  for (let i = 0; i < tracks; i++) {
    if (offset + 8 > bytes.length || view.getUint32(offset) !== 0x4d54726b) return;
    offset += 8 + view.getUint32(offset + 4);
  }
  let payload: string | undefined;
  while (offset + 8 <= bytes.length) {
    const tag = view.getUint32(offset);
    const size = view.getUint32(offset + 4);
    offset += 8;
    if (tag === midiTag) {
      if (payload !== undefined || size > maxBytes || offset + size > bytes.length) return '';
      try {
        payload = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(offset, offset + size));
      } catch { return ''; }
    }
    offset += size;
  }
  return payload;
}

export function withEmbeddedProject(payload: string | undefined, readStandard: () => ImportedScore): ImportedScore {
  if (payload === undefined) return readStandard();
  let project: Project;
  try {
    if (!payload.startsWith(prefix) || utf8.encode(payload).length > maxBytes) throw Error();
    project = parseProject(payload.slice(prefix.length));
    if (project.audioTracks?.length) throw Error('External audio references are not accepted.');
  } catch {
    const score = readStandard();
    score.warnings.push('The attached Schreger project was invalid or unsupported. Only the standard score is available.');
    return score;
  }
  try {
    return { ...readStandard(), embeddedProject: project };
  } catch (error) {
    // All-silent scores and arrangements expanded beyond the regular score
    // limits can still contain a complete, independently validated project.
    return {
      title: project.name, duration: songTicks(project), tempos: [], parts: [],
      warnings: ['Standard score unavailable. ' + (error instanceof Error ? error.message : 'Score import failed.')],
      embeddedProject: project
    };
  }
}
