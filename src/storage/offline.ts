export interface OfflineStatus {
  complete: boolean;
  version?: string;
}

export async function registerOffline(): Promise<ServiceWorkerRegistration> {
  if (!('serviceWorker' in navigator) || !window.isSecureContext)
    throw Error('Offline installation requires HTTPS or localhost.');

  const base = import.meta.env.BASE_URL;

  return navigator.serviceWorker.register(`${base}sw.js`);
}

export function checkOffline(worker: ServiceWorker): Promise<OfflineStatus> {
  return new Promise((resolve, reject) => {
    const channel = new MessageChannel();
    const timeout = window.setTimeout(() => {
      channel.port1.close();
      reject(Error('Offline cache check timed out.'));
    }, 5000);

    channel.port1.onmessage = event => {
      window.clearTimeout(timeout);
      channel.port1.close();

      resolve(event.data as OfflineStatus);
    };

    worker.postMessage({ type: 'offline-status' }, [channel.port2]);
  });
}
