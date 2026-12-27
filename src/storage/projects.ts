import { audioProjectBlob } from './audio-project';
import { parseProject, type Project } from '../core/project';

const KEY = 'music-studio-v1-project';

export function loadLocal(): Project | null {
  const text = localStorage.getItem(KEY);

  return text ? parseProject(text) : null;
}

export function saveLocal(project: Project) {
  localStorage.setItem(KEY, JSON.stringify(project));
}

export function downloadProject(project: Project) {
  const audio = Boolean(project.audioTracks?.length);
  const blob = audio ? audioProjectBlob(project) : new Blob(
    [JSON.stringify(project, null, 2)],
    { type: 'application/json' }
  );

  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');

  link.href = url;
  link.download = `${
    project.name
      .replace(/[^\p{L}\p{N} _-]/gu, '_')
      .slice(0, 80) || 'project'
  }.${audio ? 'schreger' : 'music.json'}`;

  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
