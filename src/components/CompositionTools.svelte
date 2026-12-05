<script lang="ts">
  import { formatNumber } from '../ui/numbers';
  import type { Pattern } from '../core/project';

  let {
    selectedCount,
    noteCount,
    clipboard,
    patterns,
    position,
    totalTicks,
    measureTicks,
    beatTicks,
    notice,
    disabled,

    onSelectAll,
    onClear,
    onCopy,
    onCut,
    onPaste,
    onDuplicate,
    onDelete,
    onSavePattern,
    onRemovePattern
  }: {
    selectedCount: number;
    noteCount: number;
    clipboard: Pattern | null;
    patterns: Pattern[];
    position: number;
    totalTicks: number;
    measureTicks: number;
    beatTicks: number;
    notice: string;
    disabled: boolean;

    onSelectAll: () => void;
    onClear: () => void;
    onCopy: () => void;
    onCut: () => void;
    onPaste: (pattern: Pattern) => void;
    onDuplicate: () => void;
    onDelete: () => void;
    onSavePattern: (name: string) => void;
    onRemovePattern: (id: string) => void;
  } = $props();

  let patternName = $state('');
  let patternId = $state('');

  let pattern = $derived(patterns.find(candidate => candidate.id === patternId));
  let pastePosition = $derived(Math.round(position));
  let canInsert = $derived(!disabled && pastePosition < totalTicks);

  function positionLabel(ticks: number): string {
    if (ticks >= totalTicks)
      return 'End of arrangement';

    const barNumber = Math.floor(ticks / measureTicks) + 1;
    const beatNumber = 1 + ticks % measureTicks / beatTicks;

    return `Bar ${barNumber}, beat ${formatNumber(beatNumber)}`;
  }

  function storePattern() {
    const name = patternName.trim();

    if (!name)
      return;

    onSavePattern(name);
    patternName = '';
  }
</script>

<div class="composition-tools" aria-label="Composition tools">
  <div class="composition-row">
    <span class="layout-name">{selectedCount} selected</span>

    <button onclick={onSelectAll} disabled={disabled || !noteCount}>All</button>
    <button onclick={onClear} disabled={disabled || !selectedCount}>Clear</button>
    <button onclick={onCopy} disabled={disabled || !selectedCount} title="Ctrl+C">Copy</button>
    <button onclick={onCut} disabled={disabled || !selectedCount} title="Ctrl+X">Cut</button>
    <button onclick={onDuplicate} disabled={disabled || !selectedCount} title="Ctrl+D">Duplicate</button>
    <button onclick={onDelete} disabled={disabled || !selectedCount}>Delete</button>

    <button
      disabled={!canInsert || !clipboard}
      onclick={() => clipboard && onPaste(clipboard)}
      title="Ctrl+V: paste at playback marker"
    >Paste</button>

    <small class="paste-position" title={`Tick ${pastePosition}`}>
      Paste at: {positionLabel(pastePosition)}
    </small>
  </div>

  {#if notice}
    <small class="composition-notice" role="status">{notice}</small>
  {/if}

  <details>
    <summary>Patterns ({patterns.length})</summary>

    <div class="composition-row">
      <input
        aria-label="Pattern name"
        placeholder="Name this pattern"
        maxlength="80"
        bind:value={patternName}
        {disabled}
      />

      <button onclick={storePattern} disabled={disabled || !selectedCount || !patternName.trim()}>
        Save selection
      </button>

      <select aria-label="Saved pattern" bind:value={patternId} disabled={disabled || !patterns.length}>
        <option value="">Choose pattern…</option>
        {#each patterns as saved (saved.id)}
          <option value={saved.id}>{saved.name} · {saved.notes.length} notes</option>
        {/each}
      </select>

      <button disabled={!canInsert || !pattern} onclick={() => pattern && onPaste(pattern)}>
        Insert
      </button>
      <button disabled={disabled || !pattern} onclick={() => pattern && onRemovePattern(pattern.id)}>
        Remove
      </button>
    </div>

    <small>Patterns are inserted at the playback marker as independent copies using the destination track's sound.</small>
  </details>
</div>
