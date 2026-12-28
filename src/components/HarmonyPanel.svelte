<script lang="ts">
  import { formatNumber, readInteger } from '../ui/numbers';
  import { onMount, untrack } from 'svelte';
  import { instrumentFamily, noteName, tuning } from '../core/instruments';
  import { PPQ, measureAt, type Project, type Patch, type Track } from '../core/project';
  import {
    CHORD_QUALITIES, PITCH_CLASSES, PROGRESSIONS, chordName, generateBeat,
    generateHarmonyParts, harmonyOctave, harmonyStyles, progression,
    type Chord, type ChordQuality, type HarmonyPart, type HarmonyStyle, type HarmonyTarget
  } from '../core/harmony';

  let { instrument, tracks, selectedId, meter, project, marker, maxTicks, onInsert, onClose }: {
    instrument: Patch;
    tracks: Track[];
    selectedId: string;
    meter: [number, number];
    project?: Project;
    marker: number;
    maxTicks: number;
    onInsert: (parts: HarmonyPart[]) => boolean;
    onClose: () => void;
  } = $props();

  const STYLE_LABELS: Record<HarmonyStyle, string> = {
    block: 'Together (chords)',
    arpeggio: 'Arpeggio',
    'root-fifth': 'Root and fifth',
    root: 'Root notes'
  };
  const QUALITY_LABELS: Record<ChordQuality, string> = {
    major: 'Major', minor: 'Minor', diminished: 'Diminished',
    augmented: 'Augmented', sus2: 'Suspended 2', sus4: 'Suspended 4',
    dominant7: 'Dominant seventh', major7: 'Major seventh', minor7: 'Minor seventh',
    halfDiminished7: 'Half-diminished seventh', diminished7: 'Diminished seventh'
  };
  const qualities = Object.keys(CHORD_QUALITIES) as ChordQuality[];

  let dialog: HTMLDialogElement;
  let root = $state(0);
  let quality = $state<ChordQuality>('major');
  let keyRoot = $state(0);
  let presetIndex = $state(0);
  let chords = $state.raw<Chord[]>([{ root: 0, quality: 'major' }]);
  interface TargetOptions {
    enabled: boolean;
    style: HarmonyStyle;
    octave: number;
    halfTime: boolean;
  }

  let targetOptions = $state<Record<string, TargetOptions>>(untrack(() => Object.fromEntries(tracks.map(track => [track.id, {
    enabled: track.id === selectedId,
    style: harmonyStyles(track.instrument)[0] ?? 'arpeggio',
    octave: harmonyOctave(track.instrument),
    halfTime: false
  } satisfies TargetOptions]))));
  let eligibleTracks = $derived(tracks.filter(track => !track.instrument.isDrum || !track.instrument.bankId));
  let targets = $derived(eligibleTracks.filter(track => targetOptions[track.id]?.enabled).map(track => ({
    track, ...targetOptions[track.id]
  } satisfies HarmonyTarget)));
  let layout = $derived(instrumentFamily(instrument));
  let measureTicks = $derived(PPQ * 4 * meter[0] / meter[1]);
  let insertionMeasure = $derived(project ? measureAt(project, marker) : { bar: Math.floor(marker / measureTicks), start: Math.floor(marker / measureTicks) * measureTicks });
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
      const parts = instrument.isDrum
        ? [{ trackId: selectedId, notes: generateBeat(instrument, beatBars, meter, halfTime) }]
        : generateHarmonyParts(targets, { chords, ticksPerChord, step, velocity }, meter);

      if (marker + duration > maxTicks)
        throw Error('This sequence exceeds the project length limit.');

      return { parts, error: '' };
    } catch (cause) {
      return { parts: [] as HarmonyPart[], error: cause instanceof Error ? cause.message : String(cause) };
    }
  });

  let noteCount = $derived(preview.parts.reduce((sum, part) => sum + part.notes.length, 0));
  let firstNotes = $derived((preview.parts.find(part => part.trackId === selectedId)?.notes ?? [])
    .filter(note => note.start < (instrument.isDrum ? measureTicks : ticksPerChord)));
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

    if (!noteCount || preview.error)
      return;

    if (onInsert(preview.parts))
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
          <input type="number" min="1" max="32" bind:value={beatBars}
            onchange={event => beatBars = readInteger(event.currentTarget, 1)} />
        </label>
      </div>
    {/if}
  {:else}
    <p>Choose a progression or add your own chords. Apply it to one or more instruments at the marker; each uses its own tuning and playing style.</p>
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
      <label>Length per chord
        <select bind:value={length}>
          <option value="bar">1 bar</option>
          <option value={String(PPQ * 4)}>Whole note</option>
          <option value={String(PPQ * 2)}>Half note</option>
          <option value={String(PPQ)}>Quarter note</option>
        </select>
      </label>
      {#if targets.some(target => !target.track.instrument.isDrum && (target.style === 'arpeggio' || target.style === 'root-fifth'))}
        <label>Note spacing
          <select bind:value={step}>
            <option value={PPQ}>1/4</option>
            <option value={PPQ / 2}>1/8</option>
            <option value={PPQ / 4}>1/16</option>
          </select>
        </label>
      {/if}
      <label>Velocity
        <input type="number" min="1" max="127" bind:value={velocity}
          onchange={event => velocity = readInteger(event.currentTarget, 100)} />
      </label>
    </div>
    <fieldset class="harmony-targets">
      <legend>Apply to instruments</legend>
      {#each eligibleTracks as track (track.id)}
        <div class="harmony-target">
          <label class="target-name">
            <input type="checkbox" bind:checked={targetOptions[track.id].enabled} />
            <span>{track.name}</span>
          </label>
          {#if track.instrument.isDrum}
            <select aria-label={`Rhythm for ${track.name}`} disabled={!targetOptions[track.id].enabled}
              bind:value={targetOptions[track.id].halfTime}>
              <option value={false}>Straight beat</option><option value={true}>Half-time beat</option>
            </select>
          {:else}
            <select aria-label={`Playing style for ${track.name}`} disabled={!targetOptions[track.id].enabled}
              bind:value={targetOptions[track.id].style}>
              {#each harmonyStyles(track.instrument) as option}
                <option value={option}>{STYLE_LABELS[option]}</option>
              {/each}
            </select>
            <label class="target-octave">Octave
              <input aria-label={`Octave for ${track.name}`} type="number" min="0" max="8"
                disabled={!targetOptions[track.id].enabled} bind:value={targetOptions[track.id].octave}
                onchange={event => targetOptions[track.id].octave = readInteger(event.currentTarget, harmonyOctave(track.instrument))} />
            </label>
          {/if}
        </div>
      {/each}
      {#if eligibleTracks.length < tracks.length}
        <small>Custom percussion banks are excluded because their drum mappings can differ.</small>
      {/if}
      <small>Chords use simultaneous pitches, arpeggios use sequential pitches, and bass roles use roots or roots and fifths. Fretted voicings are adapted to the tuning.</small>
    </fieldset>
  {/if}

  {#if preview.error}
    <p class="harmony-error" role="status">{preview.error}</p>
  {:else}
    <div class="harmony-preview" aria-live="polite">
      <strong>{noteCount} notes · {preview.parts.length} {preview.parts.length === 1 ? 'instrument' : 'instruments'} · {formatNumber(duration / PPQ)} quarter-note beats</strong>
      {#if !instrument.isDrum && firstNotes.length}
        <small>First chord: {firstPitches.join(' · ')}</small>
        {#if firstFingerings.length}
          <small>{firstFingerings.join(' / ')}</small>
        {/if}
      {/if}
      <small>Insert at bar {insertionMeasure.bar + 1}, beat {formatNumber((marker - insertionMeasure.start) / (PPQ * 4 / meter[1]) + 1)}. Existing notes take priority.
        {#if project?.meterChanges?.length} Generated lengths use the meter at the marker ({meter.join('/')}).{/if}</small>
    </div>
  {/if}

  {#if insertError}<p class="harmony-error" role="alert">{insertError}</p>{/if}

  <div class="harmony-actions">
    <button onclick={() => dialog.close()}>Cancel</button>
    <button class="primary" disabled={Boolean(preview.error) || !noteCount} onclick={insert}>Insert {instrument.isDrum ? 'rhythm' : 'notes'}</button>
  </div>
</dialog>

<style>
  .harmony-dialog {
    width: min(740px, calc(100vw - 24px));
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

  .harmony-targets { border: 1px solid var(--line); margin: 12px 0; padding: 8px; min-width: 0; }
  .harmony-targets legend { padding: 0 6px; }
  .harmony-target { display: grid; grid-template-columns: minmax(0, 1fr) minmax(120px, 1fr) auto; align-items: center; gap: 8px; padding: 5px 0; }
  .target-name { display: flex; align-items: center; gap: 6px; min-width: 0; overflow-wrap: anywhere; }
  .target-octave { display: flex; align-items: center; gap: 4px; }
  .target-octave input { width: 52px; }
  .harmony-targets small { display: block; margin-top: 6px; }
  @media (max-width: 520px) {
    .harmony-target { grid-template-columns: minmax(0, 1fr) auto; }
    .target-name { grid-column: 1 / -1; }
    .harmony-target select { width: 100%; }
  }

  .harmony-actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 16px;
  }
</style>
