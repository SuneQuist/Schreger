<script lang="ts">
  import type { CatalogBank } from '../core/catalog';
  import { MUSESCORE_GENERAL, SOUNDFONT_ACCEPT } from '../core/soundfont';

  let { banks, disabled, referencedBanks, onImport, onRemove, onAddMuseScore }: {
    banks: CatalogBank[];
    disabled: boolean;
    referencedBanks: string[];
    onImport: (file: File) => void;
    onRemove: (id: string) => void;
    onAddMuseScore: () => void;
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
    <button onclick={() => input.click()} disabled={disabled}>+ Import SF2 / SF3</button>
    <input type="file" accept={SOUNDFONT_ACCEPT} hidden bind:this={input} onchange={chooseFile} />

    {#if !banks.some(bank => bank.id === MUSESCORE_GENERAL.id)}
      <div class="library-bank">
        <strong>MuseScore General</strong>
        <small>Optional library · SF3 · 38.1 MiB</small>
        <button disabled={disabled} onclick={onAddMuseScore}>Add library</button>
        <small>Download from this installation if available, or import your local file.</small>
      </div>
    {/if}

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

    <small>Added libraries stay in this browser after successful caching. Keep the original files for backups and other computers. SF3 saves download space, but can still use substantial audio memory.</small>
  </div>
</details>
