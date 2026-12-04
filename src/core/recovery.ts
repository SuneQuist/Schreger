import { parseProject, uid, type Project } from './project';

export const BACKUP_LIMIT = 10;
export const BACKUP_INTERVAL_MS = 120_000;

export interface Backup {
  id: string;
  name: string;
  createdAt: number;
  data: string;
}

export function createBackup(project: Project, createdAt = Date.now()): Backup {
  return {
    id: uid(),
    name: project.name,
    createdAt,
    data: JSON.stringify(project)
  };
}

export function backupOrder(backups: readonly Backup[]): Backup[] {
  return [...backups].sort((left, right) =>
    right.createdAt - left.createdAt || right.id.localeCompare(left.id)
  );
}

export function expiredBackups(backups: readonly Backup[]): string[] {
  return backupOrder(backups).slice(BACKUP_LIMIT).map(backup => backup.id);
}

export function restoreBackup(backup: Backup): Project {
  return parseProject(backup.data);
}

export function shouldCheckpoint(previous: Backup | undefined, next: Backup, force = false): boolean {
  if (previous?.data === next.data)
    return false;

  return force || !previous || next.createdAt - previous.createdAt >= BACKUP_INTERVAL_MS;
}
