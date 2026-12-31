<script lang="ts">
  import type { CatalogBank } from '../core/catalog';
  import { MUSESCORE_GENERAL, SOUNDFONT_ACCEPT } from '../core/soundfont';

  let { banks, disabled, referencedBanks, onImport, onRemove, onAddMuseScore, profileImport=$bindable(false),
    profileStatus,profiling,probeLabel,onProfiles,onCancel,onClearProfiles }: {
    banks: CatalogBank[];
    profileImport:boolean;
    profileStatus:string;
    profiling:boolean;
    probeLabel:string;
    onProfiles:(refresh:boolean)=>void;
    onCancel:()=>void;
    onClearProfiles:()=>void;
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

    <details class="profiles">
      <summary>Preset analysis</summary>
      <p>Find a SoundFont preset in Soundboard → Reference analyzes on demand. Prepare these libraries now for {probeLabel}, a second touch and a neighboring pitch.</p>
      <label><input type="checkbox" bind:checked={profileImport}/> Analyze new imports in this session</label>
      {#if profiling}
        <button onclick={onCancel}>Cancel analysis</button>
      {:else}
        <div>
          <button {disabled} onclick={()=>onProfiles(false)}>Analyze presets</button>
          <button {disabled} onclick={()=>onProfiles(true)}>Rebuild</button>
          <button {disabled} onclick={onClearProfiles}>Clear profiles</button>
        </div>
      {/if}
      <small role="status">{profileStatus||'Only preset measurements are cached. Opening Soundboard or playing the track pauses background work. Run analysis again to resume.'}</small>
    </details>
    <small>Added libraries stay in this browser after successful caching. Keep the original files for backups and other computers. SF3 saves download space, but can still use substantial audio memory.</small>
  </div>
</details>

<style>
  .profiles {font-size:12px;line-height:1.55;min-width:0}
  .profiles summary {cursor:pointer;font-weight:500;color:var(--text)}
  .profiles p,.profiles small {display:block;margin:7px 0;color:var(--muted);overflow-wrap:anywhere}
  .profiles div,.profiles label {display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin:8px 0}
  .profiles input {accent-color:var(--accent)}
  .profiles button {white-space:normal;font-size:12px;padding:5px 8px;min-width:0}
</style>
