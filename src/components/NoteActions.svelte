<script lang="ts">
  import { onMount } from 'svelte';
  import type { Note } from '../core/project';
  import { canSplitNote } from '../core/composition';

  let { notes, marker, canPaste, onCopy, onCut, onPaste, onDuplicate, onSplit,
    onDelete, onClear, onAll, onVelocity, onClose }: {
    notes: Note[];
    marker: number;
    canPaste: boolean;
    onCopy: () => void;
    onCut: () => void;
    onPaste: () => void;
    onDuplicate: () => void;
    onSplit: () => void;
    onDelete: () => void;
    onClear: () => void;
    onAll: () => void;
    onVelocity: (velocity: number) => void;
    onClose: () => void;
  } = $props();

  let dialog: HTMLDialogElement;
  let velocity = $state(100);
  let splittable = $derived(notes.some(note => canSplitNote(note, Math.round(marker))));

  onMount(() => {
    velocity = notes[0]?.velocity ?? 100;
    dialog.showModal();
  });

  function run(action: () => void) {
    action();
    dialog.close();
  }
</script>

<dialog class="note-actions" aria-labelledby="note-actions-title" bind:this={dialog} onclose={onClose}>
  <div class="panel-heading">
    <h2 id="note-actions-title">{notes.length ? `${notes.length} selected` : 'Note actions'}</h2>
    <button onclick={() => dialog.close()}>Close</button>
  </div>
  <div class="note-action-buttons">
    {#if notes.length}
      <button onclick={() => run(onCut)}>Cut</button>
      <button onclick={() => run(onCopy)}>Copy</button>
      <button onclick={() => run(onDuplicate)}>Duplicate</button>
      {#if splittable}<button onclick={() => run(onSplit)}>Split at marker</button>{/if}
      <button class="note-delete" onclick={() => run(onDelete)}>Delete</button>
      <button onclick={() => run(onClear)}>Clear selection</button>
    {/if}
    {#if canPaste}<button onclick={() => run(onPaste)}>Paste at marker</button>{/if}
    <button onclick={() => run(onAll)}>Select all</button>
  </div>
  {#if notes.length}
    <div class="editor-tools velocity-action">
      <label>Velocity <input type="number" min="1" max="127" bind:value={velocity} /></label>
      <button disabled={!Number.isFinite(velocity) || velocity < 1 || velocity > 127}
        onclick={() => run(() => onVelocity(Math.round(velocity)))}>Apply</button>
    </div>
  {/if}
</dialog>

<style>
  .note-actions {
    width: min(390px, calc(100vw - 24px));
    max-height: calc(100dvh - 24px);
    overflow: auto;
    background: var(--panel);
    color: var(--text);
    border: 1px solid var(--control-line);
    border-radius: 3px;
    padding: 12px;
  }
  .note-actions::backdrop { background: #0006; }
  .note-actions h2 { font-size: 15px; margin: 0; }
  .note-action-buttons { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; }
  .note-action-buttons button { min-height: 36px; }
  .note-delete { color: #e88c8c; }
  .velocity-action { margin-top: 12px; }
</style>
