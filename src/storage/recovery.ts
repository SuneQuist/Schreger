import { backupOrder, expiredBackups, shouldCheckpoint, type Backup } from '../core/recovery';

const DATABASE = 'music-studio-recovery';
const STORE = 'checkpoints';

function openRecovery(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);

    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE, { keyPath: 'id' });
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function listBackups(): Promise<Backup[]> {
  const database = await openRecovery();

  try {
    return await new Promise<Backup[]>((resolve, reject) => {
      const transaction = database.transaction(STORE, 'readonly');
      const request = transaction.objectStore(STORE).getAll();

      request.onsuccess = () => resolve(backupOrder(request.result as Backup[]));
      request.onerror = () => reject(request.error);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    database.close();
  }
}

// Read, deduplicate, insert and prune in one transaction. Concurrent requests
// from autosave or another tab cannot race the backup retention policy.
export async function writeBackup(backup: Backup, force = false): Promise<boolean> {
  const database = await openRecovery();

  try {
    return await new Promise<boolean>((resolve, reject) => {
      const transaction = database.transaction(STORE, 'readwrite');
      const store = transaction.objectStore(STORE);
      const request = store.getAll();
      let inserted = false;

      request.onsuccess = () => {
        const existing = backupOrder(request.result as Backup[]);

        if (!shouldCheckpoint(existing[0], backup, force))
          return;

        store.put(backup);

        for (const id of expiredBackups([...existing, backup]))
          store.delete(id);

        inserted = true;
      };

      transaction.oncomplete = () => resolve(inserted);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    database.close();
  }
}
