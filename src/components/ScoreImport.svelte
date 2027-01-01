<script lang="ts">
  import { formatNumber } from '../ui/numbers';
  import { onMount, onDestroy, untrack } from 'svelte';
  import {
    measureAt, copyPatch, MAX_PROJECT_BARS, MAX_PROJECT_TICKS, PPQ,
    type Note, type Patch, type Project, type Track
  } from '../core/project';
  import { initialImportChoices, type ImportChoice, type InstrumentOption } from '../core/catalog';
  import InstrumentPicker from './InstrumentPicker.svelte';
  import { noteName } from '../core/instruments';
  import { type ImportedScore } from '../core/import/types';
  import { importParts, openImportedScore, requiredImportBars, requiredOpenBars, type ImportAssignment, type ScorePlacement } from '../core/import/placement';
  import { readScore } from '../import/read-score';
  import { SCORE_FILE_ACCEPT, selectScoreFile } from '../import/score-file';

  let { project, selected, presets, options, marker, droppedScore = null, draggingFile = false, onClose, onRestore, onImport }: {
    project: Project;
    selected: Track;
    presets: Patch[];
    options: InstrumentOption[];
    marker: number;
    droppedScore?: File[] | null;
    draggingFile?: boolean;
    onClose: () => void;
    onRestore: (copy: Project) => Promise<boolean>;
    onImport: (placement: ScorePlacement, replaceProject: boolean, review:boolean) => Promise<boolean>;
  } = $props();

  const recognitionAllowed = import.meta.env.VITE_PUBLIC_RELEASE !== '1';

  let dialog!: HTMLDialogElement;
  let input: HTMLInputElement;
  let score = $state.raw<ImportedScore | null>(null);
  let review=$state(false);
  const reviewHint=$derived.by(()=>{
    if(!score)return '';
    for(const part of score.parts){
      if(part.percussion||part.notes.length<5)continue;
      const v=part.notes[0].velocity;
      if(v&&part.notes.every(n=>n.velocity===v&&!n.writtenDynamic))
        return part.name+' uses velocity '+v+' throughout. '+(part.notes.some(n=>n.writtenControl)?
          'Review the attacks while keeping controller data.':'You can compare a more varied performance.');
    }
    return 'Review a proposal after import. Your notes stay as written until you apply a recommendation.';
  });
  let assignments = $state.raw<ImportChoice[]>([]);
  let filename = $state('');
  let progress = $state('');
  let error = $state('');
  $effect(() => {
    if (!error)
      return;

    const timer = window.setTimeout(() => error = '', 4000);

    return () => window.clearTimeout(timer);
  });

  let reading = $state(false);
  let applying = $state(false);
  let mode = $state<'new' | 'insert' | 'restore'>('new');
  let embedded = $derived(score?.embeddedProject);
  let missingBanks = $derived(embedded?.tracks.filter(track => track.instrument.bankId &&
    !presets.some(preset => preset.bankId === track.instrument.bankId)).map(track => track.name) ?? []);
  let previewPart = $state(0);
  let previewOffset = $state(0);
  let controller: AbortController | undefined;
  let disposed = false;

  let preview = $derived(score?.parts[previewPart]);
  let selectedParts = $derived(score?.parts.filter((part, index) =>
    assignments[index]?.enabled && part.notes.length > 0) ?? []);
  let selectedCount = $derived(selectedParts.length);
  let requiredBars = $derived(mode === 'new' && score
    ? requiredOpenBars(score, selectedParts)
    : requiredImportBars(project, selectedParts, marker));
  let sourceTempo = $derived(score?.tempos.find(change => change.tick === 0)?.bpm ?? 120);
  let sourceMeter = $derived(score?.meter ?? [4, 4]);
  let exceedsLimit = $derived(requiredBars > MAX_PROJECT_BARS);
  let meterMismatch = $derived(Boolean(score?.meter && (score.meter.join('/') !== project.timeSignature.join('/') || score.meterChanges?.length || project.meterChanges?.length)));
  let destinationMeasure = $derived(measureAt(project, marker));
  let markerLabel = $derived(`Bar ${destinationMeasure.bar + 1}, beat ${formatNumber((marker - destinationMeasure.start) / (PPQ * 4 / destinationMeasure.meter[1]) + 1)}`);

  function destinationInstrument(row: ImportChoice): Patch {
    const existing = mode === 'insert' ? project.tracks.find(track => track.id === row.destination) : undefined;

    return existing?.instrument ?? row.instrument;
  }

  function updateAssignment(index: number, patch: Partial<ImportChoice>) {
    assignments = assignments.map((row, rowIndex) => rowIndex === index ? { ...row, ...patch } : row);
  }

  function receiveFiles(files: File[]) {
    if (reading || applying) {
      error = 'Finish or cancel the current scan before importing another file.';
      return;
    }

    try {
      const file = selectScoreFile(files);

      void openFile(file);
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
    }
  }

  $effect(() => {
    const request = droppedScore;

    if (request)
      untrack(() => receiveFiles(request));
  });

  async function openFile(file: File | undefined) {
    if (!file || reading || applying)
      return;

    const operation = new AbortController();

    controller = operation;
    filename = file.name;
    review=false;
    reading = true;
    error = '';
    if (mode === 'restore') mode = 'new';
    score = null;
    assignments = [];
    previewOffset = 0;
    progress = 'Reading score…';

    try {
      const imported = await readScore(file, import.meta.env.BASE_URL, operation.signal, message => {
        if (!disposed)
          progress = message;
      }, recognitionAllowed);

      operation.signal.throwIfAborted();

      if (!disposed) {
        score = imported;
        if (imported.embeddedProject && (mode === 'new' || !imported.parts.length)) mode = 'restore';
        assignments = initialImportChoices(imported.parts, presets, selected.instrument);
        previewPart = assignments.findIndex(row => row.enabled);
      }
    } catch (cause) {
      if (!disposed && !operation.signal.aborted)
        error = cause instanceof Error ? cause.message : String(cause);
    } finally {
      if (!disposed) {
        reading = false;
        progress = '';
      }

      controller = undefined;
    }
  }

  function changePreview(index: number) {
    previewPart = index;
    previewOffset = 0;
  }

  function updateNote(original: Note, field: 'key' | 'start' | 'duration' | 'velocity', fieldInput: HTMLInputElement) {
    const rawValue = fieldInput.valueAsNumber;
    if (applying || !score || !preview || !Number.isInteger(rawValue) || !fieldInput.validity.valid || rawValue === original[field]) {
      fieldInput.value = String(original[field]);
      return;
    }

    const notes = preview.notes.map(note => {
      if (note.id !== original.id)
        return note;

      const changed = { ...note, [field]: rawValue };
      if(field==='velocity')changed.writtenDynamic=true;

      if (field === 'key') {
        changed.notation = undefined;
        changed.fingering = undefined;
      }

      return changed;
    });

    const duration = Math.max(preview.duration, ...notes.map(note => note.start + note.duration));
    const parts = score.parts.map((part, index) => index === previewPart ? { ...part, notes, duration } : part);

    score = { ...score, parts, duration: Math.max(score.duration, ...parts.map(part => part.duration)) };
  }

  function removeNote(noteId: string) {
    if (applying || !score || !preview)
      return;

    const notes = preview.notes.filter(note => note.id !== noteId);
    const parts = score.parts.map((part, index) => index === previewPart ? { ...part, notes } : part);

    score = { ...score, parts };
    previewOffset = Math.min(previewOffset, Math.max(0, Math.floor((notes.length - 1) / 12) * 12));
  }

  async function apply() {
    if (!score || reading || applying || (mode !== 'restore' && exceedsLimit))
      return;

    error = '';
    applying = true;

    try {
      if (mode === 'restore') {
        if (embedded && await onRestore(embedded)) onClose();
        return;
      }
      const requested: ImportAssignment[] = [];

      for (const [index, row] of assignments.entries()) {
        if (!row.enabled)
          continue;

        const part = score.parts[index];
        const existing = mode === 'insert' ? project.tracks.find(track => track.id === row.destination) : undefined;
        const instrument = existing?.instrument ?? row.instrument;

        if (!part.notes.length)
          continue;

        requested.push({
          part,
          instrument,
          trackId: existing?.id,
          reinterpretKeys: part.percussion !== instrument.isDrum
        });
      }

      const replaceProject = mode === 'new';
      const placement = replaceProject
        ? openImportedScore(score, requested)
        : importParts(project, requested, marker);

      if (await onImport(placement, replaceProject, review))
        onClose();
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
    } finally {
      applying = false;
    }
  }

  onMount(() => dialog.showModal());

  onDestroy(() => {
    disposed = true;
    controller?.abort();
  });
</script>

<dialog
  class="score-import-dialog"
  aria-labelledby="score-import-title"
  bind:this={dialog}
  oncancel={(event) => {
    event.preventDefault();
    if (!applying)
      onClose();
  }}
>
  <div class="panel-heading">
    <h2 id="score-import-title">Import score</h2>
    <button disabled={applying} onclick={onClose}>Close</button>
  </div>

  <div class="score-import-body">
    <p>{embedded ? 'This file contains an editable Schreger project and a standard score. Choose which version to use.' : 'Choose a score and assign an instrument to each part.'}</p>

    <div class="score-import-modes" role="group" aria-label="Import mode">
      {#if embedded}
        <label class={mode === 'restore' ? 'engaged' : ''}>
          <input type="radio" name="import-mode" value="restore" bind:group={mode} disabled={reading || applying} />
          <span><strong>Schreger project</strong><small>Restore the saved arrangement, sounds, effects and automation at export time.</small></span>
        </label>
      {/if}
      <label class:engaged={mode === 'new'}>
        <input type="radio" name="import-mode" value="new" bind:group={mode} disabled={reading || applying || score?.parts.length === 0} />
        <span><strong>{embedded ? 'Open standard score' : 'Open as new composition'}</strong><small>Use the score’s tempo, meter and key. Replace the current project with a recovery checkpoint.</small></span>
      </label>
      <label class:engaged={mode === 'insert'}>
        <input type="radio" name="import-mode" value="insert" bind:group={mode} disabled={reading || applying || score?.parts.length === 0} />
        <span><strong>Insert into current composition</strong><small>Insert at {markerLabel}. Keep the current project’s settings and protect existing notes.</small></span>
      </label>
    </div>

    <div class="score-import-file">
      <label class="score-drop-zone" class:drag-target={draggingFile && !reading} class:disabled={reading || applying}>
        <input
          type="file"
          accept={recognitionAllowed ? SCORE_FILE_ACCEPT : '.xml,.musicxml,.mxl,.mid,.midi'}
          aria-label="Choose score file"
          bind:this={input}
          disabled={reading || applying}
          onchange={() => {
            const files = Array.from(input.files ?? []);

            input.value = '';

            if (files.length)
              receiveFiles(files);
          }}
        />
        <strong>{reading ? 'Reading score…' : draggingFile ? 'Drop your score here' : 'Drop a score here or click to browse'}</strong>
        <small>{filename || (recognitionAllowed ? 'MIDI, MusicXML, MXL, PDF or image' : 'MIDI, MusicXML or MXL')}</small>
      </label>
      <small>{recognitionAllowed ? 'MusicXML, MXL, MIDI, PDF and screenshots. PDF/images require the optional local recognition module.' : 'Import MIDI, MusicXML or MXL. PDF/image recognition is available in local development builds with the optional module installed.'}</small>
    </div>

    {#if reading}
      <div role="status" class="score-import-progress">
        <progress></progress>
        <span>{progress}</span>
        <button onclick={() => controller?.abort()}>Cancel scan</button>
      </div>
    {/if}

    {#if error}
      <p role="alert" class="score-import-error">{error}</p>
    {/if}

    {#if score && embedded && mode === 'restore'}
      <div class="score-import-summary">
        <strong>{embedded.name}</strong>
        <small>{embedded.tracks.length} instruments · {embedded.bars} bars · {formatNumber(embedded.bpm)} BPM</small>
        <small>Restoring replaces the current composition. Choose the standard score to use edits made outside Schreger after export.</small>
        {#if missingBanks.length}
          <div class="score-import-warnings">Missing SoundFonts for {missingBanks.join(', ')}. Add the same banks to hear those instruments.</div>
        {/if}
        {#if !score.parts.length}
          <small>{score.warnings.join(' ')}</small>
        {/if}
      </div>
    {:else if score}
      <div class="score-import-summary">
        {#if embedded}<small>Standard score only. The embedded Schreger settings will be ignored.</small>{/if}
        <strong>{score.title}</strong>
        <label class="review-import"><input type="checkbox" bind:checked={review}/> Humanize after import</label>
        <small>{reviewHint}</small>
        <small>{filename} · {score.parts.length} parts · {formatNumber(score.duration / PPQ)} quarter-note beats</small>
        <small>Source: {formatNumber(sourceTempo)} BPM · {sourceMeter.join('/')} · {score.keySignature ?? 'C (default)'} key signature · {score.tempos.filter(change => change.tick > 0).length} later tempo marks · {score.meterChanges?.length ?? 0} meter changes</small>
        {#if selectedCount}
          <small>Arrangement after import: {requiredBars} bars · limit {MAX_PROJECT_BARS.toLocaleString()} bars.</small>
        {/if}
        <small>{mode === 'new' ? 'Source settings and supported tempo changes will be applied; all selected parts create new tracks.' : 'Current project tempo, key and meter remain unchanged. The arrangement grows when needed.'}</small>
      </div>

      {#if exceedsLimit && selectedCount}
        <p role="alert" class="score-import-error">The import requires {requiredBars.toLocaleString()} bars, exceeding the {MAX_PROJECT_BARS.toLocaleString()}-bar limit. {mode === 'new' ? 'Shorten the source timeline before importing.' : 'Choose fewer parts or move the playback marker earlier.'}</p>
      {/if}

      {#if score.warnings.length || mode === 'insert' && (meterMismatch || score.tempos.length || score.parts.some(part => part.automation?.length || Object.keys(part.sound ?? {}).length))}
        <div class="score-import-warnings" role="status">
          {#if mode === 'insert' && meterMismatch}
            <div>Source meter settings differ from the project. Original musical ticks are retained.</div>
          {/if}
          {#if mode === 'insert' && score.tempos.length}
            <div>Source tempo information is not applied. Use the arrangement tempo markers to adjust playback.</div>
          {/if}
          {#if mode === 'insert' && score.parts.some(part => part.automation?.length || Object.keys(part.sound ?? {}).length)}
            <div>New tracks preserve supported sound settings and automation. Existing destination tracks retain their own settings and automation.</div>
          {/if}
          {#each score.warnings as warning}
            <div>{warning}</div>
          {/each}
        </div>
      {/if}

      {#if score.compatibility?.length}
        <details class="import-compatibility">
          <summary>Compatibility details ({score.compatibility.length})</summary>
          <small>These MIDI settings are unsupported or partially interpreted. They can affect the sound even when the notes and timing import correctly.</small>
          <ul>
            {#each score.compatibility as detail}
              <li>{detail}</li>
            {/each}
          </ul>
        </details>
      {/if}

      <div class="score-import-actions">
        <strong>Parts</strong>
        <small>{mode === 'new' ? 'Choose an instrument for each new track.' : 'Choose an instrument to create a new track, or select an existing destination.'}</small>
        <button disabled={applying} onclick={() => assignments = assignments.map(row => ({ ...row, enabled: true }))}>Select all</button>
        <button disabled={applying} onclick={() => assignments = assignments.map(row => ({ ...row, enabled: false }))}>Clear</button>
      </div>

      <div class="score-import-parts" inert={applying}>
        {#each score.parts as part, index}
          {@const row = assignments[index]}
          {#if row}
            <div class="score-import-part">
              <label>
                <input type="checkbox" checked={row.enabled} onchange={(event) => updateAssignment(index, { enabled: event.currentTarget.checked })} />
                <span>{part.name} <small>({part.notes.length} notes · {formatNumber(part.duration / PPQ)} beats)</small></span>
              </label>

              <select
                disabled={mode === 'new' || applying}
                aria-label={`Destination for ${part.name}`}
                value={mode === 'new' ? 'new' : row.destination}
                onchange={(event) => updateAssignment(index, { destination: event.currentTarget.value })}
              >
                <option value="new">New instrument track</option>
                {#each project.tracks as track}
                  <option value={track.id}>{track.name} (existing)</option>
                {/each}
              </select>

              <InstrumentPicker
                id={`import-instrument-${index}`}
                label={`Instrument for ${part.name}`}
                value={destinationInstrument(row)}
                {options}
                disabled={reading || applying}
                onChange={(instrument) => updateAssignment(index, {
                  destination: 'new',
                  instrument: copyPatch(instrument)
                })}
              />

              <button class:engaged={previewPart === index} onclick={() => changePreview(index)}>Preview</button>

              {#if part.program !== undefined && part.bankMSB !== undefined && (part.bankMSB !== destinationInstrument(row).bankMSB || (part.bankLSB ?? 0) !== destinationInstrument(row).bankLSB || part.program !== destinationInstrument(row).program)}
                <small class="import-mapping-warning">Source preset {part.bankMSB}:{part.bankLSB ?? 0}:{part.program} differs from the selected instrument. Verify the mapping.</small>
              {/if}
              {#if part.percussion !== destinationInstrument(row).isDrum}
                <small class="import-mapping-warning">Different instrument type: MIDI keys stay unchanged. Some keys may not produce the expected sounds.</small>
              {/if}
            </div>
          {/if}
        {/each}
      </div>

      {#if preview}
        <details class="score-import-preview" open inert={applying}>
          <summary>Preview and correct · {preview.name}</summary>
          <small>Timing is in quarter-note beats (960 ticks per beat). Correct recognized notes here or use either editor after importing.</small>
          <div class="score-import-table-scroll">
            <table>
              <thead>
                <tr><th>Note</th><th>MIDI key</th><th>Start (ticks)</th><th>Length (ticks)</th><th>Velocity</th><th></th></tr>
              </thead>
              <tbody>
                {#each preview.notes.slice(previewOffset, previewOffset + 12) as note (note.id)}
                  <tr>
                    <td>{noteName(note.key)}</td>
                    {#each ['key', 'start', 'duration', 'velocity'] as field}
                      {@const property = field as 'key' | 'start' | 'duration' | 'velocity'}
                      <td>
                        <input type="number" step="1" aria-label={`${field} for note ${noteName(note.key)}`}
                          value={note[property]} min={field === 'key' || field === 'start' ? 0 : 1}
                          max={field === 'key' || field === 'velocity' ? 127 : MAX_PROJECT_TICKS}
                          onchange={(event) => updateNote(note, property, event.currentTarget)} />
                      </td>
                    {/each}
                    <td><button onclick={() => removeNote(note.id)} aria-label={`Remove note ${noteName(note.key)}`}>Remove</button></td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
          <div class="score-import-actions">
            <button disabled={previewOffset === 0} onclick={() => previewOffset = Math.max(0, previewOffset - 12)}>Previous</button>
            <small>{preview.notes.length ? previewOffset + 1 : 0}–{Math.min(previewOffset + 12, preview.notes.length)} / {preview.notes.length}</small>
            <button disabled={previewOffset + 12 >= preview.notes.length} onclick={() => previewOffset += 12}>Next</button>
          </div>
        </details>
      {/if}
    {/if}
  </div>

  <div class="score-import-footer">
    <small>{mode !== 'insert' ? 'Files are processed locally. The previous composition is preserved through recovery and Undo.' : 'Files are processed locally. Existing notes are not overwritten.'}</small>
    <button class="primary" disabled={reading || applying || !score || (mode === 'restore' ? !embedded : !selectedCount || exceedsLimit)} onclick={() => void apply()}>
      {applying ? 'Importing…' : mode === 'restore' ? 'Restore Schreger project' : mode === 'new' ? 'Open composition' : `Insert ${selectedCount || ''} ${selectedCount === 1 ? 'part' : 'parts'}`}
    </button>
  </div>
</dialog>
<style>
  .review-import {display:flex;align-items:center;gap:8px;cursor:pointer;min-height:36px;}
</style>
