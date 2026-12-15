<script lang="ts">
  import type { Note } from '../core/project';
  import { enteredVelocity, selectionVelocity, velocityEdits } from '../ui/note-gesture';

  let { notes, selection, disabled, onEditSelection }: {
    notes: readonly Note[];
    selection: readonly string[];
    disabled: boolean;
    onEditSelection: (notes: Note[]) => void;
  } = $props();

  let value = $derived(selectionVelocity(notes, selection));
  let field = $state<HTMLInputElement>();

  // Commit before a pointer handler can change selection or capture drag
  // originals. Grid and score gestures often prevent the native focus change.
  function finishBeforeSelection(event: PointerEvent) {
    if (field && document.activeElement === field && event.target !== field)
      field.blur();
  }

  function commit(input: HTMLInputElement) {
    const next = enteredVelocity(input.value);
    if (!disabled && next !== null && selection.length) {
      const changes = velocityEdits(notes, selection, next);
      if (changes.length) onEditSelection(changes);
    }
    // Empty, out-of-range and unchanged edits must also restore the display.
    input.value = String(value ?? '');
  }
</script>

<svelte:window onpointerdowncapture={finishBeforeSelection} />

{selection.length ? `Selected velocity (${selection.length})` : 'Velocity'}
<!-- A new selection can have the same stored velocity as the previous one.
     Give it a fresh input so uncommitted browser text never carries across. -->
{#key selection}
  <input
    bind:this={field}
    type="number" min="0" max="127"
    aria-label="Selected notes velocity"
    title={selection.length ? 'Change only the selected notes. 0 makes them silent.' : 'Select notes to edit velocity. New notes start at 100.'}
    placeholder={value === null ? 'Mixed' : ''}
    value={value ?? ''}
    disabled={disabled || !selection.length}
    onchange={event => commit(event.currentTarget)}
    onkeydown={event => {
      if (event.key === 'Escape') event.currentTarget.value = String(value ?? '');
      if (event.key === 'Enter' || event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        event.currentTarget.blur();
      }
    }}
  />
{/key}
