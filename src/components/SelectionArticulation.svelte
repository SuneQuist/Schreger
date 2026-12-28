<script lang="ts">
  import { ARTICULATIONS } from '../core/articulation';
  import { bassTuning, noteName } from '../core/instruments';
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
  let technique = $derived(notes.every(note => (note.articulation ?? 'normal') === first) ? first : '');
  let single = $derived(notes.length === 1 ? notes[0] : undefined);
  let strings = $derived.by(() => {
    const note = single;
    if (!note) return [];
    return bassTuning(track.instrument).map((open, string) => ({
      open, string, fret: note.key - open
    })).filter(item => item.fret >= 0 && item.fret <= 24);
  });

  function assign(value: string) {
    const id = ARTICULATIONS.find(item => item.id === value)?.id;
    if (!id || disabled) return;
    const edited = notes.filter(note => (note.articulation ?? 'normal') !== id)
      .map(note => ({ ...note, articulation: id === 'normal' ? undefined : id }));
    if (edited.length) onNoteProperties(edited);
  }

  function assignString(value: string) {
    if (!single || disabled) return;
    const string = value === '' ? undefined : Number(value);
    if (string === single.fingering?.string) return;
    onNoteProperties([{ ...single, fingering: string === undefined ? undefined : { string } }]);
  }
</script>

{#if !track.instrument.isDrum}
  <label class="note-technique">
    Articulation
    <select aria-label="Selected notes articulation" value={technique} disabled={disabled || !notes.length}
      title={!notes.length ? 'Select notes to assign a playing technique' : track.articulation?.enabled === false
        ? 'Simulation is off. Enable it in Soundboard → Articulation.' : 'Apply a playing technique to the selected notes'}
      onchange={event => assign(event.currentTarget.value)}>
      {#if technique === ''}<option value="" disabled>Mixed</option>{/if}
      {#each ARTICULATIONS as item}
        <option value={item.id}>{item.label}</option>
      {/each}
    </select>
  </label>
  {#if single && (single.fingering || (technique !== 'normal' && strings.length))}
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
