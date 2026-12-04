<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { AudioEngine } from './audio/engine';
  import demoXml from '../examples/import-demo.musicxml?raw';
  import { catalogOptions, type CatalogBank } from './core/catalog';
  import { inspectImportedBank, loadDefaultCatalog } from './storage/catalog';
  import InstrumentPicker from './components/InstrumentPicker.svelte';
  import { instrumentGlyph } from './ui/branding';
  import {
    barTicks,
    clamp,
    copyPatch,
    createProject,
    demoProject,
    gm,
    makeTrack,
    makeNote,
    MAX_PROJECT_BARS,
    MAX_TRACK_SECTIONS,
    parseProject,
    patchId,
    PPQ,
    songTicks,
    updateTrack,
    type Patch,
    type Project,
    type Track,
    type Note,
    type SoundSettings,
    type Pattern,
    type EditorLayout
  } from './core/project';
  import { loadLocal, saveLocal, downloadProject } from './storage/projects';
  import GridEditor from './editors/GridEditor.svelte';
  import ScoreEditor from './editors/score/ScoreEditor.svelte';
  import SoundPanel from './components/SoundPanel.svelte';
  import ArrangementEditor from './components/ArrangementEditor.svelte';
  import { reconcileSections, TRACK_DRAG_TYPE } from './core/arrangement';
  import { barsForDuration, fitArrangement, formatDuration, parseDuration, trackEditorBars } from './core/duration';
  import ZoomControls from './components/ZoomControls.svelte';
  import {
    MIN_EDITOR_ZOOM, MIN_SCORE_ZOOM, workspaceShortcut, type EditorTool
  } from './core/timeline';
  import { TempoMap, setTempoAt } from './core/tempo';
  import { exportMidi } from './export/midi';
  import { exportMusicXml } from './export/musicxml';
  import { downloadFile } from './export/download';
  import InstrumentLibrary from './components/InstrumentLibrary.svelte';
  import {
    capturePattern,
    duplicateNotes,
    pasteAtMarker,
    placeCopies,
    resolveNoteEdits,
    resolveSelectedNoteEdits,
    splitSelectedNotes,
    type CopyPlacement
  } from './core/composition';
  import { layoutFor } from './core/instruments';
  import { readSoundFont, MAX_IMPORTED_BANKS, MAX_LIBRARY_BYTES, type SoundFontFile } from './core/soundfont';
  import { loadSoundFonts, saveSoundFont, deleteSoundFont } from './storage/library';
  import { DEFAULT_PREFERENCES, normalizePreferences, type Preferences } from './core/preferences';
  import { loadPreferences, savePreferences } from './storage/preferences';
  import { BACKUP_INTERVAL_MS, createBackup, restoreBackup, type Backup } from './core/recovery';
  import { listBackups, writeBackup } from './storage/recovery';
  import PanelResize from './components/PanelResize.svelte';
  import ViewSettings from './components/ViewSettings.svelte';
  import RecoveryPanel from './components/RecoveryPanel.svelte';
  import OfflinePanel from './components/OfflinePanel.svelte';
  import ScoreImport from './components/ScoreImport.svelte';
  import CommandReference from './components/CommandReference.svelte';
  import TheoryReference from './components/TheoryReference.svelte';
  import NoteActions from './components/NoteActions.svelte';
  import HarmonyPanel from './components/HarmonyPanel.svelte';
  import type { GeneratedNote } from './core/harmony';
  import { attachFileDrop } from './ui/file-drop';
  import { attachTransportKeys } from './ui/transport-keys';
  import { selectScoreFile } from './import/score-file';
  import type { ScorePlacement } from './core/import/placement';

  // The project is the source of truth for both editors and playback.
  const initialProject = createProject();

  let project = $state.raw<Project>(initialProject);
  let past = $state.raw<Project[]>([]);
  let future = $state.raw<Project[]>([]);

  let preferences = $state.raw<Preferences>({ ...DEFAULT_PREFERENCES });
  let preferencesLoaded = $state(false);
  let backups = $state.raw<Backup[]>([]);
  let recoveryBusy = $state(false);

  let workspaceView = $state<'arrangement' | 'editor'>('arrangement');
  let editorMode = $state<'simplified' | 'score'>('simplified');
  let editorTool = $state<EditorTool>('edit');
  let compactPanel = $state<'tracks' | 'sound' | null>(null);
  let compactProjectOpen = $state(false);
  let compactSettingsOpen = $state(false);
  let compactEditorSettings = $state(false);
  let harmonyOpen = $state(false);

  let loop = $state(false);
  let metronome = $state(false);
  let requestedLoopStart = $state(0);
  let requestedLoopEnd = $state<number | null>(null);

  let positionTick = $state(0);
  let rewindVersion = $state(0);

  let selectedId = $state(initialProject.tracks[0].id);
  let selected = $derived(project.tracks.find(track => track.id === selectedId) ?? project.tracks[0]);
  let totalTicks = $derived(songTicks(project));
  let editorBars = $derived(trackEditorBars(project, selected));
  let editorTicks = $derived(editorBars * barTicks(project));
  let durationBars = $derived(workspaceView === 'arrangement' ? project.bars : editorBars);
  let tempo = $derived(new TempoMap(project));
  let durationText = $derived(formatDuration(tempo.secondsAt(durationBars * barTicks(project))));
  let editorPlayhead = $derived(positionTick <= editorTicks ? positionTick : null);
  let draggedTrackId = $state('');
  let beatTicks = $derived(PPQ * 4 / project.timeSignature[1]);
  let loopEnd = $derived(clamp(requestedLoopEnd ?? totalTicks, 1, totalTicks));
  let loopStart = $derived(clamp(requestedLoopStart, 0, Math.max(0, loopEnd - beatTicks)));

  let selectionIds = $state.raw<string[]>([]);
  let selectionTrack = $state('');
  let selection = $derived(selectionTrack === selected.id ? selectionIds : []);
  let selectedNotes = $derived.by(() => {
    const ids = new Set(selection);

    return selected.notes.filter(note => ids.has(note.id));
  });

  let clipboard = $state.raw<Pattern | null>(null);

  let compositionNotice = $state('');
  let scoreImportOpen = $state(false);
  let commandReferenceOpen = $state(false);
  let theoryOpen = $state(false);
  let noteActionsOpen = $state(false);
  let fileDragActive = $state(false);
  let droppedScore = $state.raw<File[] | null>(null);

  let banks = $state.raw<CatalogBank[]>([]);
  let catalogLoading = $state(true);
  const libraryFiles = new Map<string, SoundFontFile>();
  let libraryBusy = $state(false);
  let referencedBanks = $derived(project.tracks.flatMap(track =>
    track.instrument.bankId ? [track.instrument.bankId] : []));
  let selectedLayout = $derived(layoutFor(selected.instrument));

  let presets = $derived(banks.flatMap(bank => bank.presets));
  let instrumentOptions = $derived(catalogOptions(banks));
  let engine: AudioEngine | undefined;

  let ready = $state(false);
  let loading = $state(false);
  let playing = $state(false);
  let starting = $state(false);
  let loaded = $state(false);
  let storageError = $state('');
  let error = $state('');
  let exporting = $state(false);
  let exportProgress = $state(0);
  let exportAbort: AbortController | undefined;
  let transportLocked = $derived(starting || libraryBusy || loading || exporting);
  let busy = $derived(playing || transportLocked);

  let elapsed = $derived(tempo.secondsAt(positionTick));
  let frame = 0;
  let destroyed = false;
  let fileInput: HTMLInputElement;

  const colors = ['#c4de86', '#db86ce', '#d6b87b', '#8cb4d8', '#df9d87', '#8dc8bc'];

  function commit(next: Project, allowLive = false) {
    if (transportLocked || (playing && !allowLive))
      return false;

    if (next.tracks.reduce((sum, track) => sum + track.notes.length, 0) > 20000) {
      error = "Project note limit reached (20,000).";

      return false;
    }

    // Reconcile only changed note lists; pure sound or transport changes
    // must not generate new section IDs or alter the arrangement.
    const tracks = next.tracks.map(track => {
      const previous = project.tracks.find(candidate => candidate.id === track.id);

      return track.sections !== undefined && track.notes !== previous?.notes
        ? reconcileSections(track)
        : track;
    });

    if (tracks.some(track => (track.sections?.length ?? 0) > MAX_TRACK_SECTIONS)) {
      error = 'Track section limit reached.';

      return false;
    }

    let fitted: Project;

    try {
      fitted = fitArrangement({ ...next, tracks });
    } catch (cause) {
      error = message(cause);

      return false;
    }

    compositionNotice = '';

    past = [...past.slice(-99), project];
    future = [];
    project = fitted;
    positionTick = clamp(positionTick, 0, markerLimit());
    loaded = true;

    return true;
  }

  function changeTrack(id: string, update: (track: Track) => Track) {
    return commit(updateTrack(project, id, update));
  }

  function undo() {
    if (busy || !past.length)
      return;

    compositionNotice = '';

    future = [project, ...future];
    project = past[past.length - 1];
    past = past.slice(0, -1);

    positionTick = clamp(positionTick, 0, markerLimit());
    setSelection([]);
  }

  function redo() {
    if (busy || !future.length)
      return;

    compositionNotice = '';

    past = [...past, project];
    project = future[0];
    future = future.slice(1);

    positionTick = clamp(positionTick, 0, markerLimit());
    setSelection([]);
  }

  async function replace(next: Project, preservePrevious = true) {
    const previous = project;

    if (busy || (preservePrevious && recoveryBusy))
      return false;

    if (loaded && preservePrevious) {
      recoveryBusy = true;

      try {
        const preserved = await checkpoint(previous, true);

        if (!preserved && !window.confirm('Could not create a recovery checkpoint. Replace the project anyway?'))
          return false;
      } finally {
        recoveryBusy = false;
      }
    }

    if (project !== previous || !commit(next))
      return false;

    selectTrack(next.tracks[0].id);
    setSelection([]);

    positionTick = 0;
    rewindVersion++;
    requestedLoopStart = 0;
    requestedLoopEnd = null;
    loop = false;

    return true;
  }

  function setSelection(ids: string[]) {
    selectionTrack = selected.id;
    selectionIds = ids;
  }

  function selectTrack(id: string) {
    if (id === selectedId && selectionTrack === id)
      return;

    compositionNotice = '';

    selectedId = id;
    selectionTrack = id;
    selectionIds = [];
    positionTick = clamp(positionTick, 0, markerLimit());
  }

  function openTrack(id: string) {
    selectTrack(id);
    switchWorkspace('editor');
  }

  function markerLimit(): number {
    // While composing, a marker can be placed in empty editor space beyond
    // the current song. Playback and the arrangement still have a fixed end.
    return workspaceView === 'editor' && !playing
      ? Math.max(totalTicks, editorTicks)
      : totalTicks;
  }

  function switchWorkspace(view: 'arrangement' | 'editor') {
    workspaceView = view;
    editorTool = 'edit';
    compactPanel = null;
    compactEditorSettings = false;
    noteActionsOpen = false;
    positionTick = clamp(positionTick, 0, markerLimit());
  }

  function beginTrackDrag(event: DragEvent, track: Track) {
    if (busy || workspaceView !== 'arrangement' || !event.dataTransfer) {
      event.preventDefault();

      return;
    }

    draggedTrackId = track.id;
    event.dataTransfer.effectAllowed = 'copy';
    event.dataTransfer.setData(TRACK_DRAG_TYPE, track.id);
  }

  function changeArrangementTracks(changed: Track[]): boolean {
    const changes = new Map(changed.map(track => [track.id, track]));
    const tracks = project.tracks.map(track => changes.get(track.id) ?? track);

    return commit({ ...project, tracks });
  }

  function selectAll() {
    setSelection(selected.notes.map(note => note.id));
  }

  function showNoteActions() {
    if (!busy)
      noteActionsOpen = true;
  }

  function splitNotes() {
    if (busy || !selectedNotes.length)
      return;

    const notes = splitSelectedNotes(selected.notes, new Set(selection), Math.round(positionTick));

    commitNotes(notes);
  }

  function changeSelectedVelocity(velocity: number) {
    if (busy)
      return;

    changeSelectedNotes(selectedNotes.map(note => ({ ...note, velocity: clamp(velocity, 1, 127) })));
  }

  function copySelection() {
    if (busy || !selectedNotes.length)
      return;

    clipboard = capturePattern(selectedNotes, 'Clipboard', selected.instrument);
  }

  function deleteSelection() {
    if (busy || !selectedNotes.length)
      return;

    const ids = new Set(selection);
    const notes = selected.notes.filter(note => !ids.has(note.id));

    if (changeTrack(selected.id, track => ({ ...track, notes })))
      setSelection([]);
  }

  function cutSelection() {
    copySelection();
    deleteSelection();
  }

  function placementSummary(placement: CopyPlacement): string {
    const parts = [`${placement.inserted.length} copied`];

    if (placement.trimmedCopies)
      parts.push(`${placement.trimmedCopies} copies shortened`);

    if (placement.skippedCopies)
      parts.push(`${placement.skippedCopies} skipped (blocked or shorter than 1/32)`);

    return parts.join(' · ');
  }

  function commitPlacement(placement: CopyPlacement) {
    const summary = placementSummary(placement);

    if (!placement.inserted.length) {
      compositionNotice = summary;

      return;
    }

    const changed = changeTrack(selected.id, track => ({
      ...track,
      notes: placement.notes
    }));

    if (changed) {
      setSelection(placement.inserted.map(note => note.id));

      compositionNotice = summary;
      error = '';
    }
  }

  function insertHarmony(generated: GeneratedNote[]): boolean {
    if (busy || !generated.length)
      return false;

    const marker = Math.round(positionTick);
    const maximum = MAX_PROJECT_BARS * barTicks(project);
    const copies = generated.map(note => ({
      ...makeNote(note.key, marker + note.start, note.duration, note.velocity),
      ...(note.fingering ? { fingering: { ...note.fingering } } : {})
    }));

    if (copies.some(note => note.start < 0 || note.start + note.duration > maximum)) {
      error = 'The sequence exceeds the project length limit.';
      return false;
    }

    const placement = placeCopies(selected.notes, copies, selected.instrument);

    if (!placement.inserted.length) {
      // Closing lets the existing collision notice explain why nothing fit.
      compositionNotice = placementSummary(placement);
      return true;
    }

    const previous = project;
    commitPlacement(placement);

    return project !== previous;
  }

  function pastePattern(pattern: Pattern) {
    if (busy)
      return;

    try {
      const placement = pasteAtMarker(
        selected.notes,
        pattern,
        positionTick,
        editorTicks,
        selected.instrument
      );

      commitPlacement(placement);
    } catch (cause) {
      error = message(cause);
    }
  }

  function duplicateSelection() {
    if (busy || !selectedNotes.length)
      return;

    try {
      const copies = duplicateNotes(selectedNotes, editorTicks, true);
      const placement = placeCopies(
        selected.notes,
        copies,
        selected.instrument
      );

      commitPlacement(placement);
    } catch (cause) {
      error = message(cause);
    }
  }

  function refreshLibrary() {
    if (engine)
      banks = engine.library;
  }

  function checkLibraryCapacity(file: SoundFontFile) {
    const imported = banks.filter(bank => bank.id !== 'generaluser');
    const totalBytes = imported.reduce((sum, bank) => sum + bank.size, 0);

    if (imported.length >= MAX_IMPORTED_BANKS)
      throw Error('The current library supports four additional SoundFonts.');

    if (totalBytes + file.data.size > MAX_LIBRARY_BYTES)
      throw Error('SoundFont library memory limit exceeded.');
  }

  async function initializeCatalog() {
    const failures: string[] = [];

    try {
      const defaultBank = await loadDefaultCatalog(import.meta.env.BASE_URL);

      if (!destroyed)
        banks = [defaultBank];
    } catch (cause) {
      failures.push(`GeneralUser GS: ${message(cause)}`);
    }

    try {
      const files = await loadSoundFonts();

      for (const file of files) {
        if (destroyed)
          return;

        try {
          checkLibraryCapacity(file);
          const bank = await inspectImportedBank(file);

          if (destroyed)
            return;

          libraryFiles.set(file.id, file);
          banks = [...banks, bank];
        } catch (cause) {
          failures.push(`${file.name}: ${message(cause)}`);
        }
      }
    } catch (cause) {
      failures.push(message(cause));
    } finally {
      if (!destroyed) {
        catalogLoading = false;

        if (failures.length)
          storageError = `Some instrument catalogs could not be loaded: ${failures.join('; ')}`;
      }
    }
  }

  async function restoreLibrary() {
    if (!engine)
      return;

    const activeEngine = engine;
    const failures: string[] = [];

    for (const file of libraryFiles.values()) {
      if (destroyed)
        return;

      try {
        await activeEngine.importSoundFont(file);
      } catch (cause) {
        failures.push(`${file.name}: ${message(cause)}`);
      }
    }

    if (failures.length)
      storageError = `Some SoundFonts could not be loaded for playback: ${failures.join('; ')}`;
  }

  async function importBank(file: File) {
    if (catalogLoading || busy)
      return;

    libraryBusy = true;
    error = '';

    try {
      const soundfont = await readSoundFont(file);

      if (destroyed || banks.some(bank => bank.id === soundfont.id))
        return;

      checkLibraryCapacity(soundfont);
      const bank = await inspectImportedBank(soundfont);

      if (destroyed)
        return;

      // A catalog can be added before playback is enabled. Keep the file
      // in memory for this session even if IndexedDB storage fails.
      if (engine && ready) {
        await engine.importSoundFont(soundfont);
        refreshLibrary();
      } else {
        banks = [...banks, bank];
      }

      libraryFiles.set(soundfont.id, soundfont);

      try {
        await saveSoundFont(soundfont);
      } catch (cause) {
        storageError = `SoundFont loaded for this session, but could not be cached: ${message(cause)}`;
      }
    } catch (cause) {
      error = `Could not import SoundFont: ${message(cause)}`;
    } finally {
      libraryBusy = false;
    }
  }

  async function removeBank(id: string) {
    if (id === 'generaluser' || catalogLoading || busy || referencedBanks.includes(id))
      return;

    if (!window.confirm('Forget this locally cached SoundFont? Other projects may need it. You can import the original again.'))
      return;

    libraryBusy = true;

    try {
      await deleteSoundFont(id);
      engine?.unloadSoundFont(id);
      libraryFiles.delete(id);
      banks = banks.filter(bank => bank.id !== id);
    } catch (cause) {
      error = `Could not forget SoundFont: ${message(cause)}`;
    } finally {
      libraryBusy = false;
    }
  }

  function changePreferences(next: Preferences) {
    preferences = normalizePreferences(next);
  }

  function zoomArrangement(zoom: number) {
    changePreferences({ ...preferences, arrangementZoom: zoom });
  }

  function zoomEditor(zoom: number) {
    changePreferences({ ...preferences, zoom });
  }

  function zoomScore(scoreZoom: number) {
    changePreferences({ ...preferences, scoreZoom });
  }

  async function refreshBackups() {
    try {
      const saved = await listBackups();

      if (!destroyed)
        backups = saved;
    } catch (cause) {
      storageError = `Could not read checkpoints: ${message(cause)}`;
    }
  }

  async function checkpoint(snapshot: Project, force = false): Promise<boolean> {
    try {
      const inserted = await writeBackup(createBackup(snapshot), force);

      if (inserted)
        await refreshBackups();

      return true;
    } catch (cause) {
      storageError = `Could not create checkpoint: ${message(cause)}. Download a project file.`;

      return false;
    }
  }

  async function restoreCheckpoint(backup: Backup) {
    if (busy || recoveryBusy)
      return;

    if (!window.confirm(`Restore ${backup.name}? The current project will be preserved as a checkpoint first.`))
      return;

    recoveryBusy = true;
    const previous = project;

    try {
      const restored = restoreBackup(backup);
      const preserved = !loaded || await checkpoint(previous, true);

      if (!preserved || busy || project !== previous)
        return;

      if (await replace(restored, false))
        storageError = '';
    } catch (cause) {
      storageError = `Could not restore checkpoint: ${message(cause)}`;
    } finally {
      recoveryBusy = false;
    }
  }

  onMount(() => {
    preferences = loadPreferences();
    preferencesLoaded = true;

    void initializeCatalog();

    try {
      const saved = loadLocal();

      if (saved) {
        project = saved;
        selectedId = saved.tracks[0].id;
      }

      loaded = true;

      if (saved)
        void checkpoint(saved);
    } catch (cause) {
      storageError = `Autosave could not be restored: ${message(cause)}. Use Open to recover a file; autosave resumes after an edit.`;
    }

    const timer = window.setInterval(() => {
      if (loaded)
        void checkpoint(project);
    }, BACKUP_INTERVAL_MS);

    return () => window.clearInterval(timer);
  });

  $effect(() => {
    if (!preferencesLoaded)
      return;

    const current = preferences;
    document.documentElement.dataset.theme = current.theme;

    try {
      savePreferences(current);
    } catch (cause) {
      storageError = `Could not save view settings: ${message(cause)}`;
    }
  });

  $effect(() => {
    const snapshot = project;

    if (!loaded)
      return;

    try {
      saveLocal(snapshot);
    } catch (cause) {
      storageError = `Autosave failed: ${message(cause)}. Download a project file.`;
    }
  });

  $effect(() => {
    const currentError = error;
    const currentStorageError = currentError ? '' : storageError;

    if (!currentError && !currentStorageError)
      return;

    // Only the visible notice expires. A newer error starts a fresh timer.
    const timer = window.setTimeout(() => {
      if (currentError)
        error = '';
      else
        storageError = '';
    }, 4000);

    return () => window.clearTimeout(timer);
  });

  const message = (cause: unknown) => cause instanceof Error ? cause.message : String(cause);

  async function initialize() {
    if (ready || loading || catalogLoading || libraryBusy)
      return;

    loading = true;
    error = '';

    try {
      const createdEngine = await AudioEngine.create();

      if (destroyed) {
        createdEngine.dispose();

        return;
      }

      engine = createdEngine;
      await restoreLibrary();

      if (destroyed)
        return;

      refreshLibrary();
      engine.setMaster(project.masterVolume);

      ready = true;
    } catch (cause) {
      error = message(cause);
    } finally {
      loading = false;
    }
  }

  function frameUpdate() {
    if (!playing || !engine)
      return;

    positionTick = clamp(tempo.tickAt(engine.elapsed), 0, totalTicks);
    frame = requestAnimationFrame(frameUpdate);
  }

  function finish() {
    playing = false;
    starting = false;

    cancelAnimationFrame(frame);
  }

  async function play() {
    if (!engine || !ready || busy)
      return;

    if (positionTick >= totalTicks)
      positionTick = 0;

    if (loop && (positionTick < loopStart || positionTick >= loopEnd))
      positionTick = loopStart;

    starting = true;
    error = '';

    try {
      const started = await engine.play(project, () => {
        if (!loop)
          positionTick = totalTicks;

        finish();
      }, {
        loop,
        metronome,
        startTick: positionTick,
        loopStart,
        loopEnd
      });

      if (started && !destroyed) {
        playing = true;

        frameUpdate();
      }
    } catch (cause) {
      error = message(cause);
    } finally {
      starting = false;
    }
  }

  function pause() {
    if (!playing || !engine)
      return;

    positionTick = clamp(tempo.tickAt(engine.elapsed), 0, totalTicks);

    engine.stop();
    finish();
  }

  function stop() {
    if (exporting)
      return;

    engine?.stop();
    finish();

    positionTick = 0;
    rewindVersion++;
    compositionNotice = '';
  }

  function seek(tick: number) {
    if (transportLocked)
      return;

    const resume = playing;

    if (resume)
      pause();

    positionTick = clamp(Math.round(tick), 0, resume ? totalTicks : markerLimit());
    compositionNotice = '';

    if (resume)
      void play();
  }

  function setLoopRegion(start: number, end: number) {
    if (transportLocked)
      return;

    requestedLoopStart = start;
    requestedLoopEnd = end;
    loop = true;

    seek(start);
  }

  function changeTempo(tick: number, bpm: number | null) {
    if (busy)
      return;

    try {
      commit(setTempoAt(project, tick, bpm));
      error = '';
    } catch (cause) {
      error = message(cause);
    }
  }

  function changeNotes(proposed: Note[]) {
    if (busy)
      return;

    const notes = resolveNoteEdits(selected.notes, proposed, selected.instrument);

    commitNotes(notes);
  }

  function changeSelectedNotes(edited: Note[]) {
    if (busy)
      return;

    const notes = resolveSelectedNoteEdits(selected.notes, edited, selected.instrument);

    commitNotes(notes);
  }

  function commitNotes(notes: Note[]) {
    const unchanged = notes.length === selected.notes.length &&
      notes.every((note, index) => note === selected.notes[index]);

    if (!unchanged && !changeTrack(selected.id, track => ({ ...track, notes })))
      return;

    const validIds = new Set(notes.map(note => note.id));

    selectionIds = selectionIds.filter(id => validIds.has(id));
  }

  function changeSound(sound: SoundSettings) {
    if (transportLocked)
      return;

    const next = updateTrack(project, selected.id, track => ({ ...track, sound }));

    if (commit(next, true))
      engine?.setTrackSound(selected.id, sound);
  }

  function changeMaster(volume: number) {
    if (commit({ ...project, masterVolume: volume }, true))
      engine?.setMaster(volume);
  }

  function exportFile(format: 'midi' | 'musicxml') {
    if (transportLocked)
      return;

    try {
      if (format === 'midi') {
        const data = exportMidi(project);
        const blob = new Blob([data], { type: 'audio/midi' });

        downloadFile(blob, project.name, 'mid');
      } else {
        const xml = exportMusicXml(project);
        const blob = new Blob([xml], { type: 'application/vnd.recordare.musicxml+xml' });

        downloadFile(blob, project.name, 'musicxml');
      }

      error = '';
    } catch (cause) {
      error = `Export failed: ${message(cause)}`;
    }
  }

  async function exportAudio() {
    if (!engine || !ready || busy)
      return;

    const controller = new AbortController();
    const snapshot = project;

    exporting = true;
    exportProgress = 0;
    exportAbort = controller;
    error = '';

    try {
      const blob = await engine.recordWav(snapshot, controller.signal, progress => {
        exportProgress = progress;
      });

      if (!destroyed && !controller.signal.aborted)
        downloadFile(blob, snapshot.name, 'wav');
    } catch (cause) {
      if (!controller.signal.aborted && !destroyed)
        error = `WAV export failed: ${message(cause)}`;
    } finally {
      exporting = false;
      exportAbort = undefined;
    }
  }

  function preview(key: number, velocity: number) {
    if (!engine || !ready || busy)
      return;

    try {
      engine.setMaster(project.masterVolume);
      engine.preview(selected, key, velocity);
    } catch (cause) {
      error = message(cause);
    }
  }

  onDestroy(() => {
    destroyed = true;
    exportAbort?.abort();

    cancelAnimationFrame(frame);
    engine?.dispose();
  });

  function addTrack() {
    if (busy || project.tracks.length >= 64)
      return;

    const preset = presets.find(candidate =>
      !candidate.bankId &&
      candidate.program === 0 &&
      !candidate.isDrum &&
      candidate.bankMSB === 0 &&
      candidate.bankLSB === 0
    ) ?? presets[0] ?? gm(0, 'Grand Piano');

    const track = makeTrack(preset);

    commit({ ...project, tracks: [...project.tracks, track] });

    openTrack(track.id);
  }

  function deleteTrack() {
    if (project.tracks.length <= 1 || busy)
      return;

    const tracks = project.tracks.filter(track => track.id !== selected.id);

    commit({ ...project, tracks });

    selectTrack(tracks[0].id);
  }

  function setInstrument(preset: Patch) {
    if (busy || patchId(preset) === patchId(selected.instrument))
      return;

    engine?.stopPreview();
    changeTrack(selected.id, track => ({
      ...track,
      instrument: copyPatch(preset),
      name: track.name === track.instrument.name ? preset.name : track.name,
      notes: track.notes.map(note => ({ ...note, fingering: undefined }))
    }));
  }

  function setLayout(layout: string) {
    if (selected.instrument.isDrum || busy)
      return;

    const layouts: EditorLayout[] = ['keyboard', 'tablature', 'strings', 'melodic', 'mallet'];

    if (layout && !layouts.includes(layout as EditorLayout))
      return;

    changeTrack(selected.id, track => ({
      ...track,
      instrument: {
        ...track.instrument,
        layout: layout ? layout as EditorLayout : undefined,
        tuning: undefined
      },
      notes: track.notes.map(note => ({ ...note, fingering: undefined }))
    }));
  }

  function setLength(bars: number, signature: [number, number] = project.timeSignature) {
    const next = { ...project, bars, timeSignature: signature };
    const arrangementEnd = songTicks(next);
    const wouldRemoveTempo = (project.tempoChanges ?? []).some(change => change.tick >= arrangementEnd);

    if (wouldRemoveTempo) {
      error = 'Remove tempo changes beyond the new arrangement length first.';

      return;
    }

    const wouldTruncate = project.tracks.some(track =>
      track.notes.some(note => note.start + note.duration > arrangementEnd) ||
      (track.sections ?? []).some(section => section.start + section.duration > arrangementEnd)
    );

    if (wouldTruncate) {
      error = 'The shorter arrangement would cut off existing notes or sections. Move or shorten them first.';

      return;
    }

    error = '';

    commit(next);
  }

  function changeDurationBars(bars: number) {
    if (busy)
      return;

    if (!Number.isInteger(bars) || bars < 1 || bars > MAX_PROJECT_BARS) {
      error = `Enter a whole number between 1 and ${MAX_PROJECT_BARS} bars.`;

      return;
    }

    if (workspaceView === 'arrangement') {
      setLength(bars);
    } else {
      changeTrack(selected.id, track => ({ ...track, editorBars: bars }));
    }
  }

  function changeDurationText(value: string) {
    if (busy || value.trim() === durationText)
      return;

    try {
      const seconds = parseDuration(value);
      const bars = barsForDuration(project, seconds);

      changeDurationBars(bars);
    } catch (cause) {
      error = message(cause);
    }
  }

  async function openFile(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];

    input.value = '';

    if (!file || busy)
      return;

    try {
      if (file.size > 20000000)
        throw Error('Project file is too large');

      const importedProject = parseProject(await file.text());

      if (busy)
        return;

      if (await replace(importedProject)) {
        error = '';
        storageError = '';
      }
    } catch (cause) {
      error = `Could not open project: ${message(cause)}`;
    }
  }

  async function loadDemo() {
    if (busy || catalogLoading || recoveryBusy)
      return;

    const previous = project;

    try {
      const demo = await demoProject(demoXml, presets);

      // Loading an optional module can yield to another project action.
      if (project !== previous || busy || recoveryBusy)
        return;

      if (await replace(demo)) {
        error = '';
        storageError = '';
      }
    } catch (cause) {
      error = `Could not load demo: ${message(cause)}`;
    }
  }

  function commitScoreImport(placement: ScorePlacement): boolean {
    if (!commit(placement.project))
      return false;

    openTrack(placement.trackIds[0]);

    const inserted = new Set(placement.insertedIds);
    const visibleTrack = placement.project.tracks.find(track => track.id === placement.trackIds[0]);

    setSelection(visibleTrack?.notes.filter(note => inserted.has(note.id)).map(note => note.id) ?? []);
    compositionNotice = `Imported ${placement.insertedIds.length} notes · ${placement.trimmed} trimmed · ${placement.skipped} skipped`;
    error = '';

    return true;
  }

  function openScoreImport() {
    droppedScore = null;
    scoreImportOpen = true;
  }

  function closeScoreImport() {
    scoreImportOpen = false;
    droppedScore = null;
  }

  function receiveDroppedScore(files: File[]) {
    if (commandReferenceOpen || harmonyOpen || theoryOpen || noteActionsOpen) {
      error = 'Close the current dialog before importing a score.';
      return;
    }

    if (busy || catalogLoading) {
      error = 'Pause playback or finish the current operation before importing a score.';
      return;
    }

    if (!scoreImportOpen) {
      try {
        selectScoreFile(files);
      } catch (cause) {
        error = message(cause);
        return;
      }
    }

    droppedScore = files;
    scoreImportOpen = true;
  }

  onMount(() => attachFileDrop(window, {
    canDrop: () => !busy && !catalogLoading && !commandReferenceOpen && !harmonyOpen && !theoryOpen && !noteActionsOpen,
    onActive: active => fileDragActive = active,
    onFiles: receiveDroppedScore
  }));

  // A focused section, note control or toolbar button must not consume Space.
  onMount(() => attachTransportKeys(window, {
    isBlocked: () => scoreImportOpen || commandReferenceOpen || harmonyOpen || theoryOpen || noteActionsOpen ||
      Boolean(document.querySelector('dialog[open]')),
    onToggle: () => {
      if (playing) {
        pause();
      } else if (!transportLocked) {
        void play();
      }
    },
    onReset: stop
  }));

  function keyboard(event: KeyboardEvent) {
    if (event.defaultPrevented || scoreImportOpen || commandReferenceOpen || harmonyOpen || theoryOpen || noteActionsOpen)
      return;

    const target = event.target instanceof Element ? event.target : null;
    const editingText = target?.closest('input:not([type=range]), select, textarea, [contenteditable=true]');

    if (editingText)
      return;

    if (!(event.ctrlKey || event.metaKey))
      return;

    const nextView = workspaceShortcut(event.key, true, Boolean(editingText));

    if (nextView) {
      event.preventDefault();
      switchWorkspace(nextView);

      return;
    }

    const shortcut = event.key.toLowerCase();

    // Note shortcuts must not accidentally edit a hidden instrument grid.
    if (workspaceView === 'arrangement' && shortcut !== 'z')
      return;

    if (shortcut === 'a' && !busy) {
      event.preventDefault();
      selectAll();
    } else if (shortcut === 'c' && selectedNotes.length && !busy) {
      event.preventDefault();
      copySelection();
    } else if (shortcut === 'x' && selectedNotes.length && !busy) {
      event.preventDefault();
      cutSelection();
    } else if (shortcut === 'v' && clipboard && !busy) {
      event.preventDefault();
      pastePattern(clipboard);
    } else if (shortcut === 'd' && selectedNotes.length && !busy) {
      event.preventDefault();
      duplicateSelection();
    } else if (shortcut === 'z') {
      event.preventDefault();

      if (event.shiftKey)
        redo();
      else
        undo();
    }
  }

  function closeMenus(event: MouseEvent) {
    const target = event.target;

    if (!(target instanceof Element))
      return;

    if (!target.closest('.studio-toolbar')) {
      compactProjectOpen = false;
      compactSettingsOpen = false;
    }

    if (target.closest('details[name="toolbar-menu"], .tempo-marker'))
      return;

    const openMenus = document.querySelectorAll<HTMLDetailsElement>(
      'details[name="toolbar-menu"][open]'
    );

    for (const menu of openMenus)
      menu.open = false;
  }
</script>

<svelte:window onkeydown={keyboard} onclick={closeMenus}></svelte:window>

<div class="studio">
  <div class="studio-toolbar">
    <header class="topbar">
      <div class="brand" title="Schreger · v0.18">Schreger</div>

      <input
        class="project-name"
        aria-label="Project name"
        maxlength="200"
        value={project.name}
        disabled={busy}
        onchange={(event) => commit({ ...project, name: event.currentTarget.value.trim() || 'Untitled' })}
      />

      <div class="history-controls segmented-controls" role="group" aria-label="Edit history">
        <button
          onclick={undo}
          disabled={busy || !past.length}
          title="Undo (Ctrl+Z)" aria-label="Undo"
        >
          <span class="desktop-label">Undo</span><span class="compact-label" aria-hidden="true">↶</span>
        </button>
        <button
          onclick={redo}
          disabled={busy || !future.length}
          title="Redo (Ctrl+Shift+Z)" aria-label="Redo"
        >
          <span class="desktop-label">Redo</span><span class="compact-label" aria-hidden="true">↷</span>
        </button>
      </div>

      <button
        class="command-reference-button"
        aria-label="Commands and shortcuts"
        aria-haspopup="dialog"
        title="Commands and shortcuts"
        onclick={() => commandReferenceOpen = true}
      >
        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none"
          stroke="currentColor" stroke-width="1.2" stroke-linejoin="round">
          <path d="M8 1.5 10 5 8 7 6 5Z M14.5 8 11 10 9 8 11 6Z M8 14.5 6 11 8 9 10 11Z M1.5 8 5 6 7 8 5 10Z" />
        </svg>
      </button>

      <button class="command-reference-button theory-reference-button" aria-label="Music theory"
        aria-haspopup="dialog" title="Music theory" onclick={() => theoryOpen = true}>
        <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round">
          <path d="M12 5c-3-2-6-2-10-1v15c4-1 7-1 10 1 3-2 6-2 10-1V4c-4-1-7-1-10 1Zm0 0v15" />
        </svg>
      </button>

      <button class="compact-control compact-project-toggle" class:engaged={compactProjectOpen}
        aria-expanded={compactProjectOpen} aria-label="Project menu" title="Project menu" onclick={() => { compactProjectOpen = !compactProjectOpen; compactSettingsOpen = false; }}>Project</button>
      <div class="toolbar-actions" class:compact-open={compactProjectOpen}>
        <label class="compact-control compact-project-name">Project name
          <input aria-label="Project name" maxlength="200" value={project.name} disabled={busy}
            onchange={(event) => commit({ ...project, name: event.currentTarget.value.trim() || 'Untitled' })} />
        </label>
        <button
          onclick={() => void replace(createProject())}
          disabled={busy}
        >
          New
        </button>
        <button onclick={() => fileInput.click()} disabled={busy}>
          Open
        </button>
        <button onclick={() => downloadProject(project)}>Save</button>
        <button class="compact-control" onclick={() => void loadDemo()}
          disabled={busy || catalogLoading || recoveryBusy}>Load demo</button>
        <ViewSettings {preferences} onChange={changePreferences} />
        <RecoveryPanel {backups} disabled={busy} busy={recoveryBusy} canBackup={loaded}
          onRefresh={refreshBackups} onBackup={() => void checkpoint(project, true)} onRestore={restoreCheckpoint} />
        <OfflinePanel />
        <button disabled={busy || catalogLoading} onclick={openScoreImport}>Import</button>
        <details class="export-menu" name="toolbar-menu">
          <summary>Export</summary>
          <div class="export-options">
            <button disabled={transportLocked} onclick={() => exportFile('midi')}>MIDI</button>
            <button disabled={transportLocked} onclick={() => exportFile('musicxml')}>MusicXML</button>
            <button disabled={!ready || busy} onclick={exportAudio}>WAV (real time)</button>
          </div>
        </details>

        <input
          type="file"
          accept=".json,application/json"
          hidden
          bind:this={fileInput}
          onchange={openFile}
        />
      </div>
    </header>

    <div class="transport">
      {#if !ready}
        <button
          class="primary"
          disabled={loading || catalogLoading || libraryBusy}
          onclick={initialize}
        >
          {loading ? 'Initializing audio…' : 'Enable audio'}
        </button>
      {:else}
        <button class="primary transport-play" disabled={transportLocked} onclick={() => playing ? pause() : void play()} aria-label={playing ? 'Pause' : 'Play'}>
          <span class="desktop-label">{playing ? 'Ⅱ Pause' : positionTick > 0 && positionTick < totalTicks ? '▶ Resume' : '▶ Play'}</span>
          <span class="compact-label" aria-hidden="true">{playing ? 'Ⅱ' : '▶'}</span>
        </button>
        <button disabled={exporting} onclick={stop} title="Stop and return to start (Ctrl+Space)" aria-label="Stop"><span class="desktop-label">■ Stop</span><span class="compact-label" aria-hidden="true">■</span></button>
      {/if}

      <button class="desktop-transport-control" class:engaged={loop} aria-pressed={loop} disabled={busy}
        onclick={() => loop = !loop} title="Loop the selected region">Loop</button>
      <button class="desktop-transport-control" class:engaged={metronome} aria-pressed={metronome} disabled={busy}
        onclick={() => metronome = !metronome} title="Play a metronome click">Click</button>

      <span class="clock">
        {Math.floor(elapsed / 60).toString().padStart(2, '0')}:{Math.floor(elapsed % 60).toString().padStart(2, '0')}.{Math.floor(elapsed % 1 * 10)}
      </span>

      <button class="compact-control compact-settings-toggle" class:engaged={compactSettingsOpen}
        aria-expanded={compactSettingsOpen} title="Transport settings" aria-label="Transport settings" onclick={() => { compactSettingsOpen = !compactSettingsOpen; compactProjectOpen = false; }}>⚙</button>
      <div class="transport-settings" class:compact-open={compactSettingsOpen}>
        <button class="compact-control" class:engaged={loop} aria-pressed={loop} disabled={busy}
          onclick={() => loop = !loop}>Loop</button>
        <button class="compact-control" class:engaged={metronome} aria-pressed={metronome} disabled={busy}
          onclick={() => metronome = !metronome}>Metronome</button>
        <label>
          BPM

          <input
            type="number"
            min="30"
            max="300"
            value={project.bpm}
            disabled={busy}
            onchange={(event) => commit({
              ...project,
              bpm: clamp(Math.round(Number(event.currentTarget.value) || 120), 30, 300)
            })}
          />
        </label>

        <label>
          Meter

          <select
            value={project.timeSignature.join('/')}
            disabled={busy}
            onchange={(event) => {
              const [numerator, denominator] = event.currentTarget.value.split('/').map(Number);

              setLength(project.bars, [numerator, denominator]);
            }}
          >
            {#each [
              ...new Set(['3/4', '4/4', '5/4', '6/8', project.timeSignature.join('/')])
            ] as meter}
              <option value={meter}>{meter}</option>
            {/each}
          </select>
        </label>

        <div class="duration-fields" role="group" aria-label={workspaceView === 'arrangement' ? 'Song length' : 'Instrument editor length'}>
          <label>
            <span title="Minutes/seconds">M:S</span>

            <input
              type="text"
              class="duration-time"
              aria-label="Duration in minutes and seconds"
              title="Minutes:seconds or total seconds; rounded up to whole bars"
              value={durationText}
              disabled={busy}
              onchange={(event) => {
                changeDurationText(event.currentTarget.value);
                event.currentTarget.value = durationText;
              }}
            />
          </label>

          <label>
            <span title="Total bars">Bars</span>

            <input
              aria-label="Total bars"
              type="number"
              min="1"
              max={MAX_PROJECT_BARS}
              value={durationBars}
              title={workspaceView === 'arrangement' ? 'Song length in bars' : 'Editor length: at least this many bars, and enough to hold all sections'}
              disabled={busy}
              onchange={(event) => {
                changeDurationBars(event.currentTarget.valueAsNumber);
                event.currentTarget.value = String(durationBars);
              }}
            />
          </label>
        </div>

        <label>
          Master

          <input
            aria-label="Master volume"
            type="range"
            min="0"
            max="100"
            value={project.masterVolume}
            disabled={transportLocked}
            oninput={(event) => engine?.setMaster(Number(event.currentTarget.value))}
            onchange={(event) => changeMaster(Number(event.currentTarget.value))}
          />
        </label>

      </div>

      <nav class="workspace-switch" aria-label="Workspace view">
        <button class:engaged={workspaceView === 'arrangement'} aria-pressed={workspaceView === 'arrangement'}
          title="Ctrl+Left" onclick={() => switchWorkspace('arrangement')}>Arrangement</button>
        <button class:engaged={workspaceView === 'editor'} aria-pressed={workspaceView === 'editor'}
          title="Ctrl+Right" onclick={() => switchWorkspace('editor')}>Instrument</button>
      </nav>
    </div>

    <div class="compact-panel-controls">
      <button class:engaged={compactPanel === 'tracks'} aria-expanded={compactPanel === 'tracks'}
        onclick={() => compactPanel = compactPanel === 'tracks' ? null : 'tracks'}>Instruments</button>
      <button class:engaged={compactPanel === 'sound'} aria-expanded={compactPanel === 'sound'}
        onclick={() => compactPanel = compactPanel === 'sound' ? null : 'sound'}>Sound</button>
      <button class:engaged={editorTool === 'select'} aria-pressed={editorTool === 'select'} disabled={busy}
        onclick={() => editorTool = editorTool === 'select' ? 'edit' : 'select'}>Select</button>
      {#if workspaceView === 'editor' && (selection.length || clipboard)}
        <button disabled={busy} onclick={showNoteActions}>Actions{selection.length ? ` (${selection.length})` : ''}</button>
      {/if}
    </div>
  </div>

  {#if exporting}
    <div class="export-progress" role="status">
      <span>Recording mixed WAV audio in real time. Keep this tab open.</span>
      <progress max="1" value={exportProgress}></progress>
      <button onclick={() => exportAbort?.abort()}>Cancel export</button>
    </div>
  {/if}

  {#if error || storageError}
    <div class="notice" role="alert">
      {error || storageError}
      <button
        class="quiet"
        onclick={() => {
          error = '';
          storageError = '';
        }}
      >
        Dismiss
      </button>
    </div>
  {/if}


  <div class="workspace"
    style:--tracks-width={`${preferences.tracksWidth}px`}
    style:--sound-width={`${preferences.soundWidth}px`}>

    <aside class="tracks" class:compact-open={compactPanel === 'tracks'}>
      <div class="panel-heading">
        <h2>Instruments</h2>
        <button class="compact-control" onclick={() => compactPanel = null}>Close</button>
        <div class="track-actions">
          <button onclick={addTrack} disabled={busy || project.tracks.length >= 64}
            title="Add track" aria-label="Add track">+</button>
          <button onclick={deleteTrack} disabled={busy || project.tracks.length <= 1}
            title="Remove selected track" aria-label="Remove selected track">−</button>
        </div>
      </div>

      {#each project.tracks as track, index (track.id)}
        <div
          class="track"
          class:active={track.id === selected.id}
        >
          <button
            class="track-select"
            draggable={!busy && workspaceView === 'arrangement'}
            title={workspaceView === 'arrangement' ? 'Drag onto this instrument’s timeline lane to place a section' : 'Select instrument'}
            ondragstart={(event) => beginTrackDrag(event, track)}
            ondragend={() => draggedTrackId = ''}
            onclick={() => { selectTrack(track.id); compactPanel = null; }}
            ondblclick={() => openTrack(track.id)}
          >
            <span
              class="track-symbol"
              aria-hidden="true"
              data-glyph={instrumentGlyph(track.instrument)}
              style:--track-color={colors[index % colors.length]}
            ></span>
            <span>{track.name}<small>{track.instrument.name}</small></span>
          </button>

          <button
            class:engaged={track.muted}
            class="mini"
            disabled={busy}
            title="Mute"
            aria-label={`Mute ${track.name}`}
            aria-pressed={track.muted}
            onclick={() => changeTrack(track.id, (track) => ({ ...track, muted: !track.muted }))}
          >
            M
          </button>

          <button
            class:engaged={track.solo}
            class="mini"
            disabled={busy}
            title="Solo"
            aria-label={`Solo ${track.name}`}
            aria-pressed={track.solo}
            onclick={() => changeTrack(track.id, (track) => ({ ...track, solo: !track.solo }))}
          >
            S
          </button>
        </div>
      {/each}

      <InstrumentLibrary {banks} {referencedBanks} disabled={busy || catalogLoading}
        onImport={importBank} onRemove={removeBank} />
    </aside>

    <PanelResize label="Instruments panel" width={preferences.tracksWidth}
      onResize={(tracksWidth) => changePreferences({ ...preferences, tracksWidth })} />

    <main class="center">
      {#if workspaceView === 'arrangement'}
        <ArrangementEditor
          {project} tool={editorTool} selectedId={selected.id} zoom={preferences.arrangementZoom} resetVersion={rewindVersion}
          position={positionTick} {loop} {loopStart} {loopEnd} {colors}
          disabled={busy} seekDisabled={transportLocked} onZoom={zoomArrangement}
          onSeek={seek} onLoop={setLoopRegion} onSelectTrack={selectTrack} onOpenTrack={openTrack}
          onChangeTrack={(track) => changeTrack(track.id, () => track)} onChangeTracks={changeArrangementTracks}
          {draggedTrackId} onDropComplete={() => draggedTrackId = ''} onTempo={changeTempo}
          onError={(message) => error = message}
        />
      {:else}
        <div class="editor-heading" class:compact-open={compactEditorSettings}>
          <span class="compact-control compact-track-title">{selected.name}</span>
          <button class="compact-control" class:engaged={compactEditorSettings}
            aria-expanded={compactEditorSettings} title="Track settings" aria-label="Track settings" onclick={() => compactEditorSettings = !compactEditorSettings}>•••</button>
          <div class="editor-field">
            <label for="track-name">Name</label>
            <input
              id="track-name"
              aria-label="Track name"
              maxlength="200"
              value={selected.name}
              disabled={busy}
              onchange={(event) => changeTrack(selected.id, (track) => ({
                ...track,
                name: event.currentTarget.value.trim() || track.instrument.name
              }))}
            />
          </div>

          <div class="editor-field instrument-field">
            <label for="track-instrument">Instrument</label>
            <InstrumentPicker
              id="track-instrument"
              label="Instrument preset"
              value={selected.instrument}
              options={instrumentOptions}
              disabled={busy || catalogLoading}
              onChange={setInstrument}
            />
          </div>

          <div class="editor-field">
            <label for="track-layout">Layout</label>
            <select id="track-layout" class="instrument-layout" disabled={busy || selected.instrument.isDrum}
              value={selected.instrument.layout ?? ''}
              onchange={(event) => setLayout(event.currentTarget.value)}>
              <option value="">Auto ({selectedLayout})</option>
              <option value="keyboard">Keyboard</option>
              <option value="tablature">Tablature</option>
              <option value="strings">Bowed strings</option>
              <option value="melodic">Melodic</option>
              <option value="mallet">Mallet</option>
            </select>
          </div>

          <button class="compact-control compact-mode-switch" onclick={() => editorMode = editorMode === 'simplified' ? 'score' : 'simplified'}>
            {editorMode === 'simplified' ? 'Scoresheet' : 'Simplified'}
          </button>
          <div class="segmented-controls editor-mode-switch" role="group" aria-label="Instrument editor mode">
            <button class:engaged={editorMode === 'simplified'} aria-pressed={editorMode === 'simplified'}
              onclick={() => editorMode = 'simplified'}>Simplified</button>
            <button class:engaged={editorMode === 'score'} aria-pressed={editorMode === 'score'}
              onclick={() => editorMode = 'score'}>Scoresheet</button>
          </div>

          <button disabled={busy || (selected.instrument.isDrum && Boolean(selected.instrument.bankId))}
            title={selected.instrument.isDrum && selected.instrument.bankId ? 'Built-in rhythms require a General MIDI drum kit' : 'Generate notes for the selected instrument at the playback marker'}
            onclick={() => harmonyOpen = true}>{selected.instrument.isDrum ? 'Rhythm' : 'Chords'}</button>

          {#if selection.length || clipboard}
            <button class="desktop-note-actions" disabled={busy} onclick={showNoteActions}>Actions{selection.length ? ` (${selection.length})` : ''}</button>
          {/if}

          <div class="editor-zoom">
            {#if editorMode === 'score'}
              <ZoomControls label="scoresheet" zoom={preferences.scoreZoom}
                minimum={MIN_SCORE_ZOOM} onZoom={zoomScore} fitPage={true} />
            {:else}
              <ZoomControls label="editor" zoom={preferences.zoom}
                minimum={MIN_EDITOR_ZOOM} onZoom={zoomEditor} />
            {/if}
          </div>
        </div>

        {#if compositionNotice}
          <div class="editor-help" role="status">{compositionNotice}</div>
        {/if}

        {#if editorMode === 'simplified'}
          <GridEditor
            tool={editorTool}
            zoom={preferences.zoom}
            onZoom={zoomEditor}
            resetVersion={rewindVersion}
            track={selected}
            totalTicks={editorTicks}
            measureTicks={barTicks(project)}
            playhead={editorPlayhead}
            disabled={busy}
            {selection}
            onSeek={seek}
            seekDisabled={transportLocked}
            onSelection={setSelection}
            onChange={changeNotes}
            onEditSelection={changeSelectedNotes}
            onPreview={preview}
            onContext={showNoteActions}
          />
        {:else}
          {#key selected.id + patchId(selected.instrument)}
            <ScoreEditor
              tool={editorTool}
              zoom={preferences.scoreZoom}
              onZoom={zoomScore}
              resetVersion={rewindVersion}
              track={selected}
              projectName={project.name}
              totalTicks={editorTicks}
              measureTicks={barTicks(project)}
              meter={project.timeSignature}
              signature={project.keySignature ?? 'C'}
              playhead={editorPlayhead}
              disabled={busy}
              {selection}
              onSeek={seek}
              seekDisabled={transportLocked}
              onSelection={setSelection}
              onSignature={(keySignature) => commit({ ...project, keySignature })}
              onChange={changeNotes}
              onEditSelection={changeSelectedNotes}
              onPreview={preview}
              onContext={showNoteActions}
            />
          {/key}
        {/if}
      {/if}
    </main>

    <PanelResize label="Sound panel" width={preferences.soundWidth} reverse
      onResize={(soundWidth) => changePreferences({ ...preferences, soundWidth })} />

    <aside class="sound" class:compact-open={compactPanel === 'sound'}>
      <button class="compact-control" onclick={() => compactPanel = null}>Close sound</button>
      <SoundPanel
        settings={selected.sound}
        disabled={transportLocked}
        repetitionDisabled={busy}
        onPreview={(sound) => engine?.setTrackSound(selected.id, sound)}
        onChange={changeSound}
      />
    </aside>
  </div>

  <footer>
    <div class="footer-status">
      <span>Local project</span>
      <span aria-hidden="true">·</span>
      <button
        class="quiet demo"
        onclick={() => void loadDemo()}
        disabled={busy || catalogLoading || recoveryBusy}
      >
        Load demo
      </button>

      <span class="status">
        {exporting
          ? `Exporting WAV · ${Math.round(exportProgress * 100)}%`
          : libraryBusy
          ? 'Updating library…'
          : starting
          ? 'Preparing channels…'
          : playing
            ? 'Playing'
            : ready
              ? `${presets.length} instruments ready`
              : catalogLoading
                ? 'Loading instrument catalog…'
                : `${presets.length} instruments · Audio disabled`}
      </span>
    </div>
    {#if busy}<span>Note editing locked</span>{/if}
  </footer>
</div>

{#if fileDragActive && !scoreImportOpen && !commandReferenceOpen && !harmonyOpen && !theoryOpen && !noteActionsOpen && !busy && !catalogLoading}
  <div class="workspace-file-drop" aria-hidden="true">
    <div>
      <strong>Drop a score to import</strong>
      <small>MIDI, MusicXML, MXL, PDF or image</small>
    </div>
  </div>
{/if}

{#if scoreImportOpen}
  <ScoreImport
    {project}
    {selected}
    {presets}
    options={instrumentOptions}
    marker={Math.round(positionTick)}
    {droppedScore}
    draggingFile={fileDragActive}
    onClose={closeScoreImport}
    onImport={commitScoreImport}
  />
{/if}


{#if commandReferenceOpen}
  <CommandReference onClose={() => commandReferenceOpen = false} />
{/if}

{#if harmonyOpen}
  <HarmonyPanel instrument={selected.instrument} meter={project.timeSignature}
    marker={Math.round(positionTick)} maxTicks={MAX_PROJECT_BARS * barTicks(project)}
    onInsert={insertHarmony} onClose={() => harmonyOpen = false} />
{/if}

{#if theoryOpen}
  <TheoryReference onClose={() => theoryOpen = false} />
{/if}

{#if noteActionsOpen}
  <NoteActions notes={selectedNotes} marker={positionTick} canPaste={Boolean(clipboard)}
    onCopy={copySelection} onCut={cutSelection} onPaste={() => clipboard && pastePattern(clipboard)}
    onDuplicate={duplicateSelection} onSplit={splitNotes} onDelete={deleteSelection}
    onClear={() => setSelection([])} onAll={selectAll} onVelocity={changeSelectedVelocity}
    onClose={() => noteActionsOpen = false} />
{/if}
