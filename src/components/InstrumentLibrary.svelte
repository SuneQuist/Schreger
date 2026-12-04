<script lang="ts">
  import type { CatalogBank } from '../core/catalog';

  let { banks, disabled, referencedBanks, onImport, onRemove }: {
    banks: CatalogBank[];
    disabled: boolean;
    referencedBanks: string[];
    onImport: (file: File) => void;
    onRemove: (id: string) => void;
  } = $props();

  let input: HTMLInputElement;

  function chooseFile(event: Event) {
    const target = event.currentTarget as HTMLInputElement;
    const file = target.files?.[0];

    target.value = '';

    if (file && !disabled)
      onImport(file);
  }
</script>

<details class="library-panel">
  <summary>SoundFont libraries ({banks.length})</summary>

  <div class="library-content">
    <button onclick={() => input.click()} disabled={disabled}>+ Import .sf2</button>
    <input type="file" accept=".sf2" hidden bind:this={input} onchange={chooseFile} />

    {#each banks as bank (bank.id)}
      <div class="library-bank">
        <strong title={bank.name}>{bank.name}</strong>
        <small>{bank.presets.length} presets · {(bank.size / 1048576).toFixed(1)} MiB</small>

        {#if bank.id !== 'generaluser'}
          <button
            class="quiet"
            disabled={disabled || referencedBanks.includes(bank.id)}
            title={referencedBanks.includes(bank.id) ? 'Used by this project' : 'Forget the cached SoundFont'}
            onclick={() => onRemove(bank.id)}
          >Forget</button>
        {/if}
      </div>
    {/each}

    <small>Imported files stay in this browser. Keep the originals for backups and other computers.</small>
  </div>
</details>
