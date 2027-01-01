<script lang="ts">
  import { onMount } from 'svelte';

  let { onClose }: { onClose: () => void } = $props();

  const base = import.meta.env.BASE_URL;
  const configuredSource = import.meta.env.VITE_SOURCE_URL;
  const sourceUrl = typeof configuredSource === 'string' && configuredSource.startsWith('https://')
    ? configuredSource : undefined;
  const notices = [
    { name: 'GeneralUser GS', license: 'GeneralUser GS v2.0', file: 'GeneralUserGS_LICENSE.txt' },
    { name: 'MuseScore General', license: 'MIT', file: 'MuseScore_General_LICENSE.txt' },
    { name: 'MuseScore General sample credits', license: 'Source inventory', file: 'MuseScore_General_Sample_Sources.csv' },
    { name: 'SpessaSynth Core', license: 'Apache 2.0', file: 'spessasynth_core_LICENSE.txt' },
    { name: 'SpessaSynth Library', license: 'Apache 2.0', file: 'spessasynth_lib_LICENSE.txt' },
    { name: 'VexFlow', license: 'MIT', file: 'vexflow_LICENSE.txt' },
    { name: 'Roboto', license: 'SIL OFL 1.1', file: 'Roboto_LICENSE.txt' },
    { name: 'Jacquarda Bastarda 9', license: 'SIL OFL 1.1', file: 'JacquardaBastarda9_OFL.txt' },
    { name: 'Yarndings 20 Charted', license: 'SIL OFL 1.1', file: 'Yarndings20Charted_OFL.txt' },
    { name: 'Partsong (optional recognition)', license: 'AGPL 3.0', file: 'partsong_LICENSE.txt' },
    { name: 'homr (optional recognition)', license: 'AGPL 3.0', file: 'homr_LICENSE.txt' },
    { name: 'SCC Taiko Drums (not bundled)', license: 'CC BY-SA 4.0 / sample credits', file: 'SCC_Taiko_Drums_original_README.txt' }
  ];

  let dialog!: HTMLDialogElement;
  let closeButton!: HTMLButtonElement;
  let backdropPress = false;

  onMount(() => {
    dialog.showModal();
    closeButton.focus();
  });
</script>

<dialog class="about-schreger" aria-labelledby="about-title" bind:this={dialog} onclose={onClose}
  onpointerdown={(event) => backdropPress = event.target === dialog}
  onpointercancel={() => backdropPress = false}
  onclick={(event) => {
    if (backdropPress && event.target === dialog)
      dialog.close();

    backdropPress = false;
  }}>
  <div class="about-body">
    <header class="panel-heading">
      <h2 id="about-title">About Schreger</h2>
      <button bind:this={closeButton} onclick={() => dialog.close()}>Close</button>
    </header>
    <div class="about-intro">
      <div class="brand">Schreger</div>
      <small>Version 1.0.0-rc.63.3 · Release candidate</small>
      <p>Free and open-source music studio. No accounts, subscriptions or advertising.</p>
      {#if sourceUrl}
        <p><a href={sourceUrl} target="_blank" rel="noopener">Source code</a></p>
      {:else}
        <small>Source code accompanies this release. A public source link is not configured yet.</small>
      {/if}
      <small>Schreger's application code is licensed under GNU AGPL v3. Third-party assets retain their own licenses. Your music does not become AGPL-licensed simply by using Schreger.</small>
      <p><a href={`${base}licenses/Schreger_AGPL-3.0.txt`} target="_blank" rel="noopener">Application license</a> · <a href={`${base}privacy.txt`} target="_blank" rel="noopener">Privacy and local storage</a></p>
    </div>
    <section aria-label="Credits and licenses">
      <h3>Credits and licenses</h3>
      <p><a href={`${base}licenses/README.txt`} target="_blank" rel="noopener">Third-party notice inventory</a></p>
      {#if import.meta.env.VITE_PUBLIC_RELEASE === '1'}
        <p><a href={`${base}licenses/installed-packages.json`} target="_blank" rel="noopener">Installed dependency versions and notices</a></p>
      {/if}
      <dl>
        {#each notices as notice (notice.file)}
          <div>
            <dt><a href={`${base}licenses/${notice.file}`} target="_blank" rel="noopener">{notice.name}</a></dt>
            <dd>{notice.license}</dd>
          </div>
        {/each}
      </dl>
      {#if import.meta.env.VITE_PUBLIC_RELEASE === '1'}
        <p class="texture-credit">Soundboard wood photograph: Marina Reich (Unsplash photo ID HYZLZYJfkIk), supplied and approved for use by the project owner. An original vector finish is used if the photo is unavailable. PDF/image recognition assets are not included.</p>
      {:else}
        <p class="texture-credit">Optional local wood photo: Marina Reich (Unsplash photo ID HYZLZYJfkIk). If unavailable, the original vector finish is used.</p>
      {/if}
    </section>
  </div>
</dialog>

<style>
  .about-schreger {
    width: min(580px, calc(100vw - 24px));
    max-height: calc(100dvh - 24px);
    padding: 0;
    color: var(--text);
    background: var(--panel);
    border: 1px solid var(--control-line);
    border-radius: 4px;
  }
  .about-body { display: flex; flex-direction: column; padding: 16px; gap: 14px; }
  .panel-heading h2 { font-size: 16px; margin: 0; }
  .about-intro { display: flex; flex-direction: column; gap: 8px; align-items: flex-start; }
  p, dl, h3 { margin: 0; }
  h3 { font-size: 14px; font-weight: 500; margin-bottom: 6px; }
  p, dd, dt { font-size: 13px; }
  dl { display: flex; flex-direction: column; margin: 8px 0; }
  dl > div { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 5px 12px; padding: 7px 0; border-top: 1px solid var(--line); }
  dd { margin: 0; color: var(--muted); }
  a { color: var(--text); text-decoration: underline; text-underline-offset: 3px; }
  small, .texture-credit { color: var(--secondary-text); line-height: 1.5; }
</style>
