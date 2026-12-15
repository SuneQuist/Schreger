<script lang="ts">
  import { untrack } from 'svelte';
  import { PPQ, clamp, makeNote, boundaryIndex, meterForBar, type MeterChange, type Note, type Track } from '../../core/project';
  import { noteName, rowsFor } from '../../core/instruments';
  import { buildScore, DURATIONS } from '../../core/notation/measure';
  import {
    clefFor, KEY_SIGNATURES, pitchFromSpelling, spellPitch, spellingAtStep,
    staffStep, type Accidental, type Clef
  } from '../../core/notation/pitch';
  import ScoreMeasure from './ScoreMeasure.svelte';
  import { toggleNote } from '../../core/composition';
  import { enteredVelocity, selectionVelocity } from '../../ui/note-gesture';
  import { MIN_SCORE_ZOOM, type EditorTool } from '../../core/timeline';
  import {
    fitPaperScale, paginateScore, pageForMeasure, PAPER_WIDTH, PAPER_HEIGHT,
    PAPER_VIEW_PADDING, PAPER_MARGIN, PAPER_HEADER, PAPER_FOOTER, SYSTEM_GAP, MEASURE_GAP
  } from '../../core/notation/page';
  import type { WorkspaceView } from '../../ui/workspace-views';
  import { timelineViewport } from '../../ui/timeline-viewport';
  import type { TimelineContext } from '../../ui/context-menu';

  let { compact = false, length = $bindable(PPQ), velocity = $bindable(100),
    accidental = $bindable<Accidental>(''), drumKey = $bindable(36), manualClef = $bindable<Clef | 'auto'>('auto'),
    zoom = 100, tool = 'edit', onZoom, resetVersion, memory, track, projectName, totalTicks, measureTicks, boundaries, meter, meterChanges = [], signature, playhead, disabled, seekDisabled,
    selection, onSeek, onSelection, onSignature, onChange, onEditSelection, onPreview, onContext }: {
    compact?: boolean;
    length?: number;
    velocity?: number;
    accidental?: Accidental;
    drumKey?: number;
    manualClef?: Clef | 'auto';
    zoom?: number;
    tool?: EditorTool;
    onZoom: (zoom: number) => void;
    resetVersion: number;
    memory?: WorkspaceView;
    track: Track;
    projectName: string;
    totalTicks: number;
    measureTicks: number;
    boundaries?: readonly number[];
    meterChanges?: readonly MeterChange[];
    meter: [number, number];
    signature: string;
    playhead: number | null;
    disabled: boolean;
    seekDisabled: boolean;
    selection: string[];
    onSeek: (tick: number) => void;
    onSelection: (ids: string[]) => void;
    onSignature: (signature: string) => void;
    onChange: (notes: Note[]) => void;
    onEditSelection: (notes: Note[]) => void;
    onPreview: (key: number, velocity: number) => void;
    onContext: (context?: TimelineContext) => void;
  } = $props();

  let page = $state(untrack(() => memory?.page ?? 0));
  let lastAddedNoteId = $state<string | null>(null);

  let clef = $derived(track.instrument.isDrum ? 'percussion' :
    manualClef === 'auto' ? clefFor(track.instrument) : manualClef);
  let bars = $derived(boundaries ? boundaries.length - 1 : Math.round(totalTicks / measureTicks));
  let score = $derived(buildScore(track.notes, measureTicks, bars, boundaries));
  let pages = $derived(paginateScore(score.measures, clef, signature));
  let pageCount = $derived(pages.length);
  let selectedVelocity = $derived(selectionVelocity(track.notes, selection));
  let picked = $derived(selection.length === 1
    ? track.notes.find(note => note.id === selection[0])
    : undefined);
  let drums = $derived(track.instrument.isDrum ? rowsFor(track.instrument, track.notes) : []);
  let currentPage = $derived(pages[page]);
  let scroll!: HTMLDivElement;
  let viewportWidth = $state(0);
  let viewportHeight = $state(0);

  let paperScale = $derived(fitPaperScale(viewportWidth, viewportHeight) * zoom / 100);

  $effect(() => {
    if (page >= pageCount)
      page = Math.max(0, pageCount - 1);
  });

  let markerMeasure = $derived(playhead === null ? null :
    clamp((boundaries ? boundaryIndex(boundaries, playhead) : Math.floor(playhead / measureTicks)), 0, bars - 1));

  let observedResetVersion: number | undefined;

  $effect(() => {
    const position = playhead;
    const markerPage = position === null ? 0 :
      untrack(() => pageForMeasure(pages, clamp((boundaries ? boundaryIndex(boundaries, position) : Math.floor(position / measureTicks)), 0, bars - 1)));

    const rewound = observedResetVersion !== undefined && resetVersion !== observedResetVersion;

    const first = observedResetVersion === undefined;
    observedResetVersion = resetVersion;

    if (first && untrack(() => memory?.page !== undefined))
      return;

    // Depend on the exact position, not just the measure, so a seek within
    // the same bar also returns from a manually browsed score page.
    if (rewound || !untrack(() => tool === 'pan'))
      page = rewound ? 0 : markerPage;
  });

  $effect(() => {
    if (memory)
      memory.page = page;
  });

  function goToPage(index: number) {
    page = clamp(index, 0, Math.max(0, pageCount - 1));

    if (scroll) {
      scroll.scrollTop = 0;
      scroll.scrollLeft = 0;
    }
  }

  function changeSelectedVelocity(raw: string) {
    const next = enteredVelocity(raw);
    if (disabled || next === null || !selection.length) return;
    const ids = new Set(selection);
    const changes = track.notes.filter(note => ids.has(note.id) && note.velocity !== next)
      .map(note => ({ ...note, velocity: next }));
    if (changes.length) onEditSelection(changes);
  }

  function updateNote(note: Note) {
    if (disabled)
      return;

    onEditSelection([note]);
  }

  function selectNote(id: string, additive: boolean) {
    lastAddedNoteId = null;
    onSelection(additive ? toggleNote(selection, id) : [id]);

    const note = track.notes.find(existing => existing.id === id);

    if (note)
      onPreview(note.key, note.velocity);
  }

  function noteContext(id?: string, tick?: number, context?: TimelineContext) {
    if (id) {
      if (!selection.includes(id))
        onSelection([id]);
    } else if (!context) {
      onSelection([]);
      if (!seekDisabled && tick !== undefined)
        onSeek(tick);
    }

    onContext(context);
  }

  function addNote(start: number, step: number) {
    if (disabled)
      return;

    const spelling = spellingAtStep(step, accidental, signature);
    const key = track.instrument.isDrum ? drumKey : pitchFromSpelling(spelling);

    if (key === null || key < 0 || key > 127)
      return;

    const duration = Math.min(length, totalTicks - start);
    const note = makeNote(key, start, duration, velocity);

    if (!track.instrument.isDrum)
      note.notation = { spelling };

    lastAddedNoteId = note.id;
    onSelection([note.id]);

    onChange([...track.notes, note]);
    onPreview(note.key, note.velocity);
  }

  function changePitch(note: Note, spelling: string) {
    const key = pitchFromSpelling(spelling);

    if (key === null || key < 0 || key > 127 || disabled)
      return;

    updateNote({
      ...note,
      key,
      fingering: key === note.key ? note.fingering : undefined,
      notation: { ...note.notation, spelling }
    });

    onPreview(key, note.velocity);
  }

  function moveNote(id: string, steps: number) {
    const note = track.notes.find(existing => existing.id === id);

    if (!note || track.instrument.isDrum)
      return;

    const step = staffStep(spellPitch(note, signature)) + steps;

    changePitch(note, spellingAtStep(step, accidental, signature));
  }

  function deleteNote(id: string) {
    if (disabled)
      return;

    onChange(track.notes.filter(note => note.id !== id));

    onSelection(selection.filter(selectedId => selectedId !== id));
  }

  function keydown(event: KeyboardEvent) {
    if (disabled)
      return;

    if ((event.key === 'Delete' || event.key === 'Backspace') && selection.length) {
      event.preventDefault();

      const ids = new Set(selection);

      onChange(track.notes.filter(note => !ids.has(note.id)));
      onSelection([]);
    }

    if (event.key === 'Escape')
      onSelection([]);
  }
</script>

<div class="editor-tools score-tools">
  {#if !compact}
  <span class="layout-name">Score</span>

  <label class="score-option">
    Length
    <select bind:value={length} disabled={disabled}>
      {#each DURATIONS as duration}
        <option value={duration.ticks}>{duration.label}</option>
      {/each}
    </select>
  </label>

  <label class="score-option">
    New note velocity
    <input type="number" min="0" max="127" value={velocity} disabled={disabled}
      onchange={(event) => { const next = enteredVelocity(event.currentTarget.value); if (next !== null) velocity = next; }} />
  </label>

  {#if track.instrument.isDrum}
    <label class="score-option">
      Drum
      <select bind:value={drumKey} disabled={disabled}>
        {#each drums as drum}
          <option value={drum.key}>{drum.label}</option>
        {/each}
      </select>
    </label>
  {:else}
    <label class="score-option">
      Clef
      <select bind:value={manualClef}>
        <option value="auto">Auto</option>
        <option value="treble">Treble</option>
        <option value="bass">Bass</option>
        <option value="alto">Alto</option>
      </select>
    </label>

    <label class="score-option">
      Key
      <select value={signature} disabled={disabled}
        onchange={(event) => onSignature(event.currentTarget.value)}>
        {#each KEY_SIGNATURES as key}
          <option value={key}>{key}</option>
        {/each}
      </select>
    </label>

    <label class="score-option">
      Accidental
      <select bind:value={accidental} disabled={disabled}>
        <option value="">Key signature</option>
        <option value="#">Sharp ♯</option>
        <option value="b">Flat ♭</option>
        <option value="n">Natural ♮</option>
      </select>
    </label>
  {/if}

  {/if}
  <button aria-label="Previous score page" onclick={() => goToPage(page - 1)} disabled={page === 0}>‹</button>
  <label class="page-control">Page <input type="number" min="1" max={pageCount} value={page + 1}
    onchange={(event) => goToPage(Math.round(Number(event.currentTarget.value) || 1) - 1)} /> / {pageCount}</label>
  <button aria-label="Next score page" onclick={() => goToPage(page + 1)} disabled={page + 1 >= pageCount}>›</button>
</div>

{#if selection.length && !compact}
  <div class="editor-tools score-selection">
    <span>{picked ? `${track.instrument.isDrum ? drums.find(drum => drum.key === picked.key)?.label : noteName(picked.key)} selected` : `${selection.length} notes selected`}</span>
    <label>Selected velocity
      <input type="number" min="0" max="127" disabled={disabled}
        placeholder={selectedVelocity === null ? 'Mixed' : ''}
        aria-label="Selected notes velocity" title="Edit only selected notes; 0 makes them silent"
        value={selectedVelocity ?? ''} onchange={(event) => changeSelectedVelocity(event.currentTarget.value)} />
    </label>
    {#if picked}
      <button disabled={disabled} onclick={() => picked && updateNote({
        ...picked, duration: Math.min(length, totalTicks - picked.start)
      })}>Apply length</button>
      {#if !track.instrument.isDrum}
        <button disabled={disabled} onclick={() => picked && changePitch(picked,
          spellingAtStep(staffStep(spellPitch(picked, signature)), accidental, signature))}>
          Apply accidental
        </button>
      {/if}
      <button disabled={disabled} onclick={() => picked && deleteNote(picked.id)}>Delete note</button>
    {/if}
  </div>
{/if}

<!-- Keyboard deletion is scoped to the score, not the rest of the app. -->
<div
  class="score-scroll paper-scroll"
  class:tool-pan={tool === 'pan'}
  bind:this={scroll}
  bind:offsetWidth={viewportWidth}
  bind:offsetHeight={viewportHeight}
  style:padding={`${PAPER_VIEW_PADDING}px`}
  role="group"
  aria-label="Score measures"
  use:timelineViewport={{
    zoom,
    minimum: MIN_SCORE_ZOOM,
    onZoom,
    panEnabled: tool === 'pan',
    scale: paperScale,
    markerTick: playhead,
    markerSelector: '.score-playhead',
    fallbackSelector: markerMeasure === null ? undefined : `[data-measure-index="${markerMeasure}"]`,
    resetVersion, vertical: true, memory
  }}
>
  {#if currentPage}
    <article class="score-paper" style:width={`${PAPER_WIDTH}px`} style:height={`${PAPER_HEIGHT}px`}
      style:padding={`${PAPER_MARGIN}px`}
      style:zoom={`${paperScale * 100}%`} aria-label={`A4 score page ${page + 1}`}>
      <header class="paper-heading" style:flex-basis={`${PAPER_HEADER}px`}>
        <h2>{projectName}</h2>
        <p>{track.name} · {track.instrument.name} · {meter.join('/')}</p>
      </header>
      <div class="paper-systems" style:gap={`${SYSTEM_GAP}px`}>
        {#each currentPage.systems as system (system.measures[0].measure.index)}
          <div class="paper-system" style:height={`${system.height}px`} style:gap={`${MEASURE_GAP}px`}>
            {#each system.measures as entry (entry.measure.index)}
              <div class="paper-measure" style:width={`${entry.width}px`}>
                <ScoreMeasure zoom={entry.scale * 100} engraving={entry.engraving} measure={entry.measure} lastMeasure={entry.measure.index === bars - 1}
                  {clef} {signature} meter={meterForBar({ timeSignature: meter, meterChanges }, entry.measure.index)} showMeter={meterChanges.some(change => change.bar === entry.measure.index)} {selection} {playhead} {disabled} {seekDisabled} {tool}
                  {onSeek} onSelect={selectNote} onClearSelection={() => onSelection([])} allowBlankAdd={selection.length === 1 && selection[0] === lastAddedNoteId} onAdd={addNote} onMove={moveNote} onDelete={deleteNote} onKeydown={keydown} onContext={noteContext} />
              </div>
            {/each}
          </div>
        {/each}
      </div>
      <footer class="paper-footer" style:flex-basis={`${PAPER_FOOTER}px`}>{page + 1} / {pageCount}</footer>
    </article>
  {/if}
</div>

{#if score.roundedCount}
  <div class="editor-help" role="status">{score.roundedCount} notes rounded for display only (1/32 grid). Playback is unchanged.</div>
{/if}
