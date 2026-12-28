<script lang="ts">
  import { onMount } from 'svelte';
  import { readInteger } from '../ui/numbers';
  import GridDivisions from './GridDivisions.svelte';
  import { PPQ, type Note, type Patch } from '../core/project';
  import { canSplitNote, canTransposeOctave, canCloseNoteGaps, type NoteAdjustment } from '../core/composition';

  let { notes, instrument, marker, canPaste, onCopy, onCut, onPaste, onDuplicate, onSplit,
    onDelete, onClear, onAll, defaultStep, onAdjust, onClose }: {
    notes: Note[];
    instrument: Patch;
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
    defaultStep: number;
    onAdjust: (adjustment: NoteAdjustment) => boolean;
    onClose: () => void;
  } = $props();

  let dialog: HTMLDialogElement;
  let velocity = $state(100);
  let relative = $state(0);
  let quantizeStep = $state(PPQ / 4);
  let timingMs = $state(8);
  let velocityVariation = $state(5);
  let keepChords = $state(true);
  let editMode = $state<'set-velocity' | 'adjust-velocity' | 'quantize' | 'humanize'>('set-velocity');
  let editError = $state('');
  let valid = $derived(editMode === 'set-velocity' ? Number.isFinite(velocity) && velocity >= 0 && velocity <= 127
    : editMode === 'adjust-velocity' ? Number.isFinite(relative) && relative >= -126 && relative <= 126
      : true);
  let splittable = $derived(notes.some(note => canSplitNote(note, Math.round(marker))));
  let octaveDown = $derived(canTransposeOctave(notes, instrument, -12));
  let octaveUp = $derived(canTransposeOctave(notes, instrument, 12));
  let hasGaps = $derived(canCloseNoteGaps(notes));

  onMount(() => {
    velocity = notes[0]?.velocity ?? 100;
    quantizeStep = defaultStep;
    dialog.showModal();
  });

  function applyAdjustment() {
    if (!valid)
      return;

    const adjustment: NoteAdjustment = editMode === 'set-velocity'
      ? { kind: editMode, value: Math.round(velocity) }
      : editMode === 'adjust-velocity'
        ? { kind: editMode, value: Math.round(relative) }
        : editMode === 'quantize'
          ? { kind: editMode, step: quantizeStep }
          : { kind: editMode, timingMs, velocity: velocityVariation, keepChords };

    if (onAdjust(adjustment))
      dialog.close();
    else
      editError = 'Could not adjust notes. Check the selection and project limits.';
  }

  function run(action: () => void) {
    action();
    dialog.close();
  }

  function moveOctave(semitones: -12 | 12) {
    editError = '';

    if (onAdjust({ kind: 'transpose', semitones }))
      dialog.close();
    else
      editError = 'Could not move the selection by an octave. Check for overlapping notes at the destination.';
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
      <button disabled={!octaveDown} onclick={() => moveOctave(-12)}
        title={instrument.isDrum ? 'Percussion pitches select different drum sounds' : 'Move every selected note down 12 semitones'}>Octave down</button>
      <button disabled={!octaveUp} onclick={() => moveOctave(12)}
        title={instrument.isDrum ? 'Percussion pitches select different drum sounds' : 'Move every selected note up 12 semitones'}>Octave up</button>
      <button disabled={!hasGaps} title="Keep the first selected chord in place and move later chords backwards until they touch. Preserves note lengths and chord voicing." onclick={() => {
        editError = '';
        if (onAdjust({ kind: 'close-gaps' })) dialog.close();
        else editError = 'Could not close the gaps. Check that the selected chords can move without overlapping other notes.';
      }}>Close gaps</button>
      {#if splittable}<button onclick={() => run(onSplit)}>Split at marker</button>{/if}
      <button class="note-delete" onclick={() => run(onDelete)}>Delete</button>
      <button onclick={() => run(onClear)}>Clear selection</button>
    {/if}
    {#if canPaste}<button onclick={() => run(onPaste)}>Paste at marker</button>{/if}
    <button onclick={() => run(onAll)}>Select all</button>
  </div>
  {#if notes.length}
    <div class="note-adjustment">
      <small>{instrument.isDrum
        ? 'Octave changes are unavailable for percussion tracks.'
        : 'Octave changes move the whole selection together and keep its timing and velocities. Notes must remain within MIDI pitches 0–127.'}</small>
      <label class="adjustment-mode">Adjust selection
        <select bind:value={editMode}>
          <option value="set-velocity">Set velocity</option>
          <option value="adjust-velocity">Adjust velocity</option>
          <option value="quantize">Quantize</option>
          <option value="humanize">Humanize</option>
        </select>
      </label>
      {#if editMode === 'set-velocity'}
        <label>Velocity (0 = silent)
          <input type="number" min="0" max="127" bind:value={velocity}
            onchange={event => velocity = readInteger(event.currentTarget, notes[0].velocity)} />
        </label>
      {:else if editMode === 'adjust-velocity'}
        <label>Change by (MIDI units)
          <input type="number" min="-126" max="126" bind:value={relative}
            onchange={event => relative = readInteger(event.currentTarget, 0)} />
        </label>
        <small>Preserves relative dynamics except when a value reaches 1 or 127.</small>
      {:else if editMode === 'quantize'}
        <label>Snap
          <select bind:value={quantizeStep}>
            <GridDivisions />
          </select>
        </label>
        <small>Align note starts while keeping their durations and velocities.</small>
      {:else}
        <label class="variation-range"><span>Timing variation <output>±{timingMs} ms</output></span>
          <input type="range" min="0" max="50" step="1" bind:value={timingMs} />
        </label>
        <label class="variation-range"><span>Velocity variation <output>±{velocityVariation}</output></span>
          <input type="range" min="0" max="30" step="1" bind:value={velocityVariation} />
        </label>
        <label class="keep-chords"><input type="checkbox" bind:checked={keepChords} /> Keep simultaneous notes together</label>
      {/if}
      {#if editMode === 'quantize' || editMode === 'humanize'}
        <small>Timing changes that would overlap other notes are skipped. Existing notes are never shortened or removed.</small>
      {/if}
      {#if editError}<small role="alert" class="note-delete">{editError}</small>{/if}
      <button class="primary" disabled={!valid} onclick={applyAdjustment}>Apply</button>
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
  .note-adjustment { display: flex; flex-direction: column; gap: 10px; margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--line); }
  .note-adjustment label { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .note-adjustment .variation-range { flex-direction: column; align-items: stretch; }
  .variation-range span { display: flex; justify-content: space-between; }
  .variation-range input { width: 100%; }
  .note-adjustment .keep-chords { justify-content: flex-start; }
  .note-adjustment input[type=number] { width: 76px; }
  .note-adjustment small { line-height: 1.4; }
  .note-adjustment output { font-variant-numeric: tabular-nums; }
</style>
