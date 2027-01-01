export interface OfflineStatus {
  complete: boolean;
  version?: string;
}

export interface OfflineUpdate {
  registration: ServiceWorkerRegistration;
  ready: boolean;
  reloadRequired: boolean;
  updated: boolean;
}

let registrationPromise: Promise<ServiceWorkerRegistration> | undefined;

export async function registerOffline(): Promise<ServiceWorkerRegistration> {
  if (!('serviceWorker' in navigator) || !window.isSecureContext)
    throw Error('Offline installation requires HTTPS or localhost.');

  const base = import.meta.env.BASE_URL;

  registrationPromise ??= navigator.serviceWorker.register(`${base}sw.js`, {
    updateViaCache: 'none'
  }).finally(() => {
    registrationPromise = undefined;
  });

  return registrationPromise;
}

function workerRequest<T>(worker: ServiceWorker, type: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const channel = new MessageChannel();
    const timeout = window.setTimeout(() => {
      channel.port1.close();
      reject(Error('Offline cache check timed out.'));
    }, 5000);

    channel.port1.onmessage = event => {
      window.clearTimeout(timeout);
      channel.port1.close();

      resolve(event.data as T);
    };

    try {
      worker.postMessage({ type }, [channel.port2]);
    } catch (error) {
      window.clearTimeout(timeout);
      channel.port1.close();
      channel.port2.close();
      reject(error);
    }
  });
}

export function checkOffline(worker: ServiceWorker): Promise<OfflineStatus> {
  return workerRequest<OfflineStatus>(worker, 'offline-status');
}

interface BuildInfo { version: string; updated: boolean }

// Report the controller of this document. A newly installed waiting worker
// may have a different version and is not serving this page yet.
export async function activeWorkerVersion(): Promise<string | undefined> {
  const worker = navigator.serviceWorker?.controller;
  if (!worker) return;
  try {
    const info = await workerRequest<BuildInfo>(worker, 'build-info');
    if (worker === navigator.serviceWorker.controller) return info.version;
  } catch { /* Older workers may not implement the version message. */ }
}

// A build notice is distinct from a waiting-worker notice. Store only this
// identifier, under its own key; never modify project or SoundFont storage.
export function rememberBuild(storage: Pick<Storage, 'getItem' | 'setItem'>, key: string, version: string, previousCache = false): boolean {
  const previous = storage.getItem(key);
  if (previous === version)
    return false;
  storage.setItem(key, version);
  return previous !== null || previousCache;
}

const UPDATE_INTERVAL_MS = 60 * 1000;
const UPDATE_THROTTLE_MS = 5000;
const UPDATE_STATE_POLL_MS = 2000;

// Register on both desktop and mobile, independent of the settings menu.
// A background check never reloads the document or activates a waiting worker.
export function watchOfflineUpdates(onChange: (update: OfflineUpdate) => void): () => void {
  if (!('serviceWorker' in navigator) || !window.isSecureContext)
    return () => {};

  const serviceWorker = navigator.serviceWorker;
  let registration: ServiceWorkerRegistration | undefined;
  let observed: ServiceWorker | null = null;
  let controller = serviceWorker.controller;
  let reloadRequired = false;
  let updated = false;
  const loadedBuild = document.querySelector<HTMLMetaElement>('meta[name="schreger-build"]')?.content;
  const buildKey = `music-studio:last-opened-build:${import.meta.env.BASE_URL}`;
  let inspectedController: ServiceWorker | null = null;
  let remembered = false;

  let disposed = false;
  let checking = false;
  let lastCheck = -Infinity;
  let lastReport: OfflineUpdate | undefined;

  function report() {
    if (!disposed && registration) {
      const next = { registration, ready: Boolean(registration.active && registration.waiting), reloadRequired, updated };
      if (lastReport?.registration === next.registration && lastReport.ready === next.ready &&
        lastReport.reloadRequired === next.reloadRequired && lastReport.updated === next.updated)
        return;
      lastReport = next;
      onChange(next);
    }
  }

  async function inspectController() {
    const current = serviceWorker.controller;
    if (!loadedBuild || !current || current === inspectedController)
      return;
    inspectedController = current;

    try {
      const info = await workerRequest<BuildInfo>(current, 'build-info');
      if (disposed || current !== serviceWorker.controller)
        return;
      reloadRequired = info.version !== loadedBuild;
      if (!reloadRequired && !remembered) {
        // Migration from RC6: the newly activated worker knows whether a
        // previous complete installation existed, even without our old key.
        try {
          updated = rememberBuild(window.localStorage, buildKey, loadedBuild, info.updated);
          remembered = true;
        } catch { /* The version notice is optional when storage is denied. */ }
      }
      report();
    } catch {
      // Pre-RC7 workers do not respond to build-info. Wait for a new worker.
    }
  }

  function observe() {
    const worker = registration?.installing ?? registration?.waiting ?? null;

    if (worker !== observed) {
      observed?.removeEventListener('statechange', observe);
      observed = worker;
      observed?.addEventListener('statechange', observe);
    }

    report();
    void inspectController();
  }

  function controllerChanged() {
    const next = serviceWorker.controller;

    // First installation isn't an update. A subsequent externally activated
    // worker must not silently reload a composition or an unaccepted take.
    if (controller && next && next !== controller)
      reloadRequired = true;

    controller = next;
    observe();
  }

  async function check(force = false) {
    if (disposed || checking || (!force && (!navigator.onLine || Date.now() - lastCheck < UPDATE_THROTTLE_MS)))
      return;

    checking = true;
    lastCheck = Date.now();

    try {
      if (!registration || (!registration.active && !registration.installing && !registration.waiting)) {
        const next = await registerOffline();

        if (disposed)
          return;

        if (registration !== next) {
          registration?.removeEventListener('updatefound', observe);
          registration = next;
          registration.addEventListener('updatefound', observe);
        }
      }

      observe();

      if (navigator.onLine && !registration.installing && !registration.waiting)
        await registration.update();

      if (!disposed)
        observe();
    } catch {
      // An offline or failed update never interrupts the working cached app.
      // The next check retries registration/update; Offline also offers a
      // manual check with a readable error message.
    } finally {
      checking = false;
    }
  }

  function visible() {
    if (!document.hidden)
      void check();
  }

  function connected() {
    if (!document.hidden)
      void check(true);
  }

  serviceWorker.addEventListener('controllerchange', controllerChanged);
  window.addEventListener('focus', visible);
  window.addEventListener('online', connected);
  document.addEventListener('visibilitychange', visible);
  const timer = window.setInterval(visible, UPDATE_INTERVAL_MS);
  // Some browsers expose registration.waiting after the installed event.
  // Poll the local registration state (no extra downloads), not just events.
  const stateTimer = window.setInterval(() => {
    if (!document.hidden && registration)
      observe();
  }, UPDATE_STATE_POLL_MS);

  // Registration is also needed on an offline reopen, when an active worker
  // may already have a fully installed update waiting to be activated.
  void check(true);

  return () => {
    disposed = true;
    window.clearInterval(timer);
    window.clearInterval(stateTimer);
    serviceWorker.removeEventListener('controllerchange', controllerChanged);
    window.removeEventListener('focus', visible);
    window.removeEventListener('online', connected);
    document.removeEventListener('visibilitychange', visible);
    registration?.removeEventListener('updatefound', observe);
    observed?.removeEventListener('statechange', observe);
  };
}

// Only the explicitly requesting page may reload, after the new controller
// actually takes over. The waiting worker refuses while another studio window
// is open. Never use unconditional skipWaiting() on installation.
export function activateOfflineUpdate(registration: ServiceWorkerRegistration): Promise<void> {
  const worker = registration.waiting;
  const serviceWorker = navigator.serviceWorker;

  if (!worker)
    return Promise.reject(Error('No update is waiting. Check offline files again.'));

  const previous = serviceWorker.controller;

  return new Promise((resolve, reject) => {
    const channel = new MessageChannel();
    let finished = false;
    const timer = window.setTimeout(() => finish(Error('Update is taking longer than expected. Save your work, close all Schreger windows, then reopen.')), 20000);

    function finish(error?: Error) {
      if (finished)
        return;

      finished = true;
      window.clearTimeout(timer);
      serviceWorker.removeEventListener('controllerchange', changed);
      channel.port1.close();

      if (error)
        reject(error);
      else
        resolve();
    }

    function changed() {
      if (serviceWorker.controller && serviceWorker.controller !== previous && serviceWorker.controller === worker)
        finish();
    }

    channel.port1.onmessage = event => {
      if (event.data?.accepted !== true)
        finish(Error(event.data?.reason || 'Close other Schreger windows before updating.'));
    };

    serviceWorker.addEventListener('controllerchange', changed);

    try {
      worker.postMessage({ type: 'activate-update' }, [channel.port2]);
      changed();
    } catch (error) {
      channel.port2.close();
      finish(error instanceof Error ? error : Error(String(error)));
    }
  });
}
