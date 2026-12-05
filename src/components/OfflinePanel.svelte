<script lang="ts">
  import { onMount } from 'svelte';
  import { registerOffline, checkOffline } from '../storage/offline';

  let status = $state('Checking offline availability…');
  let checking = $state(false);
  let storageStatus = $state('');
  let registration: ServiceWorkerRegistration | undefined;
  let disposed = false;

  async function refresh(retry = false) {
    if (checking || !import.meta.env.PROD)
      return;

    checking = true;

    try {
      const failed = registration && !registration.active && !registration.installing && !registration.waiting;

      if (!registration || (retry && failed))
        registration = await registerOffline();

      if (retry && registration.active && !registration.installing && !registration.waiting)
        await registration.update();

      if (!registration.active) {
        status = registration.installing || registration.waiting
          ? 'Preparing offline files. Leave this tab open until complete.'
          : 'Offline installation did not complete. Reconnect and check offline files to retry.';
      } else {
        const result = await checkOffline(registration.active);

        status = result.complete
          ? 'Ready offline — app and default SoundFont cached.'
          : 'Offline cache incomplete. Reconnect and rebuild or reload.';
      }

      if (registration.waiting)
        status += ' An update is ready. Close settings and use the update banner, or close all studio windows and reopen.';
    } catch (error) {
      status = error instanceof Error ? error.message : String(error);
    } finally {
      checking = false;
    }
  }

  async function persist() {
    try {
      if (!navigator.storage?.persist)
        throw Error('Persistent storage is not supported by this browser.');

      const granted = await navigator.storage.persist();

      storageStatus = granted
        ? 'Persistent storage granted.'
        : 'Storage remains best effort. Keep downloaded project backups.';
    } catch (error) {
      storageStatus = error instanceof Error ? error.message : String(error);
    }
  }

  onMount(() => {
    if (!import.meta.env.PROD) {
      status = 'Offline support is available in the production build.';

      return;
    }

    void refresh();

    const timer = window.setInterval(() => {
      if (!disposed && !registration?.active && status.startsWith('Preparing'))
        void refresh();
    }, 3000);

    const controllerChanged = () => { void refresh(); };

    navigator.serviceWorker?.addEventListener('controllerchange', controllerChanged);

    return () => {
      disposed = true;
      window.clearInterval(timer);
      navigator.serviceWorker?.removeEventListener('controllerchange', controllerChanged);
    };
  });
</script>

<details class="offline-menu" name="toolbar-menu" ontoggle={(event) => {
  if (event.currentTarget.open)
    void refresh();
}}>
  <summary>Offline</summary>
  <div class="offline-options">
    <span role="status">{status}</span>
    <button onclick={() => void refresh(true)} disabled={checking || !import.meta.env.PROD}>Check offline files</button>
    <button onclick={persist}>Keep local storage</button>
    {#if storageStatus}<small>{storageStatus}</small>{/if}
    <small>Use your browser’s Install app option if available. Projects and imported instruments stay on this device.</small>
  </div>
</details>
