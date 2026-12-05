<script module lang="ts">
  export type SettingsCategory = 'project' | 'arrangement' | 'instrument' | 'sound' | 'application';
</script>

<script lang="ts">
  import { onMount, type Snippet } from 'svelte';

  let { category, onCategory, onClose, notice, children }: {
    category: SettingsCategory | null;
    onCategory: (category: SettingsCategory | null) => void;
    onClose: () => void;
    notice: string;
    children: Snippet;
  } = $props();

  const categories: { id: SettingsCategory; title: string; description: string }[] = [
    { id: 'project', title: 'Project', description: 'Open, save, import and export' },
    { id: 'arrangement', title: 'Arrangement', description: 'Tempo, meter and song duration' },
    { id: 'instrument', title: 'Instrument', description: 'Instrument, notation and editing' },
    { id: 'sound', title: 'Soundboard', description: 'Sound shaping and live frequency analysis' },
    { id: 'application', title: 'Application', description: 'Appearance, recovery, offline and about' }
  ];

  let dialog: HTMLDialogElement;
  let closeButton: HTMLButtonElement;
  let body: HTMLDivElement;

  let title = $derived(categories.find(item => item.id === category)?.title ?? 'Settings');

  onMount(() => {
    dialog.showModal();
    closeButton.focus();
  });

  function navigate(next: SettingsCategory | null) {
    onCategory(next);
    body.scrollTop = 0;
  }
</script>

<dialog class="mobile-settings" aria-labelledby="mobile-settings-title" bind:this={dialog} onclose={onClose}>
  <header class="mobile-settings-header">
    {#if category}
      <button aria-label="Back to settings" onclick={() => navigate(null)}>‹</button>
    {/if}
    <h2 id="mobile-settings-title">{title}</h2>
    <button bind:this={closeButton} onclick={() => dialog.close()}>Close</button>
  </header>

  <div class="mobile-settings-body" bind:this={body}>
    {#if notice}<p class="notice" role="status">{notice}</p>{/if}

    {#if category === null}
      {#each categories as item (item.id)}
        <button class="settings-category" onclick={() => navigate(item.id)}>
          <span>{item.title}<small>{item.description}</small></span>
          <span aria-hidden="true">›</span>
        </button>
      {/each}
    {:else}
      {@render children()}
    {/if}
  </div>
</dialog>
