<script lang="ts">
  import { ARTICULATIONS, quickActions, fallbackTechnique, actionLabel, type NoteActions } from '../core/articulation';
  import { beginStrings, familyOf, modelTuning } from '../core/modelling';
  import { isFretted } from '../core/families';
  import { noteName } from '../core/instruments';
  import type { Track, Note } from '../core/project';

  let { track, selection, disabled, onNoteProperties }: {
    track: Track;
    selection: readonly string[];
    disabled: boolean;
    onNoteProperties: (changes: Note[]) => void;
  } = $props();

  let notes = $derived.by(() => {
    if (!selection.length) return [];
    const ids = new Set(selection);
    return track.notes.filter(note => ids.has(note.id));
  });
  let first = $derived(notes[0]?.articulation ?? 'normal');
  let technique = $derived(notes.some(note=>note.actions)
    ? notes.every(n => JSON.stringify(n.actions) === JSON.stringify(notes[0].actions)) ? 'custom' : ''
    : notes.every(note => (note.articulation ?? 'normal') === first) ? first : '');
  let single = $derived(notes.length === 1 ? notes[0] : undefined);
  let strings = $derived.by(() => {
    const note = single;
    if (!note) return [];
    return modelTuning(beginStrings(track)).map((open, string) => ({
      open, string, fret: note.key - open
    })).filter(item => item.fret >= 0 && item.fret <= 24);
  });

  function assign(value: string) {
    const id = ARTICULATIONS.find(item => item.id === value)?.id;
    if (!id || disabled) return;
    const edited = notes.filter(note => note.actions || (note.articulation ?? 'normal') !== id)
      .map(note => ({ ...note, actions: undefined, articulation: id === 'normal' ? undefined : id }));
    if (edited.length) onNoteProperties(edited);
  }

  let dialog = $state<HTMLDialogElement>();
  let draft = $state<NoteActions>(quickActions());
  function combine() {
    const note = notes[0];
    if (!note || disabled) return;
    draft = { ...(note.actions ?? quickActions(note.articulation)) };
    dialog?.showModal();
  }
  function apply() {
    if (!notes.length || disabled) return;
    dialog?.close();
    onNoteProperties(notes.map(note=>({ ...note, actions:{ ...draft }, articulation:fallbackTechnique(draft) })));
  }

  function assignString(value: string) {
    if (!single || disabled) return;
    const string = value === '' ? undefined : Number(value);
    if (string === single.fingering?.string) return;
    onNoteProperties([{ ...single, fingering: string === undefined ? undefined : { string } }]);
  }
</script>

{#if isFretted(familyOf(track))}
  <label class="note-technique">
    Articulation
    <select aria-label="Selected notes articulation" value={technique} disabled={disabled || !notes.length}
      title={!notes.length ? 'Select notes to assign a playing technique' : track.articulation?.enabled === false
        ? 'Simulation is off. Enable it in Soundboard → Articulation.' : 'Apply a playing technique to the selected notes'}
      onchange={event => assign(event.currentTarget.value)}>
      {#if technique === ''}<option value="" disabled>Mixed</option>{/if}
      {#if technique === 'custom'}<option value="custom" disabled>Custom</option>{/if}
      {#each ARTICULATIONS as item}
        <option value={item.id}>{item.label}</option>
      {/each}
    </select>
  </label>
  <button class="combine-actions" title="Combine strike, damping and pitch transition" disabled={disabled || !notes.length} onclick={combine}>Combine</button>
  <dialog class="combine-dialog" bind:this={dialog} aria-label="Combine actions">
    <form onsubmit={e=>{ e.preventDefault(); apply(); }}>
      <h3>Combine actions</h3>
      <small>Apply to {notes.length} selected {notes.length === 1 ? 'note' : 'notes'}. Velocity stays unchanged.</small>
      <label>Strike
        <select bind:value={draft.strike}>
          <option value="finger">Finger</option><option value="pick">Pick</option><option value="slap">Slap</option>
          <option value="pop">Pop</option><option value="tap">Tap</option>
        </select>
      </label>
      <label>Damping
        <select value={draft.mute} onchange={e=>{
          draft.mute=e.currentTarget.value as NoteActions['mute'];
          if (draft.mute === 'dead') draft.transition='normal';
        }}>
          <option value="none">None</option><option value="light">Light mute</option><option value="palm">Palm mute</option>
          <option value="heavy">Heavy mute</option><option value="dead">Dead note (X)</option>
        </select>
      </label>
      <label>Transition
        <select bind:value={draft.transition} disabled={draft.mute === 'dead'}>
          <option value="normal">Normal</option><option value="hammer">Hammer-on</option><option value="pull">Pull-off</option>
          <option value="slide">Slide</option><option value="bend">Bend</option>
        </select>
      </label>
      {#if draft.transition === 'bend'}
        <label>Bend in semitones <input type="number" step="0.1" min="-12" max="12" required bind:value={draft.bend} /></label>
      {:else if draft.transition !== 'normal'}
        <small>Place the note after a connected note on the same string.</small>
      {/if}
      <strong>{actionLabel(draft)}</strong>
      <footer>
        <button type="button" onclick={()=>dialog?.close()}>Cancel</button>
        <button type="submit" disabled={disabled || !notes.length}>Apply</button>
      </footer>
    </form>
  </dialog>
  {#if single && (single.fingering || ((technique !== 'normal' || track.articulation?.physical?.enabled) && strings.length))}
    <label class="note-string">
      String
      <select aria-label="Selected note string" value={single.fingering?.string ?? ''} {disabled}
        title="Choose a string and fret without changing the note's pitch"
        onchange={event => assignString(event.currentTarget.value)}>
        <option value="">Auto</option>
        {#if single.fingering && !strings.some(item => item.string === single?.fingering?.string)}
          <option value={single.fingering.string} disabled>Unassigned</option>
        {/if}
        {#each strings as item}
          <option value={item.string}>{item.string + 1} · {noteName(item.open)} · fret {item.fret}</option>
        {/each}
      </select>
    </label>
  {/if}
{/if}

<style>
  .combine-dialog { width:min(360px,92vw); max-height:90dvh; color:#eee; background:#242424; border:1px solid #555; padding:20px; }
  .combine-dialog::backdrop { background:#0009; }
  form { display:grid; gap:14px; white-space:normal; }
  h3 { margin:0; }
  small { color:#ccc; line-height:1.5; }
  .combine-dialog label { display:flex; align-items:center; justify-content:space-between; gap:10px; }
  .combine-dialog :is(select,input) { width:48%; min-width:0; height:36px; }
  footer { display:flex; justify-content:flex-end; gap:8px; }
  footer button { min-height:34px; min-width:76px; }
</style>
