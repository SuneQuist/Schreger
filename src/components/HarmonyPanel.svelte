<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { instrumentFamily, noteName, tuning } from '../core/instruments';
  import { PPQ, type Patch } from '../core/project';
  import {
    CHORD_QUALITIES, PITCH_CLASSES, PROGRESSIONS, chordName, generateBeat,
    generateHarmony, harmonyOctave, harmonyStyles, progression,
    type Chord, type ChordQuality, type GeneratedNote, type HarmonyStyle
  } from '../core/harmony';

  let { instrument, meter, marker, maxTicks, onInsert, onClose }: {
    instrument: Patch;
    meter: [number, number];
    marker: number;
    maxTicks: number;
    onInsert: (notes: GeneratedNote[]) => boolean;
    onClose: () => void;
  } = $props();

  const STYLE_LABELS: Record<HarmonyStyle, string> = {
    block: 'Together (chords)',
    arpeggio: 'Arpeggio',
    'root-fifth': 'Root and fifth'
  };
  const QUALITY_LABELS: Record<ChordQuality, string> = {
    major: 'Major', minor: 'Minor', diminished: 'Diminished',
    augmented: 'Augmented', sus2: 'Suspended 2', sus4: 'Suspended 4',
    dominant7: 'Dominant seventh', major7: 'Major seventh', minor7: 'Minor seventh'
  };
  const qualities = Object.keys(CHORD_QUALITIES) as ChordQuality[];

  let dialog: HTMLDialogElement;
  let root = $state(0);
  let quality = $state<ChordQuality>('major');
  let keyRoot = $state(0);
  let presetIndex = $state(0);
  let chords = $state.raw<Chord[]>([{ root: 0, quality: 'major' }]);
  let octave = $state(untrack(() => harmonyOctave(instrument)));
  let style = $state<HarmonyStyle>(untrack(() => harmonyStyles(instrument)[0] ?? 'arpeggio'));
  let styles = $derived(harmonyStyles(instrument));
  let layout = $derived(instrumentFamily(instrument));
  let measureTicks = $derived(PPQ * 4 * meter[0] / meter[1]);
  let length = $state('bar');
  let step = $state(PPQ / 2);
  let velocity = $state(100);
  let beatBars = $state(1);
  let halfTime = $state(false);
  let insertError = $state('');

  let ticksPerChord = $derived(length === 'bar' ? measureTicks : Number(length));
  let duration = $derived(instrument.isDrum ? beatBars * measureTicks : chords.length * ticksPerChord);
  let preview = $derived.by(() => {
    try {
      const notes = instrument.isDrum
        ? generateBeat(instrument, beatBars, meter, halfTime)
        : generateHarmony(instrument, { chords, octave, style, ticksPerChord, step, velocity });

      if (marker + duration > maxTicks)
        throw Error('This sequence exceeds the project length limit.');

      return { notes, error: '' };
    } catch (cause) {
      return { notes: [] as GeneratedNote[], error: cause instanceof Error ? cause.message : String(cause) };
    }
  });

  let firstNotes = $derived(preview.notes.filter(note => note.start < (instrument.isDrum ? measureTicks : ticksPerChord)));
  let firstPitches = $derived([...new Set(firstNotes.map(note => note.key))].map(noteName));
  let firstFingerings = $derived.by(() => {
    if (layout !== 'strings' && layout !== 'tablature')
      return [];

    const openStrings = tuning(instrument);
    const labels = firstNotes.flatMap(note => {
      if (!note.fingering)
        return [];

      const string = note.fingering.string;
      const offset = note.key - openStrings[string];
      const position = layout === 'tablature' ? `fret ${offset}` : `+${offset} semitones`;

      return [`${noteName(note.key)} · string ${string + 1}, ${position}`];
    });

    return [...new Set(labels)];
  });

  function addChord() {
    if (chords.length < 32)
      chords = [...chords, { root, quality }];
  }

  function useProgression() {
    chords = progression(keyRoot, PROGRESSIONS[presetIndex]);
  }

  function insert() {
    insertError = '';

    if (!preview.notes.length || preview.error)
      return;

    if (onInsert(preview.notes))
      dialog.close();
    else
      insertError = 'Could not insert these notes. Check the project limits and playback status.';
  }

  onMount(() => dialog.showModal());
</script>

<dialog class="harmony-dialog" bind:this={dialog} onclose={onClose} aria-labelledby="harmony-title">
  <div class="panel-heading">
    <h2 id="harmony-title">{instrument.isDrum ? 'Rhythm' : 'Chords and progressions'} · {instrument.name}</h2>
    <button onclick={() => dialog.close()}>Close</button>
  </div>

  {#if instrument.isDrum}
    <p>Unpitched drums do not play chords. Create a simple rhythm instead, using General MIDI kick, snare and hi-hat keys.</p>
    {#if !instrument.bankId}
      <div class="harmony-fields">
        <label>Pattern
          <select bind:value={halfTime}>
            <option value={false}>Straight beat</option>
            <option value={true}>Half-time beat</option>
          </select>
        </label>
        <label>Bars
          <input type="number" min="1" max="32" bind:value={beatBars} />
        </label>
      </div>
    {/if}
  {:else}
    <p>Choose a progression or add your own chords. The notes will be adapted to this instrument's layout and tuning.</p>
    <div class="harmony-fields">
      <label>Key
        <select bind:value={keyRoot}>
          {#each PITCH_CLASSES as pitch, index}
            <option value={index}>{pitch}</option>
          {/each}
        </select>
      </label>
      <label>Progression
        <select bind:value={presetIndex}>
          {#each PROGRESSIONS as preset, index}
            <option value={index}>{preset.name} · {preset.mode}</option>
          {/each}
        </select>
      </label>
      <button onclick={useProgression}>Use progression</button>
    </div>

    <div class="harmony-fields">
      <label>Root
        <select bind:value={root}>
          {#each PITCH_CLASSES as pitch, index}
            <option value={index}>{pitch}</option>
          {/each}
        </select>
      </label>
      <label>Chord
        <select bind:value={quality}>
          {#each qualities as item}
            <option value={item}>{QUALITY_LABELS[item]}</option>
          {/each}
        </select>
      </label>
      <button onclick={() => chords = [{ root, quality }]}>Use chord</button>
      <button onclick={addChord} disabled={chords.length >= 32}>+ Chord</button>
    </div>

    <div class="harmony-sequence" aria-label="Chord sequence">
      {#each chords as chord, index}
        <span class="harmony-chip">
          {chordName(chord)}
          <button aria-label={`Remove chord ${index + 1}`} onclick={() => chords = chords.filter((_, position) => position !== index)}>×</button>
        </span>
      {:else}
        <small>Add a chord or select a progression.</small>
      {/each}
    </div>

    <div class="harmony-fields">
      <label>Play as
        <select bind:value={style}>
          {#each styles as option}
            <option value={option}>{STYLE_LABELS[option]}</option>
          {/each}
        </select>
      </label>
      <label>Octave
        <input type="number" min="0" max="8" bind:value={octave} />
      </label>
      <label>Length per chord
        <select bind:value={length}>
          <option value="bar">1 bar</option>
          <option value={String(PPQ * 4)}>Whole note</option>
          <option value={String(PPQ * 2)}>Half note</option>
          <option value={String(PPQ)}>Quarter note</option>
        </select>
      </label>
      {#if style !== 'block'}
        <label>Note spacing
          <select bind:value={step}>
            <option value={PPQ}>1/4</option>
            <option value={PPQ / 2}>1/8</option>
            <option value={PPQ / 4}>1/16</option>
          </select>
        </label>
      {/if}
      <label>Velocity
        <input type="number" min="1" max="127" bind:value={velocity} />
      </label>
    </div>
    {#if style === 'root-fifth'}
      <small>Alternate between the root and fifth of each chord for a simple accompaniment or bass line.</small>
    {:else if !styles.includes('block')}
      <small>This layout uses one note at a time by default. Arpeggios play chord tones in sequence.</small>
    {:else if style === 'block' && layout === 'tablature'}
      <small>Fretted chord shapes use distinct strings and a limited fret span; these are suggested voicings, not a guarantee of playability.</small>
    {:else if style === 'block'}
      <small>All chord tones begin together. Change to arpeggio to play those notes one at a time.</small>
    {/if}
  {/if}

  {#if preview.error}
    <p class="harmony-error" role="status">{preview.error}</p>
  {:else}
    <div class="harmony-preview" aria-live="polite">
      <strong>{preview.notes.length} notes · {(duration / PPQ).toFixed(2).replace(/\.?0+$/, '')} quarter-note beats</strong>
      {#if !instrument.isDrum}
        <small>First chord: {firstPitches.join(' · ')}</small>
        {#if firstFingerings.length}
          <small>{firstFingerings.join(' / ')}</small>
        {/if}
      {/if}
      <small>Insert at bar {Math.floor(marker / measureTicks) + 1}, beat {((marker % measureTicks) / (PPQ * 4 / meter[1]) + 1).toFixed(2).replace(/\.?0+$/, '')}. Existing notes take priority.</small>
    </div>
  {/if}

  {#if insertError}<p class="harmony-error" role="alert">{insertError}</p>{/if}

  <div class="harmony-actions">
    <button onclick={() => dialog.close()}>Cancel</button>
    <button class="primary" disabled={Boolean(preview.error) || !preview.notes.length} onclick={insert}>Insert {instrument.isDrum ? 'rhythm' : 'notes'}</button>
  </div>
</dialog>

<style>
  .harmony-dialog {
    width: min(660px, calc(100vw - 24px));
    max-height: calc(100dvh - 24px);
    overflow: auto;
    background: var(--panel);
    color: var(--text);
    border: 1px solid var(--control-line);
    border-radius: 3px;
    padding: 16px;
  }

  .harmony-dialog::backdrop {
    background: #0008;
  }

  .harmony-dialog p {
    line-height: 1.5;
    margin: 8px 0 14px;
  }

  .harmony-fields {
    display: flex;
    align-items: flex-end;
    flex-wrap: wrap;
    gap: 8px;
    margin: 12px 0;
  }

  .harmony-fields label {
    display: flex;
    flex-direction: column;
    gap: 5px;
    color: var(--secondary-text);
  }

  .harmony-sequence {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    padding: 10px 0;
  }

  .harmony-chip {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding-left: 9px;
    background: var(--active-bg);
    border: 1px solid var(--active-line);
    border-radius: 3px;
  }

  .harmony-chip button {
    border: 0;
    background: transparent;
  }

  .harmony-preview {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin: 12px 0;
    padding: 10px;
    border: 1px solid var(--line);
  }

  .harmony-error {
    color: var(--error);
  }

  .harmony-actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 16px;
  }
</style>
