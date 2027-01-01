<script lang="ts">
  import HumanizePanel from './components/HumanizePanel.svelte';
  import InterpretationPanel from './components/Interpretation.svelte';
  import { newComposition, newPart, newInstrument, withInterpretation, automaticVoice, activeInterpretation } from './core/intelligence';
  import { profileFor } from './core/instrument-profile';
  import { warmPhraseInBatches, immediateDecision, phraseAvailable } from './core/phrase-performance';
  import { applyPhraseDecision } from './core/phrase-decisions';
  import { soundFontId } from './core/soundfont';
  import { analyzeInstrument, type InstrumentDevice } from './audio/instrument-analysis';
  import instrumentWorker from './audio/instrument-worker.ts?worker&url';
  import { colour } from './audio/reference';
  import ActionIcon from './components/ActionIcon.svelte';
  import type { RecordingSpace } from './core/space';
  import { stagePositions } from './core/stage';
  import { withSustained, type Sustained } from './core/sustained';
  import { familyOf, activeImpact, activeSustained, beginStrings, changeFamily, changeLayout, fingeringPatch, withImpact, highQualityRender } from './core/modelling';
  import type { StruckSettings } from './core/struck';
  import type { Articulation, ArticulationSettings } from './core/articulation';
  import { applyRealism, applySuggested, type PresetId } from './core/realism-presets';
  import { MAX_VOLUME, hasEffects, type MixEffects } from './core/mix';
  import { formatNumber, readDisplayedNumber, readInteger, gainLabel } from './ui/numbers';
  import { auditionProject, type ReferenceRecording } from './audio/reference';
  import { canApplySoundHistory } from './ui/sound-history';
  import { onMount, onDestroy, tick, untrack } from 'svelte';
  import { MAX_AUTOMATION_POINTS, soundControlParameters, baseValue, sortedPoints, type AutomationPoint } from './core/automation';
  import GridDivisions from './components/GridDivisions.svelte';
  import SlapPreview from './components/SlapPreview.svelte';
  import { rememberEntryEdits } from './core/project';
  import AutoPerformancePanel from './components/AutoPerformancePanel.svelte';
  import PlaybackSound from './components/PlaybackSound.svelte';
  import type { PlaybackSound as ListeningSound } from './audio/soundfont-comparison';
  import EnhancementPanel from './components/EnhancementPanel.svelte';
  import { changedRun, createBassInterpreter } from './core/auto-performance';
  import { unchangedGesture } from './core/kept-gesture';
  import SelectionArticulation from './components/SelectionArticulation.svelte';
  import type { NoteReview } from './ui/note-review';
  import SelectionVelocity from './components/SelectionVelocity.svelte';
  import MobileSettings, { type SettingsCategory } from './components/MobileSettings.svelte';
  import { DURATIONS } from './core/notation/measure';
  import { KEY_SIGNATURES, pitchFromSpelling, spellPitch, spellingAtStep, staffStep, type Accidental, type Clef } from './core/notation/pitch';
  import { watchOfflineUpdates, activateOfflineUpdate, type OfflineUpdate } from './storage/offline';
  import VoiceRecorder from './components/VoiceRecorder.svelte';
  import { checkMedia, importAudioFiles, openProjectFile, restoreAudio, storeAudio } from './storage/audio-project';
  import { audioEnd, clipCount, makeAudioTrack, updateAudio, type AudioSelection } from './core/audio-clips';
  import { voiceTime, voiceWav, type VoiceTake } from './audio/voice';
  import { AudioEngine } from './audio/engine';
  import { listeningProject, type ListeningMode } from './audio/plan';
  import demoXml from '../examples/import-demo.musicxml?raw';
  import { catalogOptions, type CatalogBank } from './core/catalog';
  import { inspectImportedBank, loadDefaultCatalog } from './storage/catalog';
  import InstrumentPicker from './components/InstrumentPicker.svelte';
  import { instrumentGlyph } from './ui/branding';
  import {
    barTicks,
    barBoundaries,
    barsForTicks,
    measureAt,
    ticksForBars,
    setMeterAtBar,
    type Meter,
    clamp,
    copyPatch,
    createProject,
    defaultSound,
    duplicateTrack,
    demoProject,
    gm,
    makeTrack,
    MAX_PROJECT_BARS,
    MIN_BPM,
    MAX_BPM,
    MAX_TRACK_SECTIONS,
    MAX_AUDIO_CLIPS, type AudioTrack,
    patchId,
    PPQ,
    songTicks,
    updateTrack,
    type Patch,
    type Project,
    type Track,
    type Note,
    type SoundSettings,
    type ArrangementSection,
    type Pattern,
    type EditorLayout
  } from './core/project';
  import { loadLocal, saveLocal, downloadProject } from './storage/projects';
  import GridEditor from './editors/GridEditor.svelte';
  import PerformanceEditor from './editors/PerformanceEditor.svelte';
  import { mergeRecordedAutomation, type Take } from './core/performance';
  import ScoreEditor from './editors/score/ScoreEditor.svelte';
  import Soundboard from './components/Soundboard.svelte';
  import ArrangementEditor from './components/ArrangementEditor.svelte';
  import { reconcileSections, sectionsForTrack, TRACK_DRAG_TYPE } from './core/arrangement';
  import { renderTrackSections, sectionAutomation, sectionSound, sectionSourceStart } from './core/arrangement-render';
  import { moveTrack, reorderTrack, trackDropIndex, TRACK_REORDER_TYPE } from './core/track-order';
  import { arrangementToSource, sourceToArrangement, sourceLoopRegions, sourceLoopToArrangement } from './core/source-navigation';
  import { barsForDuration, fitArrangement, formatDuration, parseDuration, trackEditorBars } from './core/duration';
  import ZoomControls from './components/ZoomControls.svelte';
  import {
    MIN_EDITOR_ZOOM, MIN_SCORE_ZOOM, workspaceShortcut, type EditorTool
  } from './core/timeline';
  import { TempoMap, setTempoAt, moveTempo } from './core/tempo';
  import { exportMidi } from './export/midi';
  import { exportMusicXml } from './export/musicxml';
  import { downloadFile } from './export/download';
  import InstrumentLibrary from './components/InstrumentLibrary.svelte';
  import {
    adjustNotes,
    canCloseNoteGaps,
    capturePattern,
    duplicateNotes,
    pasteAtMarker,
    placeCopies,
    resolveNoteEdits,
    resolveSelectedNoteEdits,
    splitSelectedNotes,
    type CopyPlacement,
    type NoteAdjustment
  } from './core/composition';
  import { ghostTracks, layoutFor, retainedBassFingering, rowsFor } from './core/instruments';
  import { readSoundFont, checkSoundFontCapacity, downloadMuseScoreGeneral, MUSESCORE_GENERAL, isSoundFontFilename, type SoundFontFile } from './core/soundfont';
  import { analyzeBank } from './audio/preset-search';
  import { calibration } from './audio/preset-profile';
  import { clearProfiles } from './storage/preset-cache';
  import { clearEnhancementCache } from './audio/layer-analysis';
  import { noteName } from './core/instruments';
  import { loadSoundFonts, saveSoundFont, deleteSoundFont } from './storage/library';
  import { DEFAULT_PREFERENCES, normalizePreferences, type Preferences } from './core/preferences';
  import { loadPreferences, savePreferences } from './storage/preferences';
  import { BACKUP_INTERVAL_MS, createBackup, restoreBackup, type Backup } from './core/recovery';
  import { listBackups, writeBackup } from './storage/recovery';
  import PanelResize from './components/PanelResize.svelte';
  import ViewSettings from './components/ViewSettings.svelte';
  import RecoveryPanel from './components/RecoveryPanel.svelte';
  import AudioHealth from './components/AudioHealth.svelte';
  import { audioDeadline, type AudioMode, type DeviceEvent } from './audio/audio-readiness';
  import { fetchAudioAsset } from './storage/audio-assets';
  import OfflinePanel from './components/OfflinePanel.svelte';
  import Reevaluate from './components/Reevaluate.svelte';
  import BalancePanel from './components/BalancePanel.svelte';
  import { applicable, performedNote } from './core/reconstruction';
  import ScoreImport from './components/ScoreImport.svelte';
  import CommandReference from './components/CommandReference.svelte';
  import About from './components/About.svelte';
  import TheoryReference from './components/TheoryReference.svelte';
  import NoteActions from './components/NoteActions.svelte';
  import ContextMenu from './components/ContextMenu.svelte';
  import { isTouchContext, type ContextPoint, type TimelineContext, type ContextAction } from './ui/context-menu';
  import HarmonyPanel from './components/HarmonyPanel.svelte';
  import { placeHarmonyParts, type HarmonyPart } from './core/harmony';
  import { attachFileDrop } from './ui/file-drop';
  import { WorkspaceViews } from './ui/workspace-views';
  import { attachTransportKeys } from './ui/transport-keys';
  import { playheadTick, shouldRefreshPlayhead } from './ui/playback-refresh';
  import { COMPACT_WORKSPACE_QUERY, TABLET_SIDEBAR_QUERY } from './ui/adaptive-layout';
  import { selectScoreFile } from './import/score-file';
  import type { ScorePlacement } from './core/import/placement';
  import ToastNotice from './components/ToastNotice.svelte';
  import { makeNotice, quietNotices, type Notice, type NoticeTone } from './ui/notifications';

  // The project owns source notes and non-destructive arrangement placements.
  const initialProject = newComposition(createProject());
  const colors = ['#c4de86', '#db86ce', '#d6b87b', '#8cb4d8', '#df9d87', '#8dc8bc'];
  const unplacedSourceNotice = 'This source position is not placed in the arrangement.';

  let project = $state.raw<Project>(initialProject);
  let past = $state.raw<Project[]>([]);
  let future = $state.raw<Project[]>([]);

  let preferences = $state.raw<Preferences>({ ...DEFAULT_PREFERENCES });
  let preferencesLoaded = $state(false);
  let views = $state.raw(new WorkspaceViews());
  let arrangementView = $derived(views.get('arrangement'));
  let backups = $state.raw<Backup[]>([]);
  let recoveryBusy = $state(false);

  let workspaceView = $state<'arrangement' | 'editor'>('arrangement');
  let editorMode = $state<'simplified' | 'score'>('simplified');
  let editorTool = $state<EditorTool>('edit');
  let compact = $state(false);
  let tablet = $state(false);
  let tabletSidebarOpen = $state(true);
  let showSidebar = $derived(!compact || (tablet && tabletSidebarOpen));
  let mobileSettingsOpen = $state(false);
  let mobileCategory = $state<SettingsCategory | null>(null);
  let arrangementActionsOpen = $state(false);
  let arrangementDrag = $state(false);

  // Desktop controls and the mobile settings dialog edit the same defaults.
  let gridStep = $state(PPQ / 4);
  let gridLength = $state(PPQ);
  let gridFret = $state(0);
  let scoreLength = $state(PPQ);
  let scoreAccidental = $state<Accidental>('');
  let scoreDrumKey = $state(36);
  let scoreClef = $state<Clef | 'auto'>('auto');
  let harmonyOpen = $state(false);

  let loop = $state(false);
  let metronome = $state(false);
  let requestedLoopStart = $state(0);
  let requestedLoopEnd = $state<number | null>(null);

  // The transport always uses arrangement time. Editing uses source time,
  // which may have several placements or no current placement at all.
  let positionTick = $state(0);
  let sourceCursorTick = $state(0);
  let preferredSourceSectionId = $state<string | null>(null);
  let sourceSeekPending = $state(false);
  let playing = $state(false);
  let replaying = $state(false);
  let replayHint = $state.raw<{track: Track; run: NonNullable<ReturnType<typeof changedRun>>}>();
  let rewindVersion = $state(0);

  let interpretationPanel = $state<InterpretationPanel>();
  let enhancementPanel = $state<EnhancementPanel>();
  let slapPanel = $state<SlapPreview>();
  let slapPending = $state(false);
  let selectedId = $state(initialProject.tracks[0].id);
  let selected = $derived(project.tracks.find(track => track.id === selectedId) ?? project.tracks[0]);
  const interpreter = createBassInterpreter();
  const autoDecisions = $derived(selected.autoPerformance?.enabled && familyOf(selected)==='bass'
    ? interpreter.interpret(selected,project) : undefined);
  // Temporary audition and reference settings never enter Project or history.
  let ghostIds = $state.raw<Set<string>>(new Set());
  let listeningMode = $state<ListeningMode>('all');
  // Listening is temporary. Do not write the monitor choice to history or the score.
  let playbackSound = $state<ListeningSound>('tuned');
  let ghosts = $derived(ghostTracks(project.tracks, selected, ghostIds).map(track => ({
    track, color: colors[project.tracks.indexOf(track) % colors.length]
  })));
  let totalTicks = $derived(songTicks(project));
  let editorBars = $derived(trackEditorBars(project, selected));
  let editorTicks = $derived(ticksForBars(project, editorBars));
  // Reference notes may extend the visible grid without changing the saved
  // instrument length or the duration field in its settings.
  let gridTicks = $derived(Math.max(editorTicks, ...ghosts.map(reference => {
    const end = reference.track.notes.reduce((last, note) => Math.max(last, note.start + note.duration), 0);
    return ticksForBars(project, barsForTicks(project, end));
  })));
  let workingTicks = $derived(editorMode === 'simplified' ? gridTicks : editorTicks);
  let tempo = $derived(new TempoMap(project));
  let playingSource = $derived(arrangementToSource(selected, positionTick, totalTicks));
  let trackTime = $derived(listeningMode === 'track');
  let editorPlayhead = $derived(!trackTime && positionTick <= workingTicks ? positionTick :
    playing ? playingSource?.sourceTick ?? null : sourceCursorTick <= workingTicks ? sourceCursorTick : null);
  let draggedTrackId = $state('');
  let reorderSourceId = $state('');
  let reorderTarget = $state.raw<{ id: string; edge: 'before' | 'after' } | null>(null);
  let arrangementSectionId = $state<string | null>(null);
  let soundSectionId = $state<string | null>(null);
  let soundSections = $derived(sectionsForTrack(selected, barTicks(project), totalTicks, barBoundaries(project, project.bars)));
  let soundSection = $derived(soundSections.find(section => section.id === soundSectionId));
  let soundboardTrack = $derived(soundSection ? {
    ...selected, sound: sectionSound(selected, soundSection), automation: sectionAutomation(selected, soundSection)
  } : selected);
  let soundboardProject = $derived({ ...project, bars: editorBars });
  let soundboardMarker = $derived(soundSection
    ? playing
      ? sectionSourceStart(soundSection) + clamp(positionTick - soundSection.start, 0, soundSection.duration)
      : clamp(sourceCursorTick, sectionSourceStart(soundSection), sectionSourceStart(soundSection) + soundSection.duration)
    : playing ? playingSource?.sourceTick ?? sourceCursorTick : sourceCursorTick);
  let markerMeasure = $derived(measureAt(project, Math.min(positionTick, Math.max(0, totalTicks - 1))));
  // Keep the select and its options stable for every tick in the bar.
  // Only update native options when the time signature actually changes.
  let markerBar = $derived(markerMeasure.bar);
  let markerSignature = $derived(markerMeasure.meter.join('/'));
  let meterOptions = $derived([...new Set(['2/4', '3/4', '4/4', '5/4', '7/4', '3/8',
    '5/8', '6/8', '7/8', '9/8', '12/8', markerSignature])]);
  let sourceMarkerMeasure = $derived(measureAt(project, Math.min(sourceCursorTick, Math.max(0, workingTicks - 1))));
  let gridBoundaries = $derived(barBoundaries(project, barsForTicks(project, gridTicks)));
  let scoreBoundaries = $derived(barBoundaries(project, editorBars));
  let loopEnd = $derived(clamp(requestedLoopEnd ?? totalTicks, 1, totalTicks));
  let loopStart = $derived(clamp(requestedLoopStart, 0, Math.max(0, loopEnd - 1)));
  let editorLoopRegions = $derived(trackTime ? sourceLoopRegions(selected, loopStart, loopEnd, totalTicks) : [{ start: loopStart, end: loopEnd }]);

  let selectionIds = $state.raw<string[]>([]);
  let selectionTrack = $state('');
  let selection = $derived(selectionTrack === selected.id ? selectionIds : []);
  let selectedNotes = $derived.by(() => {
    const ids = new Set(selection);

    return selected.notes.filter(note => ids.has(note.id));
  });

  let clipboard = $state.raw<Pattern | null>(null);

  let toastNotice = $state.raw<Notice | null>(null);
  let toastSequence = 0;
  let scoreImportOpen = $state(false);
  let rebuild=$state.raw<{label:string;ids?:ReadonlyMap<string,ReadonlySet<string>>}>();
  let human=$state.raw<{label:string;ids?:ReadonlyMap<string,ReadonlySet<string>>}>();
  function openHumanize(label='Instrument',ids?:ReadonlyMap<string,ReadonlySet<string>>){
    if(busy||catalogLoading)return;
    closeNoteActions();
    closeMobileSettings();
    arrangementActionsOpen=false;
    engine?.stopPreview();
    human={label,ids};
  }
  let balanceTab=$state<'mix'|'presets'>();
  function openRebuild(label='Instrument',ids?:ReadonlyMap<string,ReadonlySet<string>>){
    if(busy)return;
    closeMobileSettings();
    closeNoteActions();
    arrangementActionsOpen=false;
    engine?.stopPreview();
    rebuild={label,ids};
  }
  function reevaluateSelected(){
    openHumanize('Selected notes',new Map([[selected.id,new Set(selection)]]));
  }
  function openBalance(tab:'mix'|'presets'){
    if(busy)return;
    closeMobileSettings();
    arrangementActionsOpen=false;
    engine?.stopPreview();
    balanceTab=tab;
  }
  function applyReviewed(next:Project){
    engine?.stopPreview();
    let applied=0,restored=0;
    if(rebuild||human)for(const track of next.tracks){
      const previous=project.tracks.find(t=>t.id===track.id);
      if(!previous||previous.notes===track.notes)continue;
      const before=new Map(previous.notes.map(n=>[n.id,n.rebuilt]));
      for(const n of track.notes) {
        const old=before.get(n.id);
        if(n.rebuilt&&n.rebuilt!==old)applied++;
        else if(old&&!n.rebuilt)restored++;
      }
    }
    if(!commit(next,false,false,!!rebuild||!!human))return false;
    const changed=applied||restored;
    notify(changed?(applied?'Performance applied to ':'Restored ')+changed+(changed===1?' note':' notes')+
      ' · Undo to reverse this change.':'Changes applied · Undo to reverse this change.','hint');
    return true;
  }
  let commandReferenceOpen = $state(false);
  let aboutOpen = $state(false);
  let theoryOpen = $state(false);
  let noteActionsOpen = $state(false);
  let noteContext = $state.raw<TimelineContext | null>(null);
  let trackContext = $state.raw<{ trackId: string; point: ContextPoint } | null>(null);
  let soundboardOpen = $state(false);
  // Share one reference across instruments and panel mounts for this page only.
  // Keep the decoded buffer outside project history, autosave and exports.
  let reference = $state.raw<ReferenceRecording>();
  let performanceOpen = $state(false);
  // Playing-keyboard octave belongs to the session, not the instrument dialog.
  let performanceOctave = $state(4);
  // Shared piano-roll pitch remains stable across instrument and patch changes;
  // horizontal timeline positions remain individually remembered per track.
  let lastPianoRollPitch = $state<number | undefined>(undefined);
  let performanceMarker = $state(0);
  let performanceArrangementMarker = $state<number | null>(0);
  let fileDragActive = $state(false);
  let droppedScore = $state.raw<File[] | null>(null);

  let banks = $state.raw<CatalogBank[]>([]);
  let catalogLoading = $state(true);
  let bundledBytes=$state.raw<Blob>();
  let catalogDigest=$state('');
  let enhancing=$state(false);
  const libraryFiles = new Map<string, SoundFontFile>();
  let libraryBusy = $state(false);
  let referencedBanks = $derived(project.tracks.flatMap(track =>
    track.instrument.bankId ? [track.instrument.bankId] : []));
  let selectedLayout = $derived(layoutFor(selected.instrument));
  let viewKey = $derived(`${selected.id}:${patchId(selected.instrument)}:${selectedLayout}:${selected.instrument.tuning?.join(',') ?? ''}`);
  let gridView = $derived(views.get(`grid:${viewKey}`, preferences.zoom));
  let scoreView = $derived(views.get(`score:${viewKey}`, preferences.scoreZoom));
  let gridZoom = $derived.by(() => {
    const fallback = preferences.zoom;
    return gridView.zoom ?? fallback;
  });
  let scoreZoom = $derived.by(() => {
    const fallback = preferences.scoreZoom;
    return scoreView.zoom ?? fallback;
  });

  let presets = $derived(banks.flatMap(bank => bank.presets));
  let instrumentOptions = $derived(catalogOptions(banks));
  let engine = $state.raw<AudioEngine | undefined>(undefined);

  let masterPreview = $state<number | undefined>();
  let masterDisplay = $derived(masterPreview ?? project.masterVolume);
  let masterLevel = $derived(project.masterVolume);
  let mixSettings = $derived(project.mixEffects);

  // History, project replacement, autosave restoration and engine startup.
  $effect(() => engine?.setMaster(masterLevel));
  $effect(() => engine?.setEffects(mixSettings));

  let ready = $state(false);
  let loading = $state(false);
  let starting = $state(false);
  let loaded = $state(false);
  let storageError = $state('');
  let autosaveStatus = $state<'pending' | 'saved' | 'failed'>('pending');
  let noteCount = $derived(project.tracks.reduce((count, track) => count + track.notes.length, 0));
  let error = $state('');
  let highQuality = $state(false);
  let alignExport = $state<boolean|undefined>();
  const alignedWav=$derived(alignExport??project.tracks.some(t=>!!t.intelligence));
  let exporting = $state(false);
  let offlineRender = $state(false);
  let includeProject = $state(false);
  let bakePerformance = $state(false);
  let audioInput: HTMLInputElement;
  let audioSelection = $state.raw<AudioSelection | null>(null);
  let audioBusy = $state(false);
  const uncached = new Set<string>();
  let recorderOpen = $state(false);
  let voiceTake = $state.raw<VoiceTake | undefined>();
  let vocalRegion = $derived.by(() => {
    if (!voiceTake?.enabled) return;
    const time = voiceTime(project, voiceTake);
    return { start: clamp(tempo.tickAt(time), 0, totalTicks),
      end: clamp(tempo.tickAt(time + voiceTake.buffer.duration), 0, totalTicks) };
  });

  function saveFile() {
    try { downloadProject(project); }
    catch (cause) { error = 'Save failed · ' + message(cause); }
  }

  function requireCached(snapshot: Project) {
    if (snapshot.audioTracks?.some(t => uncached.has(t.id)))
      throw Error('Audio storage is unavailable or full. Use Save for a portable .schreger file.');
  }

  async function cacheTracks(tracks: AudioTrack[]) {
    try { await storeAudio(tracks); }
    catch { for (const t of tracks) uncached.add(t.id); }
  }

  function focusAudio(track: AudioTrack) {
    closeMobileSettings();
    if (workspaceView !== 'arrangement') switchWorkspace('arrangement');
    const first = track.clips[0];
    audioSelection = { trackId: track.id, clipId: first.id };
    if (!playing) seek(first.tick);
    void tick().then(() => {
      const row = Array.from(document.querySelectorAll<HTMLElement>('[data-audio-row]'))
        .find(node => node.dataset.audioRow === track.id);
      row?.querySelector('.audio-clip')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
  }

  function editAudioTrack(id: string, next: AudioTrack | null) {
    if (busy) return false;
    const updated = updateAudio(project, id, next);
    if (!commit(updated)) return false;
    if (audioSelection?.trackId === id && !next?.clips.some(c => c.id === audioSelection?.clipId))
      audioSelection = next?.clips.length ? { trackId:id, clipId:next.clips[0].id } : null;
    return true;
  }

  async function appendAudio(getTracks: () => Promise<AudioTrack[]>) {
    if (busy) throw Error('Pause playback before adding audio.');
    const previous = project;
    audioBusy = true;
    let tracks: AudioTrack[];
    try {
      tracks = await getTracks();
      const all = [...previous.audioTracks ?? [], ...tracks];
      checkMedia(all);
      if (clipCount(previous) + tracks.length > MAX_AUDIO_CLIPS) throw Error('Audio clip limit reached.');
      fitArrangement({ ...previous, audioTracks: all });
      await cacheTracks(tracks);
    } finally { audioBusy = false; }
    if (destroyed || previous !== project || !tracks.length) throw Error('The active project changed. Please add the recording again.');
    if (!commit({ ...previous, audioTracks: [...previous.audioTracks ?? [], ...tracks] }))
      throw Error(error || 'Cannot add audio.');
    changeListeningMode('all');
    focusAudio(tracks[0]);
  }

  async function addVoice(take: VoiceTake) {
    const start = voiceTime(project, take);
    const media = { buffer: take.buffer, blob: voiceWav(take.buffer) };
    const track = makeAudioTrack(media, 'Voice ' + (1 + (project.audioTracks?.length ?? 0)), tempo.tickAt(start), take.volume);
    if (start < 0) {
      const clip = track.clips[0];
      if (clip.length + start < .01) throw Error('Adjust timing so the take begins inside the arrangement.');
      clip.offset = -start;
      clip.length += start;
    }
    await appendAudio(async () => [track]);
    voiceTake = undefined;
    recorderOpen = false;
  }

  async function importAudio(files: File[], at = positionTick) {
    if (!files.length || busy) return;
    closeMobileSettings();
    const marker = at >= totalTicks ? 0 : Math.round(at);
    try { await appendAudio(() => importAudioFiles(project, files, marker)); }
    catch (cause) { error = 'Audio import failed · ' + message(cause); }
  }

  function openVoice() {
    if (busy) return;
    closeMobileSettings();
    recorderOpen = true;
  }
  let offlineUpdate = $state.raw<OfflineUpdate | undefined>(undefined);
  let applyingUpdate = $state(false);
  let updateError = $state('');
  let updatedNoticeDismissed = $state(false);
  let exportProgress = $state(0);
  let exportCancelling = $state(false);
  let exportAbort: AbortController | undefined;
  let transportLocked = $derived(replaying || audioBusy || starting || libraryBusy || loading || exporting || applyingUpdate);
  let busy = $derived(playing || transportLocked);

  let elapsed = $derived(tempo.secondsAt(positionTick));
  let clockTenths = $derived(Math.floor(elapsed * 10));
  let showPause = $derived(playing && (loop || positionTick < totalTicks));
  let frame = 0;
  let lastFrameRefresh = -Infinity;
  let destroyed = false;
  let fileInput: HTMLInputElement;

  const showNotice = quietNotices();
  function notify(text: string, tone: NoticeTone = 'hint') {
    if (!showNotice(text, tone, performance.now())) return;
    if (tone === 'warning' && untrack(() => toastNotice?.tone) === 'error') return;
    // Never bury a failed autosave or missing library behind ordinary tips.
    if (untrack(() => toastNotice?.tone) === 'storage' && (tone === 'hint' || tone === 'warning'))
      return;

    const notice = makeNotice(++toastSequence, text, tone);
    if (notice) toastNotice = notice;
  }

  function dismissNotice(id: number) {
    const notice = toastNotice;
    if (!notice || notice.id !== id) return;

    toastNotice = null;
    if (notice.tone === 'error' && error === notice.text) error = '';
    if (notice.tone === 'storage' && storageError === notice.text) storageError = '';

    // If a second error temporarily obscures an actionable storage warning,
    // restore it after that error has been read or dismissed.
    if (notice.tone !== 'storage' && storageError)
      notify(storageError, 'storage');
  }


  function commit(next: Project, allowLive = false, replacing = false, previewApproval = false) {
    if (transportLocked || (playing && !allowLive))
      return false;

    if (next.tracks.reduce((sum, track) => sum + track.notes.length, 0) > 20000) {
      error = "Project note limit reached (20,000).";

      return false;
    }

    if (next.tracks.reduce((sum, track) => sum + (track.automation?.length ?? 0) + (track.sections ?? []).reduce((count, section) => count + (section.automation?.length ?? 0), 0), 0) > MAX_AUTOMATION_POINTS) {
      error = 'Project automation point limit reached (20,000).';
      return false;
    }

    // Reconcile only changed note lists; pure sound or transport changes
    // must not generate new section IDs or alter the arrangement.
    const tracks = next.tracks.map(track => {
      const previous = project.tracks.find(candidate => candidate.id === track.id);

      if (previous && !replacing) track = rememberEntryEdits(previous, track, previewApproval);

      // Editing an acceptance breaks its provenance. Undo restores the
      // previous note intact. Holds can temporarily block it without edits.
      if (track.notes !== previous?.notes && track.notes.some(n => n.autoKept && !unchangedGesture(n))) {
        track = { ...track, notes: track.notes.map(note => {
          if (!note.autoKept || unchangedGesture(note)) return note;
          const edited = { ...note };
          delete edited.autoKept;
          return edited;
        }) };
      }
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


    past = [...past.slice(-99), project];
    future = [];
    if (fitted.space) fitted={...fitted,space:stagePositions(fitted,fitted.space)};
    project = fitted;
    clampNavigation();
    loaded = true;

    return true;
  }

  function changeTrack(id: string, update: (track: Track) => Track) {
    return commit(updateTrack(project, id, update));
  }

  function moveHistory(direction: 'undo' | 'redo', allowLive = false) {
    if (transportLocked || (playing && !allowLive) || !(direction === 'undo' ? past.length : future.length))
      return;


    if (direction === 'undo') {
      future = [project, ...future];
      project = past[past.length - 1];
      past = past.slice(0, -1);
    } else {
      past = [...past, project];
      project = future[0];
      future = future.slice(1);
    }

    clampNavigation();
    if (audioSelection && !project.audioTracks?.some(t => t.id === audioSelection?.trackId && t.clips.some(c => c.id === audioSelection?.clipId)))
      audioSelection = null;
    // Keep the Soundboard focused on the same notes through undo and redo.
    // selectedNotes also drops IDs removed by a structural history entry.
    setSelection(soundboardOpen ? selectedNotes.map(note => note.id) : []);
  }

  function undo() {
    moveHistory('undo');
  }

  function redo() {
    moveHistory('redo');
  }

  function soundboardHistory(direction: 'undo' | 'redo') {
    if (transportLocked || !(direction === 'undo' ? past.length : future.length))
      return;

    const next = direction === 'undo' ? past[past.length - 1] : future[0];
    const live = playing && canApplySoundHistory(project, next);
    if (playing && !live)
      pause();

    moveHistory(direction, live);
    engine?.setSpace(project);

    engine?.setMaster(project.masterVolume);
    for (const track of project.tracks) {
      engine?.syncTrackSound(track);
      engine?.setArticulation(track.id, track.articulation);
      const impact = activeImpact(track);
      if (impact) engine?.setImpact(track.id, impact);
      engine?.setSustained(track.id,activeSustained(track));
    }
    engine?.setMonitorScope(selected, soundSection?.id);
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

    if (project !== previous || !commit(next,false,true))
      return false;

    slapPanel?.clear();
    views = new WorkspaceViews();
    ghostIds = new Set();
    listeningMode = 'all';
    playbackSound = 'tuned';
    audioSelection = null;
    if (voiceTake?.enabled) voiceTake = { ...voiceTake, enabled: false };
    selectTrack(next.tracks[0].id);
    setSelection([]);

    positionTick = 0;
    sourceCursorTick = 0;
    preferredSourceSectionId = null;
    sourceSeekPending = false;
    captureSourceCursor();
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
    if (!transportLocked) audioSelection = null;
    if (transportLocked || (id === selectedId && selectionTrack === id))
      return;

    if (selectedId !== id) {
      arrangementSectionId = null;
      soundSectionId = null;
      preferredSourceSectionId = null;
      sourceCursorTick = 0;
      sourceSeekPending = false;
    }

    selectedId = id;
    scoreClef = 'auto';
    selectionTrack = id;
    selectionIds = [];
    clampNavigation();
    captureSourceCursor();

    if (listeningMode !== 'all')
      restartListening();
  }

  function toggleGhost(id: string) {
    if (transportLocked)
      return;

    const next = new Set(ghostIds);

    if (next.has(id))
      next.delete(id);
    else
      next.add(id);

    ghostIds = next;

    if (listeningMode === 'ghosts' && id !== selected.id)
      restartListening();
    else if (!playing)
      clampNavigation();
  }

  function changeListeningMode(mode: ListeningMode) {
    if (transportLocked || mode === listeningMode)
      return;

    listeningMode = mode;
    sourceSeekPending = false;
    captureSourceCursor();
    restartListening();
  }

  function changePlaybackSound(sound:ListeningSound) {
    if (transportLocked || playbackSound === sound) return;
    if (!playing) engine?.stopPreview();
    playbackSound = sound;
    restartListening();
  }

  function restartListening() {
    if (!playing)
      return;

    // Rebuild only the playback snapshot at the current marker. The original
    // song, mute/solo settings and export plan are untouched. Held notes may
    // retrigger as they do after seeking; never jump back to the beginning.
    pause();

    if (positionTick < totalTicks)
      void play();
  }

  function openTrack(id: string, fromSection = false) {
    selectTrack(id);

    if (fromSection) {
      views.forgetPosition(`grid:${viewKey}`);
      views.forgetPosition(`score:${viewKey}`);
    }

    switchWorkspace('editor');
  }

  function openTrackSection(id: string, sourceTick: number, sectionId: string) {
    if (transportLocked)
      return;

    const resume = playing;
    if (resume)
      pause();

    openTrack(id, true);
    preferredSourceSectionId = sectionId;
    const placed = seekSource(sourceTick, true);

    if (resume && placed)
      void play();
  }

  function clampNavigation() {
    positionTick = clamp(positionTick, 0, totalTicks);
    sourceCursorTick = clamp(sourceCursorTick, 0, workingTicks);

    if (preferredSourceSectionId && selected.sections !== undefined &&
      !selected.sections.some(section => section.id === preferredSourceSectionId))
      preferredSourceSectionId = null;
  }

  function captureSourceCursor() {
    const location = arrangementToSource(selected, positionTick, totalTicks, true);

    if (location) {
      sourceCursorTick = location.sourceTick;
      preferredSourceSectionId = location.sectionId;
    } else if (!trackTime) {
      sourceCursorTick = clamp(positionTick, 0, workingTicks);
      preferredSourceSectionId = null;
    }
  }

  function switchWorkspace(view: 'arrangement' | 'editor') {
    if (view === 'editor' && workspaceView !== view)
      captureSourceCursor();

    if (view === 'arrangement')
      sourceSeekPending = false;

    workspaceView = view;
    arrangementDrag = false;
    editorTool = 'edit';
    arrangementActionsOpen = false;
    noteActionsOpen = false;
    noteContext = null;
    trackContext = null;
    clampNavigation();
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

  function finishTrackReorder() {
    reorderSourceId = '';
    reorderTarget = null;
  }

  function beginTrackReorder(event: DragEvent, id: string) {
    if (compact || busy || !event.dataTransfer) {
      event.preventDefault();

      return;
    }

    trackContext = null;
    reorderSourceId = id;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData(TRACK_REORDER_TYPE, id);
  }

  function trackReorderOver(event: DragEvent, id: string) {
    if (compact || busy || !reorderSourceId || !event.dataTransfer?.types.includes(TRACK_REORDER_TYPE))
      return;

    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';

    const row = event.currentTarget as HTMLElement;
    const bounds = row.getBoundingClientRect();
    reorderTarget = { id, edge: event.clientY < bounds.top + bounds.height / 2 ? 'before' : 'after' };

    const scroller = row.closest('.tracks-scroll');

    if (scroller) {
      const area = scroller.getBoundingClientRect();

      if (event.clientY < area.top + 32)
        scroller.scrollTop -= 12;

      if (event.clientY > area.bottom - 32)
        scroller.scrollTop += 12;
    }
  }

  function leaveTrackReorder(event: DragEvent, id: string) {
    const row = event.currentTarget as HTMLElement;

    if (reorderTarget?.id === id && !(event.relatedTarget instanceof Node && row.contains(event.relatedTarget)))
      reorderTarget = null;
  }

  function dropTrackReorder(event: DragEvent, id: string) {
    if (compact || busy || !reorderTarget || reorderTarget.id !== id ||
        event.dataTransfer?.getData(TRACK_REORDER_TYPE) !== reorderSourceId)
      return;

    event.preventDefault();

    const index = trackDropIndex(project.tracks, reorderSourceId, id, reorderTarget.edge);
    const tracks = index === null ? project.tracks : reorderTrack(project.tracks, reorderSourceId, index);
    finishTrackReorder();

    if (tracks !== project.tracks)
      commit({ ...project, tracks });
  }

  async function moveInstrument(id: string, direction: -1 | 1) {
    if (compact || busy)
      return;

    const focused = document.activeElement instanceof HTMLElement &&
      document.activeElement.matches('.track-reorder') && document.activeElement.dataset.trackId === id;
    const tracks = moveTrack(project.tracks, id, direction);

    if (tracks === project.tracks || !commit({ ...project, tracks }))
      return;

    if (focused) {
      await tick();
      const handle = Array.from(document.querySelectorAll<HTMLButtonElement>('.track-reorder'))
        .find(button => button.dataset.trackId === id);
      handle?.focus();
      handle?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }

  function openReorderActions(event: MouseEvent, trackId: string) {
    if (compact || busy)
      return;

    const bounds = (event.currentTarget as HTMLElement).getBoundingClientRect();
    trackContext = { trackId, point: { clientX: bounds.right, clientY: bounds.bottom } };
  }

  function changeArrangementTracks(changed: Track[]): boolean {
    const changes = new Map(changed.map(track => [track.id, track]));
    const tracks = project.tracks.map(track => changes.get(track.id) ?? track);

    return commit({ ...project, tracks });
  }

  function selectAll() {
    setSelection(selected.notes.map(note => note.id));
  }

  function showNoteActions(context?: TimelineContext) {
    if (busy)
      return;

    noteContext = context ?? null;
    noteActionsOpen = true;
  }

  function closeNoteActions() {
    noteActionsOpen = false;
    noteContext = null;
  }

  // Capture the clicked tick before closing the menu clears noteContext.
  function noteContextActions(at: number): ContextAction[] {
    return [
      ...(selection.length > 1 && familyOf(selected)==='bass'
        ? [{ label: 'Play as slap', disabled: busy, run: () => { closeNoteActions(); slapPanel?.open(); } }] : []),
      ...(selection.length > 1 ? [{ label: 'Close gaps (backward)', disabled: !canCloseNoteGaps(selectedNotes), run: () => { adjustSelection({ kind: 'close-gaps' }); } }] : []),
      { label:'Humanize',disabled:busy||!selectedNotes.length,run:reevaluateSelected },
      { label: 'Set indicator here', disabled: transportLocked, run: () => seekSource(at) },
      { label: 'Select all', shortcut: 'Ctrl+A', disabled: !selected.notes.length, run: selectAll },
      { label: 'Clear selection', disabled: !selectedNotes.length, run: () => setSelection([]) }
    ];
  }

  function splitNotes(at = sourceCursorTick) {
    if (busy || !selectedNotes.length)
      return;

    const notes = splitSelectedNotes(selected.notes, new Set(selection), Math.round(at));

    commitNotes(notes);
  }

  function adjustSelection(adjustment: NoteAdjustment): boolean {
    if (busy || !selectedNotes.length)
      return false;

    try {
      const result = adjustNotes(selected.notes, new Set(selection), fingeringPatch(selected),
        adjustment, tempo, workingTicks);

      if (result.changed && !changeTrack(selected.id, track => ({ ...track, notes: result.notes })))
        return false;

      if (result.blocked) notify(`${result.blocked} timing changes blocked to protect other notes`, 'warning');
      error = '';

      return true;
    } catch (cause) {
      error = message(cause);
      return false;
    }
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
      notify(summary, 'warning');

      return;
    }

    const changed = changeTrack(selected.id, track => ({
      ...track,
      notes: placement.notes
    }));

    if (changed) {
      setSelection(placement.inserted.map(note => note.id));

      if (placement.trimmedCopies || placement.skippedCopies) notify(summary, 'warning');
      error = '';
    }
  }

  function insertHarmony(parts: HarmonyPart[]): boolean {
    if (busy || !parts.length)
      return false;

    try {
      const result = placeHarmonyParts(project.tracks, parts, Math.round(sourceCursorTick), ticksForBars(project, MAX_PROJECT_BARS));
      const placements = [...result.placements.values()];
      const inserted = placements.reduce((sum, placement) => sum + placement.inserted.length, 0);
      const trimmed = placements.reduce((sum, placement) => sum + placement.trimmedCopies, 0);
      const skipped = placements.reduce((sum, placement) => sum + placement.skippedCopies, 0);
      const count = placements.filter(placement => placement.inserted.length > 0).length;

      if (inserted) {
        if (!commit({ ...project, tracks: result.tracks }))
          return false;

        setSelection(result.placements.get(selected.id)?.inserted.map(note => note.id) ?? []);
      }

      if (trimmed || skipped) notify(`${inserted} notes inserted across ${count} instruments${trimmed ? ` · ${trimmed} shortened` : ''}${skipped ? ` · ${skipped} blocked or too short` : ''}`, 'warning');
      error = '';

      return true;
    } catch (cause) {
      error = message(cause);
      return false;
    }
  }

  function pastePattern(pattern: Pattern, at = sourceCursorTick) {
    if (busy)
      return;

    try {
      const placement = pasteAtMarker(
        selected.notes,
        pattern,
        at,
        workingTicks,
        fingeringPatch(selected)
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
      const copies = duplicateNotes(selectedNotes, workingTicks, true);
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

  async function initializeCatalog() {
    const failures: string[] = [];

    try {
      const defaultBank = await audioDeadline(loadDefaultCatalog(import.meta.env.BASE_URL,bytes=>{
        if(destroyed)return;
        bundledBytes=bytes;
        void bytes.arrayBuffer().then(soundFontId).then(id=>{
          if(!destroyed)catalogDigest=id;
        }).catch(()=>{ /* The audio device will verify the bytes independently. */ });
      }),'Instrument catalog',60000);

      if (!destroyed)
        banks = [defaultBank];
    } catch (cause) {
      failures.push(`GeneralUser GS: ${message(cause)}`);
    }

    try {
      const files = await audioDeadline(loadSoundFonts(),'Saved SoundFont catalog',30000);

      for (const file of files) {
        if (destroyed)
          return;

        try {
          checkSoundFontCapacity(banks, file.data.size);
          const bank = await audioDeadline(inspectImportedBank(file),'Saved SoundFont analysis',45000);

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
        await activeEngine.importSoundFont(file,project);
      } catch (cause) {
        failures.push(`${file.name}: ${message(cause)}`);
      }
    }

    if (failures.length)
      storageError = `Some SoundFonts could not be loaded for playback: ${failures.join('; ')}`;
  }

  let profileStatus=$state(''),profileImport=$state(false);
  let profileController=$state.raw<AbortController>();
  const profileNote=$derived(selectedNotes.find(n=>n.velocity>0)??selected.notes.find(n=>n.velocity>0));
  const profilePitch=$derived(profileNote?.key??(familyOf(selected)==='bass'?36:60));
  const profileVelocity=$derived(profileNote?.velocity??100);
  // One cancellable job at a time, prioritizing the current instrument.
  // Key the effect by instrument identity, not by the changing note array.
  let unavailable=$state.raw(new Set<string>());
  let instrumentStatus=$state('');
  // The catalog already has the source bytes. Before the user gesture
  // needed by Web Audio, measure at 48 kHz. A different live rate replaces
  // that cache entry on the track and immediately disqualifies it for audio.
  const measurementDevice=$derived.by(():InstrumentDevice|undefined=>{
    if(!loaded||busy||catalogLoading||profileController||scoreImportOpen||human||rebuild||balanceTab||soundboardOpen||
      enhancing||performanceOpen||recorderOpen||slapPending||recoveryBusy)return;
    if(ready)return engine;
    if(!catalogDigest||!bundledBytes)return;
    const profileBanks=banks.flatMap(b=>{
      const data=b.id==='generaluser'?bundledBytes:libraryFiles.get(b.id)?.data;
      return data?[{id:b.id,data,presets:b.presets}]:[];
    });
    return {generalDigest:catalogDigest,voiceContext:{sampleRate:48000},profileBanks};
  });
  function measurementKey(t:Track){
    return JSON.stringify([t.id,patchId(t.instrument),familyOf(t),engine?.generalDigest??catalogDigest,engine?.voiceContext.sampleRate??48000]);
  }
  function needsProfile(t:Track) {
    return activeInterpretation(t) && t.intelligence?.enhancement!==false &&
      !profileFor(t,engine?.generalDigest??catalogDigest,engine?.voiceContext.sampleRate??48000);
  }
  const taskKey=$derived.by(()=>{
    if(!measurementDevice)return '';
    for(const t of [selected,...project.tracks]){
      if(!needsProfile(t))continue;
      const key=measurementKey(t);
      if(!unavailable.has(key))return key;
    }
    return '';
  });
  const analysisMessage=$derived(unavailable.has(measurementKey(selected))?
    'Unavailable for this preset. Written notes are safe.':
    taskKey===measurementKey(selected)?instrumentStatus:'');
  function lockedForMatch(t:Track){
    try{
      const data=JSON.parse(sessionStorage.getItem('schreger.reference.locks.1.'+t.id+'.'+colour(t).id)??'[]');
      return !Array.isArray(data)||data.length>0;
    }catch{return true;}
  }
  $effect(()=>{
    const key=taskKey,device=measurementDevice;
    if(!key||!device)return;
    const job=new AbortController();
    const failed=()=>{if(!job.signal.aborted)unavailable=new Set([...unavailable,key].slice(-256));};
    const timer=setTimeout(async()=>{
      const current=()=>project.tracks.find(t=>measurementKey(t)===key&&needsProfile(t));
      const target=current();
      if(!target||job.signal.aborted)return;
      if(lockedForMatch(target))return failed();
      try{
        const profile=await analyzeInstrument(target,device,instrumentWorker,job.signal,p=>{
          if(!job.signal.aborted)instrumentStatus=p.stage==='cache'?'Checking saved measurements…':
            p.stage==='complete'?'Ready':(p.stage==='refining'?'Checking changes':'Listening to the preset')+' · '+p.done+' / '+p.total;
        });
        if(job.signal.aborted||destroyed||measurementDevice!==device||taskKey!==key)return;
        const latest=current();
        if(!latest||!profile||lockedForMatch(latest))return failed();
        // Install measured data without an undo entry, preserving any edits
        // made while the worker was running. Never touch a scheduled voice.
        const next={...latest,intelligence:{...latest.intelligence!,profile}};
        if(!profileFor(next,device.generalDigest,device.voiceContext.sampleRate))return failed();
        project=updateTrack(project,latest.id,()=>next);
      }catch{failed();}
    },260);
    return ()=>{clearTimeout(timer);job.abort();instrumentStatus='';};
  });
  $effect(()=>{
    const t=selected,p=project,device=measurementDevice;
    if(!device||!activeInterpretation(t)||!t.notes.length)return;
    return warmPhraseInBatches(p,t,device.generalDigest,device.voiceContext.sampleRate);
  });

  function cancelProfiles(){
    if(!profileController)return;
    profileController.abort();
    profileController=undefined;
    profileStatus='Analysis stopped. Completed batches remain available.';
  }
  // Prefer playback and the interactive reference search over library jobs.
  $effect(()=>{if(playing||starting||exporting||soundboardOpen)untrack(cancelProfiles);});
  // The selected-preset worker and library scan use identical local bytes.
  // Never substitute the built-in bank for a missing import.
  async function analysisSource(bank:CatalogBank,signal:AbortSignal){
    signal.throwIfAborted();
    let data=engine?.profileBanks.find(b=>b.id===bank.id)?.data??
      (bank.id==='generaluser'?bundledBytes:libraryFiles.get(bank.id)?.data);
    if(!data&&bank.id==='generaluser'){
      const response=await fetchAudioAsset(import.meta.env.BASE_URL,'soundfonts/generaluser.sf2',{signal});
      if(!response.ok)throw Error('Built-in library unavailable.');
      data=await response.blob();
    }
    signal.throwIfAborted();
    if(!data)throw Error('Library unavailable. Import the original SoundFont again.');
    return {...bank,data};
  }
  async function prepareProfiles(id?:string,refresh=false){
    cancelProfiles();
    const job=profileController=new AbortController();
    const probes=calibration(profilePitch,profileVelocity);
    const group=banks.filter(b=>!id||id===b.id);
    profileStatus='Preparing local analysis…';
    let cached=0,rendered=0,failed=0,stored=true;
    try{
      for(const bank of group){
        const source=await analysisSource(bank,job.signal);
        const result=await analyzeBank(source,probes,job.signal,
          progress=>{if(!job.signal.aborted)profileStatus=progress;},refresh);
        job.signal.throwIfAborted();
        cached+=result.cached;
        rendered+=result.rendered;
        failed+=result.failed;
        stored=stored&&result.stored;
      }
      profileStatus=noteName(probes[0].key)+' · '+rendered+' new · '+cached+' reused'+
        (failed?' · '+failed+' failed':'')+(stored?' · saved locally':' · cache unavailable');
    }catch(cause){
      if(!job.signal.aborted)profileStatus='Analysis failed. '+message(cause);
    }finally{
      if(profileController===job)profileController=undefined;
    }
  }
  async function clearPresetCache(){
    cancelProfiles();
    clearEnhancementCache();
    try{await clearProfiles();profileStatus='Preset measurements cleared. Your SoundFonts are unchanged.';}
    catch{profileStatus='This browser cannot clear the preset cache.';}
  }

  async function addBank(load: () => Promise<SoundFontFile>) {
    if (catalogLoading || busy)
      return;

    libraryBusy = true;
    error = '';

    try {
      const soundfont = await load();

      if (destroyed || banks.some(bank => bank.id === soundfont.id))
        return;

      checkSoundFontCapacity(banks, soundfont.data.size);
      const bank = await inspectImportedBank(soundfont);

      if (destroyed)
        return;

      // Use the same byte identity and storage path for optional downloads
      // and local imports. Projects never depend on the download URL.
      if (engine && ready) {
        await engine.importSoundFont(soundfont,project);

        if (destroyed)
          return;

        refreshLibrary();
      } else {
        banks = [...banks, bank];
      }

      libraryFiles.set(soundfont.id, soundfont);
      if(profileImport&&!playing&&!soundboardOpen)void prepareProfiles(soundfont.id);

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

  function importBank(file: File) {
    return addBank(() => readSoundFont(file));
  }

  function addMuseScoreGeneral() {
    if (banks.some(bank => bank.id === MUSESCORE_GENERAL.id))
      return;

    return addBank(() => {
      checkSoundFontCapacity(banks, MUSESCORE_GENERAL.size);

      return downloadMuseScoreGeneral(import.meta.env.BASE_URL);
    });
  }

  async function removeBank(id: string) {
    if (id === 'generaluser' || catalogLoading || busy || referencedBanks.includes(id))
      return;

    if (!window.confirm('Forget this locally cached SoundFont? Other projects may need it. You can import the original again.'))
      return;

    libraryBusy = true;

    try {
      cancelProfiles();
      await deleteSoundFont(id);
      clearEnhancementCache();
      await clearProfiles(id).catch(()=>{profileStatus='Old measurements could not be removed.';});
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

  function applyViewPreferences(next: Preferences) {
    gridView.zoom = next.zoom;
    scoreView.zoom = next.scoreZoom;
    changePreferences(next);
  }

  function zoomArrangement(zoom: number) {
    changePreferences({ ...preferences, arrangementZoom: zoom });
  }

  function zoomEditor(zoom: number) {
    gridView.zoom = zoom;
    changePreferences({ ...preferences, zoom });
  }

  function zoomScore(zoom: number) {
    scoreView.zoom = zoom;
    changePreferences({ ...preferences, scoreZoom: zoom });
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
      requireCached(snapshot);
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
      const restored = await restoreAudio(restoreBackup(backup));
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
    views = new WorkspaceViews();

    void initializeCatalog();

    void loadAutosave();

    async function loadAutosave() {
      try {
        const saved = loadLocal();
        if (saved) {
          if (saved.audioTracks?.length) audioBusy = true;
          project = saved.audioTracks?.length ? await restoreAudio(saved) : saved;
          selectedId = project.tracks[0].id;
          captureSourceCursor();
        }
        loaded = true;
        if (saved) void checkpoint(project);
      } catch (cause) {
        autosaveStatus = 'failed';
        storageError = `Autosave could not be restored: ${message(cause)}. Use Open to recover a file; autosave resumes after an edit.`;
      } finally { audioBusy = false; }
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
      requireCached(snapshot);
      saveLocal(snapshot);
      autosaveStatus = 'saved';
      // Reading notification state must not make autosave depend on toasts.
      const previousFailure = untrack(() => storageError);
      if (previousFailure.startsWith('Autosave failed:')) {
        if (untrack(() => toastNotice?.tone === 'storage' && toastNotice.text === previousFailure))
          toastNotice = null;
        storageError = '';
      }
    } catch (cause) {
      autosaveStatus = 'failed';
      storageError = `Autosave failed: ${message(cause)}. Download a project file.`;
    }
  });

  // Ordinary errors are short-lived. Storage failures are actionable and
  // remain available until dismissed, rather than vanishing during recovery.
  let lastNotifiedError = '';
  let lastNotifiedStorageError = '';
  $effect(() => {
    const currentError = error;
    const currentStorageError = storageError;

    if (currentStorageError && currentStorageError !== lastNotifiedStorageError)
      notify(currentStorageError, 'storage');
    else if (currentError && currentError !== lastNotifiedError)
      notify(currentError, 'error');

    lastNotifiedError = currentError;
    lastNotifiedStorageError = currentStorageError;
  });

  $effect(() => {
    const currentError = error;
    if (!currentError) return;
    const timer = window.setTimeout(() => {
      if (error === currentError) error = '';
    }, 6500);
    return () => window.clearTimeout(timer);
  });

  const message = (cause: unknown) => cause instanceof Error ? cause.message : String(cause);

  let healthOpen=$state(false);
  let deviceStatus=$state<DeviceEvent>();
  let deviceHistory=$state<{status:DeviceEvent;reason:string;at:string}[]>([]);
  let interruptedCount=$state(0),failureCount=$state(0);
  let initializationError=$state('');
  const modeKey='schreger.live.audio.mode';
  function initialMode():AudioMode {
    try {
      const mode=localStorage.getItem(modeKey);
      if(mode==='compatibility'||mode==='full')return mode;
    } catch { /* Private storage is optional. */ }
    return 'automatic';
  }
  let audioMode=$state<AudioMode>(initialMode());
  function selectAudioMode(mode:AudioMode){
    audioMode=mode;
    if(engine)engine.budget.mode=mode;
    try{localStorage.setItem(modeKey,mode);}catch{ /* Keep the in-memory setting. */ }
  }
  function showHealth(){
    closeMobileSettings();
    healthOpen=true;
  }
  function rememberStatus(status:DeviceEvent,reason:string){
    deviceStatus=status;
    if(status==='failed')failureCount++;else interruptedCount++;
    deviceHistory=[...deviceHistory.slice(-11),{at:new Date().toISOString(),status,reason}];
  }
  function deviceStopped(active:AudioEngine,status:DeviceEvent,reason:string){
    if(destroyed || engine!==active)return;
    if(playing && active.live){
      positionTick=playheadTick(tempo,active.elapsed,totalTicks);
      captureSourceCursor();
    }
    finish();
    recorderOpen=false;
    ready=false;
    if(status==='failed')engine=undefined;
    rememberStatus(status,reason);
    error=reason;
  }
  async function initialize() {
    if (ready || loading || catalogLoading || libraryBusy)return;
    loading=true;
    error=initializationError='';
    try {
      const existing=engine;
      const active=existing ?? await AudioEngine.create(project);
      if(destroyed){active.dispose();return;}
      engine=active;
      active.budget.mode=audioMode;
      active.onDeviceEvent=(status,reason)=>deviceStopped(active,status,reason);
      if(existing)await active.activate();
      await restoreLibrary();
      if(destroyed || engine!==active)return;
      await active.activate();
      if(destroyed || engine!==active)return;
      refreshLibrary();
      active.setMaster(project.masterVolume);
      active.setEffects(project.mixEffects);
      deviceStatus=undefined;
      ready=true;
      bundledBytes=undefined;
    } catch (cause) {
      engine?.dispose();
      engine=undefined;
      ready=false;
      initializationError=message(cause);
      error=initializationError+' Open View → Audio Health to test or retry.';
      // Never include file names, URLs or browser exception details in reports.
      const stage=/^([A-Za-z ,]+) (?:timed out|stopped[.])/.exec(initializationError)?.[1];
      rememberStatus('failed',stage ? stage+' failed' : 'Audio activation failed');
    } finally { loading=false; }
  }
  async function healthDevice(restart=false){
    if(restart && !transportLocked){
      if(playing)pause();
      engine?.dispose();
      engine=undefined;ready=false;
    }
    if(!ready)await initialize();
    if(!engine || !ready)throw Error(initializationError || 'Audio is unavailable. Try enabling audio again.');
    return engine;
  }

  // The audio engine schedules against AudioContext.currentTime independently.
  // Avoid invalidating the entire Svelte studio on every 60/120 Hz display
  // frame: dense grids and arrangements can otherwise starve the audio timer.
  function frameUpdate(timestamp: number) {
    if (!playing || !engine)
      return;

    engine.budget.frame(timestamp, document.hidden);
    if (!document.hidden && shouldRefreshPlayhead(lastFrameRefresh, timestamp) &&
      (!engine.budget.reduced || timestamp-lastFrameRefresh>=100)) {
      lastFrameRefresh = timestamp;
      const current = playheadTick(tempo, engine.elapsed, totalTicks);
      if (current !== positionTick)
        positionTick = current;
      // Do not chase the source cursor thirty times per second. The editor
      // playhead already derives from the arrangement position; the saved
      // source cursor only needs updating on pause, seek and completion.
    }
    frame = requestAnimationFrame(frameUpdate);
  }

  function resetFrameSample(){
    // Background tabs can stop requesting frames altogether.
    engine?.budget.frame(performance.now(),true);
  }

  function finish() {
    lastFrameRefresh = -Infinity;
    replaying = false;
    playing = false;
    starting = false;

    cancelAnimationFrame(frame);
  }

  function togglePlayback() {
    if (transportLocked)
      return;

    if (playing) {
      // Pause samples the live clock, even when the last frame is stale.
      // Once only the release tail remains, the same press starts a new pass.
      pause();
      if (loop || positionTick < totalTicks)
        return;
    }

    void playFromWorkspace();
  }

  async function playFromWorkspace() {
    // Only the Track ruler asks for a particular source placement.
    if (trackTime && workspaceView === 'editor' && !soundboardOpen && sourceSeekPending &&
      !seekSource(sourceCursorTick))
      return;

    await play();
  }

  async function play() {
    if (!engine || !ready || busy)
      return;

    if (!loop && positionTick >= totalTicks)
      resetPosition();

    if (loop && (positionTick < loopStart || positionTick >= loopEnd))
      positionTick = loopStart;

    arrangementDrag = false;
    starting = true;
    error = '';

    try {
      const started = await engine.play(listeningProject(project, listeningMode, selected.id, ghostIds), () => {
        if (!loop)
          positionTick = totalTicks;

        captureSourceCursor();
        finish();
      }, {
        voiceTake: listeningMode === 'all' ? voiceTake : undefined,
        editVelocities: true,
        playbackSound,
        loop,
        metronome: !compact && metronome,
        startTick: positionTick,
        loopStart,
        loopEnd,
        allowSilence: true
      });

      if (started && !destroyed) {
        sourceSeekPending = false;
        playing = true;

        frameUpdate(performance.now());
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

    positionTick = playheadTick(tempo, engine.elapsed, totalTicks);
    captureSourceCursor();

    engine.stop();
    finish();
  }

  function stop() {
    if (exporting)
      return;

    engine?.stop();
    finish();
    resetPosition();
  }

  function resetPosition() {
    positionTick = 0;
    sourceCursorTick = 0;
    preferredSourceSectionId = null;
    sourceSeekPending = false;
    captureSourceCursor();
    views.rewind();
    rewindVersion++;
  }

  function panic() {
    // Unlike Stop, this does not reposition the marker or change the score.
    if (playing && engine) {
      positionTick = playheadTick(tempo, engine.elapsed, totalTicks);
      captureSourceCursor();
    }

    exportAbort?.abort();
    engine?.panic();
    finish();
  }

  function seek(tick: number) {
    if (transportLocked)
      return;

    const resume = playing;

    if (resume)
      pause();

    positionTick = clamp(Math.round(tick), 0, totalTicks);
    sourceSeekPending = false;
    captureSourceCursor();

    if (resume)
      void play();
  }

  function seekSource(tick: number, explicitSection = false): boolean {
    if (transportLocked)
      return false;

    if (!trackTime && !explicitSection) {
      seek(tick);
      return true;
    }

    const resume = playing;
    if (resume)
      pause();

    sourceCursorTick = clamp(Math.round(tick), 0, workingTicks);
    const location = sourceToArrangement(selected, sourceCursorTick, totalTicks, {
      preferredSectionId: preferredSourceSectionId, nearTick: positionTick, includeEnd: true
    });
    sourceSeekPending = true;

    if (!location) {
      if (trackTime) notify(`${unplacedSourceNotice} Use All to play from here.`, 'warning');
      return false;
    }

    positionTick = location.arrangementTick;
    preferredSourceSectionId = location.sectionId;

    if (resume)
      void play();

    return true;
  }

  function setLoopRegion(start: number, end: number) {
    if (transportLocked)
      return;

    requestedLoopStart = start;
    requestedLoopEnd = end;
    loop = true;

    seek(start);
  }

  function toggleLoop() {
    if (transportLocked) return;
    // The audio engine captures the loop window at play(). Restart its
    // scheduler from the current musical position to apply the toggle now.
    const resume = playing;
    if (resume) pause();
    loop = !loop;
    if (resume) void play();
  }

  function setSourceLoopRegion(start: number, end: number) {
    if (transportLocked) return;
    if (!trackTime) {
      if (start < totalTicks) setLoopRegion(start, Math.min(end, totalTicks));
      return;
    }
    const location = sourceLoopToArrangement(selected, start, end, totalTicks, {
      preferredSectionId: preferredSourceSectionId, nearTick: positionTick
    });
    if (!location) {
      notify('Loop range must fit inside one placed section. Select the range in Arrangement instead.', 'warning');
      return;
    }
    preferredSourceSectionId = location.sectionId;
    setLoopRegion(location.start, location.end);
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

  function commitVelocities(id: string, values: ReadonlyMap<string, number>) {
    if (transportLocked || id !== selected.id) return;
    const notes = selected.notes.map(note => {
      const velocity = values.get(note.id);
      return velocity === undefined || velocity === note.velocity ? note : { ...note, velocity };
    });
    if (notes.some((note, i) => note !== selected.notes[i]))
      commit(updateTrack(project, id, track => ({ ...track, notes })), true);
    // Restore the committed values if a gesture was rejected.
    if (playing) {
      // A fader gesture edits only its own source notes. Reinstating every
      // written attack here would silence the other approved dynamics.
      const rows=playbackSound==='bare'?undefined:applicable(selected,project);
      engine?.setVelocities(id,new Map(selected.notes.map(n=>[n.id,rows?.get(n.id)?.velocity??n.velocity])));
    }
  }

  function changeNotes(proposed: Note[]) {
    if (busy)
      return;

    const before = selected;
    const old = autoDecisions;
    const notes = resolveNoteEdits(before.notes, proposed, before.instrument);
    commitNotes(notes);
    if (before !== selected) {
      const run = old && autoDecisions && changedRun(before, selected, old, autoDecisions, project);
      replayHint = run ? { track: selected, run } : undefined;
    }
  }

  async function hearRun() {
    if (replaying) {
      engine?.stop();
      replaying = false;
      return;
    }
    const hint = replayHint;
    if (busy || !hint || hint.track !== selected) return;
    if (!ready) await initialize();
    if (!engine || !ready || busy || destroyed || selected !== hint.track) return;
    try {
      // The excerpt resolves the whole part before isolating the affected
      // notes. Keep the arrangement playhead, loop and selection untouched.
      const excerpt = auditionProject(project,selected,{ ...hint.run, mode:'notes', path:'current',
        key:0, velocity:100, start:0, master:true, room:true, projectTiming:true });
      replaying = true;
      engine.stopPreview();
      const started = await engine.play(excerpt, () => { replaying = false; },
        { loop:false, metronome:false, playbackSound });
      if (!started) replaying = false;
    } catch (cause) {
      replaying = false;
      error = message(cause);
    }
  }

  const noteReview=$derived<NoteReview>({
    project,digest:engine?.generalDigest??(catalogDigest||undefined),rate:engine?.voiceContext.sampleRate??48000,
    change:next=>{
      if(busy||next.id!==selected.id)return false;
      engine?.stopPreview();
      return changeTrack(next.id,()=>next);
    },
    hear:async(track,note)=>{
      if(!ready)await initialize();
      if(!engine||!ready||busy||destroyed||track.id!==selected.id)return;
      engine.setMaster(project.masterVolume);
      // The inspector already resolved the written, approved or proposed note.
      // Re-running live inference here would lose look-ahead or replace a draft.
      engine.preview(track,note.key,note.velocity,note.articulation,note.fingering?.string,
        false,note.actions,project,note);
    },
    stop:()=>engine?.stopPreview()
  });

  function changeNoteProperties(edited: Note[]) {
    if (busy || !edited.length) return;
    // String assignment is a performance choice. Never trim neighbouring
    // notes as a side effect of choosing another fingering.
    const byId = new Map(edited.map(note => [note.id, note]));
    if (changeTrack(selected.id, track => {
      const next=beginStrings(track);
      return {...next,notes:track.notes.map(note=>byId.get(note.id) ?? note)};
    })
        && edited.length === 1 && selection.length === 1) {
      const note = edited[0];
      preview(note.key, note.velocity, note.articulation, note.fingering?.string, note.actions, note);
    }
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

    if (selectionIds.some(id => !validIds.has(id)))
      selectionIds = selectionIds.filter(id => validIds.has(id));
  }

  function editSoundSection(update: (section: ArrangementSection) => ArrangementSection, allowLive = false): boolean {
    const target = soundSection;
    if (!target || transportLocked || (playing && !allowLive)) return false;
    const sections = soundSections.map(section => section.id === target.id ? update(section) : section);
    return commit(updateTrack(project, selected.id, track => ({ ...track, sections })), allowLive);
  }

  function previewSound(sound: SoundSettings) {
    engine?.setTrackSound(selected.id, sound, soundSection?.id);
  }

  function changeSound(sound: SoundSettings) {
    if (transportLocked)
      return;
    const original = soundboardTrack.sound;
    if (JSON.stringify(original) === JSON.stringify(sound)) {
      engine?.syncTrackSound(selected);
      return;
    }
    soundSection
      ? editSoundSection(section => ({ ...section, sound: structuredClone(sound) }), true)
      : commit(updateTrack(project, selected.id, track => ({ ...track, sound })), true);
    // The committed project is authoritative, including a rejected edit or a
    // completed gesture that had temporarily previewed a different value.
    engine?.syncTrackSound(selected);
  }

  function changeAutomation(points: AutomationPoint[]) {
    if (busy) return false;
    const automation = sortedPoints(points);
    return soundSection
      ? editSoundSection(section => ({ ...section, automation }))
      : changeTrack(selected.id, track => ({ ...track, automation }));
  }

  function resetSectionSound() {
    if (editSoundSection(section => {
      const { sound: _sound, automation: _automation, ...inherited } = section;
      return inherited;
    })) engine?.syncTrackSound(selected);
  }

  function changeSoundScope(id: string | null) {
    if (transportLocked) return;
    engine?.syncTrackSound(selected);
    engine?.stopPreview();
    soundSectionId = id;
    if (soundSection && workspaceView === 'arrangement') {
      sourceCursorTick = sectionSourceStart(soundSection) + clamp(positionTick - soundSection.start, 0, soundSection.duration);
      preferredSourceSectionId = soundSection.id;
    }
    engine?.setMonitorScope(selected, soundSection?.id);
  }

  function changeRealism(choice: PresetId | 'off' | 'batch') {
    if (busy) return;
    const tracks = project.tracks.map(track => choice === 'batch'
      ? applySuggested(track) : track.id === selected.id ? applyRealism(track, choice) : track);
    if (!tracks.some((track, i) => track !== project.tracks[i])) return;
    engine?.stopPreview();
    if (commit({ ...project, tracks })) engine?.syncTrackSound(selected);
  }

  function changeDrumRoom(id:string, drumInRoom:boolean) {
    const track=project.tracks.find(t=>t.id===id);
    if (!track?.instrument.isDrum || !!track.drumInRoom===drumInRoom) return;
    if (commit(updateTrack(project,id,t=>({...t,drumInRoom})),true)) engine?.setSpace(project);
  }

  function changeSpace(space:RecordingSpace) {
    commit({ ...project, space:stagePositions(project,space) },true);
    engine?.setSpace(project);
  }

  function changeSustained(settings:Sustained) {
    const id=selected.id;
    if(commit(updateTrack(project,id,t=>withSustained(t,settings)),true)) engine?.setSustained(id,settings);
  }
  function changeImpact(settings:StruckSettings) {
    const id=selected.id;
    if (commit(updateTrack(project,id,t=>withImpact(t,settings)),true)) engine?.setImpact(id,settings);
  }

  function changeArticulation(articulation: ArticulationSettings) {
    const id = selected.id;
    commit(updateTrack(project, id, track => ({ ...beginStrings(track), articulation })), true);
    engine?.setArticulation(id, selected.articulation);
  }

  function changeInstrumentEffects(mixEffects: MixEffects) {
    const id = selected.id;
    commit(updateTrack(project, id, track => ({ ...track, mixEffects })), true);
    engine?.setInstrumentEffects(id, selected.mixEffects);
  }

  function changeEffects(settings: MixEffects) {
    if (!commit({ ...project, mixEffects: settings }, true))
      engine?.setEffects(project.mixEffects);
  }

  function changeMaster(volume: number) {
    masterPreview = undefined;
    if (volume !== project.masterVolume && !commit({ ...project, masterVolume: volume }, true))
      engine?.setMaster(project.masterVolume);
  }

  function exportFile(format: 'midi' | 'musicxml') {
    if (transportLocked)
      return;

    try {
      const fx = project.mixEffects;
      if (!includeProject && !(format==='midi' && bakePerformance) && (project.space || project.ensemble || hasEffects(fx) || project.masterVolume > 100 ||
        project.tracks.some(track => track.feel || track.variation || track.autoPerformance?.enabled || track.articulation || track.modelling?.impacts || track.modelling?.sustained || track.modelling?.override || track.modelling?.strings || track.notes.some(n=>n.articulation || n.actions) || hasEffects(track.mixEffects) || track.sound.volume > 100 || track.sections?.some(section => (section.sound?.volume ?? 0) > 100))) &&
        !window.confirm('Standard notation omits physical gestures and the mix. Export the score alone? To keep editable settings, cancel and choose Include Schreger project. Choose WAV for the recorded sound.'))
        return;
      if (format === 'midi') {
        const data = exportMidi(project, includeProject, bakePerformance);
        const blob = new Blob([data], { type: 'audio/midi' });

        downloadFile(blob, project.name, 'mid');
      } else {
        const defaults = defaultSound();
        if (!includeProject && project.tracks.flatMap(track => renderTrackSections(track)).some(({ track }) => track.sound.pitch !== 0 || soundControlParameters.some(parameter => baseValue(track.sound, parameter) !== baseValue(defaults, parameter)) || track.automation?.some(point => point.parameter !== 'volume' && point.parameter !== 'pan')) &&
          !window.confirm('MusicXML preserves volume and pan, but not pitch bends, other sound shaping or effect automation. Export anyway? Use MIDI or a Schreger project to retain these changes.'))
          return;
        const xml = exportMusicXml(project, includeProject);
        const blob = new Blob([xml], { type: 'application/vnd.recordare.musicxml+xml' });

        downloadFile(blob, project.name, 'musicxml');
      }
      includeProject = bakePerformance = false;

      error = '';
    } catch (cause) {
      error = `Export failed: ${message(cause)}`;
    }
  }

  async function exportAudio(offline = false) {
    if (!engine || !ready || busy)
      return;

    const controller = new AbortController();
    const snapshot = offline && highQuality ? highQualityRender(project) : project;

    offlineRender = offline;
    exporting = true;
    exportProgress = 0;
    exportCancelling = false;
    exportAbort = controller;
    error = '';

    try {
      const report = (progress: number) => exportProgress = progress;
      const blob = offline
        ? await engine.renderWav(snapshot, controller.signal, report, voiceTake,
          undefined,undefined,0,alignedWav?'matched':undefined)
        : await engine.recordWav(snapshot, controller.signal, report, voiceTake);

      if (!destroyed && !controller.signal.aborted)
        downloadFile(blob, snapshot.name, 'wav');
    } catch (cause) {
      if (!controller.signal.aborted && !destroyed)
        error = `WAV export failed: ${message(cause)}`;
    } finally {
      exporting = false;
      exportCancelling = false;
      exportAbort = undefined;
    }
  }

  function cancelExport() {
    exportCancelling = true;
    exportAbort?.abort();
  }

  function preview(key: number, velocity: number, articulation?: Articulation, stringIndex?: number, actions?: Note['actions'], note?:Note, sound:ListeningSound=playbackSound) {
    if (!engine || !ready || busy)
      return;

    try {
      engine.setMaster(project.masterVolume);
      // Pointer-down can precede the commit of a new note. Use a short-lived
      // draft in that case. Existing selections reuse the editor's decisions.
      let decision = note && autoDecisions?.get(note.id);
      if (note && autoDecisions) {
        const draftId=note.id;
        const index=selected.notes.findIndex(n=>n.id===draftId);
        const written=selected.notes[index];
        if (!written || written.velocity!==velocity || written.key!==key || written.start!==note.start ||
            written.duration!==note.duration || written.fingering?.string!==note.fingering?.string) {
          const notes=selected.notes.slice();
          if(index<0) notes.push(note);
          else notes[index]=note;
          decision=interpreter.interpret({...selected,notes},project).get(note.id);
        }
      }
      const digest=engine.generalDigest,rate=engine.voiceContext.sampleRate;
      let voice=selected;
      if(sound==='tuned' && phraseAvailable(project,selected)){
        voice=automaticVoice(selected,digest,rate);
        if(note && key===note.key){
          const draft=velocity===note.velocity?note:{...note,velocity};
          note=applyPhraseDecision(draft,immediateDecision(project,selected,draft,digest,rate));
          articulation=note.articulation??articulation;
        }
      }
      if(note && sound!=='bare' && selected.reconstruction && key===note.key && velocity===note.velocity){
        const row=applicable(selected,project)?.get(note.id);
        if(row && row.base[1]===note.start && row.base[2]===note.duration){
          note=performedNote(note,row);
          velocity=note.velocity;
          articulation=note.articulation??articulation;
          stringIndex=note.fingering?.string??stringIndex;
        }
      }
      engine.preview(voice, key, velocity, decision?.articulation ?? articulation,
        decision?.fingering?.string ?? stringIndex, false, decision?.actions ?? note?.actions ?? actions, project, note, sound!=='tuned',sound==='bare');
    } catch (cause) {
      error = message(cause);
    }
  }

  onDestroy(() => {
    destroyed = true;
    cancelProfiles();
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

    const track = newPart(makeTrack(preset));

    commit({ ...project, tracks: [...project.tracks, track] });

    if (compact) {
      selectTrack(track.id);
      showMobileSettings('instrument');
    } else {
      openTrack(track.id);
    }
  }

  async function copyTrack(id = selected.id) {
    if (busy || project.tracks.length >= 64)
      return;

    const index = project.tracks.findIndex(track => track.id === id);

    if (index < 0)
      return;

    const copy = duplicateTrack(project.tracks[index]);
    const tracks = [...project.tracks];
    tracks.splice(index + 1, 0, copy);
    const space=project.space && stagePositions({...project,tracks},project.space,[id,copy.id]);
    if (!commit({ ...project, tracks, ...(space && {space}) }))
      return;

    selectTrack(copy.id);
    await tick();
    document.querySelector('.tracks .track.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  function deleteTrack(id = selected.id) {
    if (project.tracks.length <= 1 || busy || !project.tracks.some(track => track.id === id))
      return;

    const tracks = project.tracks.filter(track => track.id !== id);
    const wasSelected = id === selected.id;

    const resetLeader=project.ensemble?.leader===id ? {ensemble:{...project.ensemble,leader:'',kick:false}} : {};
    if (commit({ ...project, tracks,...resetLeader })) {
      const next = new Set(ghostIds);
      next.delete(id);
      ghostIds = next;

      if (wasSelected)
        selectTrack(tracks[0].id);
    }
  }

  function openTrackContext(event: MouseEvent, trackId: string) {
    if (isTouchContext(event))
      return;

    event.preventDefault();

    if (busy || draggedTrackId)
      return;

    trackContext = { trackId, point: { clientX: event.clientX, clientY: event.clientY } };
  }

  function trackContextActions(id: string): ContextAction[] {
    const index = project.tracks.findIndex(track => track.id === id);
    const exists = index >= 0;

    return [
      { label: 'Duplicate', disabled: busy || !exists || project.tracks.length >= 64, run: () => void copyTrack(id) },
      { label: 'Delete', disabled: busy || !exists || project.tracks.length <= 1, destructive: true, run: () => deleteTrack(id) },
      ...(!compact ? [
        { label: 'Move up', disabled: busy || index <= 0, run: () => moveInstrument(id, -1) },
        { label: 'Move down', disabled: busy || !exists || index === project.tracks.length - 1, run: () => moveInstrument(id, 1) }
      ] : [])
    ];
  }

  function setInstrument(preset: Patch) {
    if (busy || patchId(preset) === patchId(selected.instrument))
      return;

    engine?.stopPreview();
    changeTrack(selected.id, track => {
      const next = newInstrument(changeFamily(track, track.modelling?.override, copyPatch(preset)));
      const destination = fingeringPatch(next);
      return {
        ...next,
        variation: undefined,
        name: track.name === track.instrument.name ? preset.name : track.name,
        notes: track.notes.map(note => ({ ...note, fingering: retainedBassFingering(note, destination, note.key) }))
      };
    });
  }

  function setLayout(layout: string) {
    if (selected.instrument.isDrum || busy)
      return;

    const layouts: EditorLayout[] = ['keyboard', 'tablature', 'strings', 'melodic', 'mallet'];

    if (layout && !layouts.includes(layout as EditorLayout))
      return;

    changeTrack(selected.id, track => changeLayout(track, layout ? layout as EditorLayout : undefined));
  }

  function setLength(bars: number) {
    if ((project.meterChanges ?? []).some(change => change.bar >= bars)) {
      error = 'Remove meter changes beyond the new arrangement length first.';
      return;
    }

    const next = { ...project, bars };
    const arrangementEnd = songTicks(next);
    const wouldRemoveTempo = (project.tempoChanges ?? []).some(change => change.tick >= arrangementEnd);

    if (wouldRemoveTempo) {
      error = 'Remove tempo changes beyond the new arrangement length first.';

      return;
    }

    const wouldTruncate = project.tracks.some(track =>
      track.sections !== undefined
        ? track.sections.some(section => section.start + section.duration > arrangementEnd)
        : track.notes.some(note => note.start + note.duration > arrangementEnd) ||
          (track.automation ?? []).some(point => point.tick >= arrangementEnd)
    );

    if (audioEnd(project) > arrangementEnd) {
      error = 'Trim or move the audio clips beyond the new arrangement end first.';
      return;
    }

    if (wouldTruncate) {
      error = 'The shorter arrangement would cut off notes, sections or automation. Move or shorten them first.';

      return;
    }

    error = '';

    commit(next);
  }

  function changeMeter(meter: Meter | null) {
    if (busy)
      return;

    try {
      const next = setMeterAtBar(project, markerMeasure.bar, meter);
      // A meter edit moves bar lines, never notes or tempo events. Extend the
      // arrangement if the shorter bars would otherwise cut off music.
      const tempoEnd = Math.max(0, ...(next.tempoChanges ?? []).map(change => change.tick + 1));
      next.bars = Math.max(next.bars, barsForTicks(next, tempoEnd));
      commit(fitArrangement(next));
    } catch (cause) {
      error = message(cause);
    }
  }

  function changeDurationBars(bars: number, view = workspaceView) {
    if (busy)
      return;

    if (!Number.isInteger(bars) || bars < 1 || bars > MAX_PROJECT_BARS) {
      error = `Enter a whole number between 1 and ${MAX_PROJECT_BARS} bars.`;

      return;
    }

    if (view === 'arrangement') {
      setLength(bars);
    } else {
      changeTrack(selected.id, track => ({ ...track, editorBars: bars }));
    }
  }

  function durationFor(view: 'arrangement' | 'editor'): string {
    const bars = view === 'arrangement' ? project.bars : editorBars;

    return formatDuration(tempo.secondsAt(ticksForBars(project, bars)));
  }

  function changeDurationText(value: string, view = workspaceView) {
    if (busy || value.trim() === durationFor(view))
      return;

    try {
      const seconds = parseDuration(value);
      if (seconds === parseDuration(durationFor(view)))
        return;

      const bars = barsForDuration(project, seconds);

      changeDurationBars(bars, view);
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

    await openProject(file);
  }

  async function openProject(file: File) {
    if (busy) return;
    const previous = project;
    try {
      audioBusy = true;
      const importedProject = await openProjectFile(file);
      if (importedProject.audioTracks?.length) await cacheTracks(importedProject.audioTracks);
      audioBusy = false;
      if (busy || previous !== project || destroyed) return;
      if (await replace(importedProject)) {
        if (importedProject.audioTracks?.length) {
          closeMobileSettings();
          switchWorkspace('arrangement');
        }
        error = '';
        storageError = '';
      }
    } catch (cause) {
      error = `Could not open project: ${message(cause)}`;
    } finally { audioBusy = false; }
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

  async function commitScoreImport(placement: ScorePlacement, replaceProject: boolean,review=false): Promise<boolean> {
    // Embedded restores take the separate onRestore path. Only freshly imported
    // parts opt in. Inserting a phrase never changes an existing track policy.
    const existing=new Set(project.tracks.map(t=>t.id));
    const score={...placement.project,tracks:placement.project.tracks.map(t=>
      replaceProject||!existing.has(t.id)?newPart(t):t)};
    const committed = replaceProject ? await replace(score) : commit(score);

    if (!committed) {
      if (error)
        throw Error(error);

      return false;
    }

    openTrack(placement.trackIds[0]);

    const inserted = new Set(placement.insertedIds);
    const visibleTrack = placement.project.tracks.find(track => track.id === placement.trackIds[0]);

    setSelection(visibleTrack?.notes.filter(note => inserted.has(note.id)).map(note => note.id) ?? []);
    if(review){
      const ids=new Map<string,Set<string>>();
      for(const t of project.tracks){
        const part=new Set(t.notes.filter(n=>inserted.has(n.id)).map(n=>n.id));
        if(part.size)ids.set(t.id,part);
      }
      if(ids.size)openHumanize('Imported notes',ids);
    }
    if (placement.trimmed || placement.skipped) notify(`Imported ${placement.insertedIds.length} notes · ${placement.trimmed} trimmed · ${placement.skipped} skipped`, 'warning');
    error = '';

    return true;
  }

  function openScoreImport() {
    closeMobileSettings();
    if (workspaceView === 'arrangement')
      captureSourceCursor();
    droppedScore = null;
    scoreImportOpen = true;
  }

  function closeScoreImport() {
    scoreImportOpen = false;
    droppedScore = null;
  }

  function receiveDroppedScore(files: File[], event: DragEvent) {
    if (commandReferenceOpen || harmonyOpen || theoryOpen || noteActionsOpen || mobileSettingsOpen || soundboardOpen || performanceOpen || aboutOpen || document.querySelector('dialog[open]') && !scoreImportOpen) {
      error = 'Close the current dialog before importing a score.';
      return;
    }

    if (busy || catalogLoading) {
      error = 'Pause playback or finish the current operation before importing a score.';
      return;
    }

    if (!scoreImportOpen && files.length && files.every(f => /\.(wav|mp3)$/i.test(f.name))) {
      const lane = event.target instanceof Element ? event.target.closest('.arrangement-content') : null;
      const rect = lane?.getBoundingClientRect();
      void importAudio(files, rect ? clamp((event.clientX - rect.left) / rect.width * totalTicks, 0, totalTicks - 1) : positionTick);
      return;
    }
    if (!scoreImportOpen && files.length === 1 && /\.schreger$/i.test(files[0].name)) {
      void openProject(files[0]);
      return;
    }
    if (!scoreImportOpen && files.length === 1 && isSoundFontFilename(files[0].name)) {
      void importBank(files[0]);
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
    canDrop: () => !busy && !catalogLoading && !commandReferenceOpen && !harmonyOpen && !theoryOpen && !noteActionsOpen && !mobileSettingsOpen && !soundboardOpen && !performanceOpen && !aboutOpen && (scoreImportOpen || !document.querySelector('dialog[open]')),
    onActive: active => fileDragActive = active,
    onFiles: receiveDroppedScore
  }));

  // A focused section, note control or toolbar button must not consume Space.
  onMount(() => attachTransportKeys(window, {
    isBlocked: () => scoreImportOpen || commandReferenceOpen || harmonyOpen || theoryOpen || noteActionsOpen || mobileSettingsOpen || soundboardOpen || performanceOpen || aboutOpen ||
      Boolean(document.querySelector('dialog[open]')),
    onToggle: togglePlayback,
    onReset: stop
  }));

  function keyboard(event: KeyboardEvent) {
    if (event.defaultPrevented || scoreImportOpen || commandReferenceOpen || harmonyOpen || theoryOpen || noteActionsOpen || mobileSettingsOpen || soundboardOpen || performanceOpen || aboutOpen || document.querySelector('dialog[open]'))
      return;

    const target = event.target instanceof Element ? event.target : null;
    const editingText = target?.closest('input:not([type=range]), select, textarea, [contenteditable=true]');

    if (editingText)
      return;

    if (workspaceView === 'editor' && !busy && selectedNotes.length &&
      !event.ctrlKey && !event.metaKey && !event.altKey &&
      (event.key === 'Delete' || event.key === 'Backspace')) {
      event.preventDefault();
      deleteSelection();

      return;
    }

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

  function openPerformance() {
    if (busy || catalogLoading)
      return;

    closeMobileSettings();
    switchWorkspace('editor');
    performanceMarker = Math.round(sourceCursorTick);
    performanceArrangementMarker = sourceToArrangement(selected, performanceMarker, totalTicks, {
      preferredSectionId: preferredSourceSectionId, nearTick: positionTick
    })?.arrangementTick ?? null;
    performanceOpen = true;
  }

  function keepPerformance(take: Take, marker: number): boolean {
    if (busy || !take.notes.length)
      return false;

    const copies = take.notes.map(note => ({ ...note, start: marker + note.start }));
    const maximum = ticksForBars(project, MAX_PROJECT_BARS);

    if (copies.some(note => note.start < 0 || note.start + note.duration > maximum))
      return false;

    // Preserve intentionally short played notes; only collision-created tiny
    // fragments are subject to the existing minimum-paste-duration rule.
    const placement = placeCopies(selected.notes, copies, selected.instrument, undefined, true);

    if (!placement.inserted.length)
      return false;

    const end = ticksForBars(project, Math.max(project.bars, barsForTicks(project, marker + take.duration)));
    const automation = mergeRecordedAutomation(selected, take, marker, end);
    if (!changeTrack(selected.id, track => ({ ...track, notes: placement.notes, automation })))
      return false;
    setSelection(placement.inserted.map(note => note.id));
    editorMode = 'simplified';
    seekSource(marker, true);
    if (placement.trimmedCopies || placement.skippedCopies) notify(placementSummary(placement), 'warning');

    return true;
  }

  function openSoundboard() {
    closeMobileSettings();
    soundSectionId = workspaceView === 'arrangement' ? arrangementSectionId : null;
    if (workspaceView === 'arrangement') {
      captureSourceCursor();
      if (soundSection) {
        sourceCursorTick = sectionSourceStart(soundSection) + clamp(positionTick - soundSection.start, 0, soundSection.duration);
        preferredSourceSectionId = soundSection.id;
      }
    }
    soundboardOpen = true;
  }

  function closeSoundboard() {
    // Restore the committed settings if a knob gesture was interrupted.
    engine?.setEffects(project.mixEffects);
    engine?.setMaster(project.masterVolume);
    engine?.syncTrackSound(selected);
    engine?.setSpace(project);
    engine?.setArticulation(selected.id, selected.articulation);
    const impact = activeImpact(selected);
    if (impact) engine?.setImpact(selected.id, impact);
    engine?.setSustained(selected.id,activeSustained(selected));
    engine?.stopPreview();
    soundboardOpen = false;
  }

  function auditionSound(velocity: number, articulation?: Articulation, auditionKey?:number) {
    const note = selectedNotes[0] ?? selected.notes[0];
    const key = auditionKey ?? note?.key ?? (selected.instrument.isDrum ? 38 : articulation ? 40 : 60);

    if (!engine || !ready || busy) return;
    try {
      engine.setMaster(project.masterVolume);
      const decision = !articulation && note && key===note.key ? autoDecisions?.get(note.id) : undefined;
      engine.preview(soundboardTrack, key, velocity, articulation ?? decision?.articulation ?? note?.articulation,
        decision?.fingering?.string ?? note?.fingering?.string, articulation !== undefined,
        articulation ? undefined : decision?.actions ?? note?.actions, project, articulation?undefined:note);
    } catch (cause) {
      error = message(cause);
    }
  }

  function navigateMobileSettings(category: SettingsCategory | null) {
    if (category === 'sound') {
      openSoundboard();
      return;
    }

    mobileCategory = category;
  }

  function showMobileSettings(category: SettingsCategory | null = null) {
    arrangementActionsOpen = false;
    mobileCategory = category;
    mobileSettingsOpen = true;
  }

  function closeMobileSettings() {
    mobileSettingsOpen = false;
    mobileCategory = null;
  }

  async function toggleMobilePlayback() {
    if (transportLocked)
      return;

    if (!ready)
      await initialize();

    if (!ready)
      return;

    togglePlayback();
  }

  function rewind() {
    if (transportLocked)
      return;

    // Rewind also resets remembered scroll positions without changing zoom.
    views.rewind();
    rewindVersion++;
    sourceCursorTick = 0;
    preferredSourceSectionId = null;
    seek(0);
  }

  async function showArrangementActions(event: MouseEvent) {
    // The opener sits outside the details element. Keep its click from
    // reaching the window's outside-click closer after the awaited mount.
    event.stopPropagation();
    closeMobileSettings();

    if (workspaceView !== 'arrangement')
      switchWorkspace('arrangement');

    await tick();
    arrangementActionsOpen = true;
  }

  function showHarmony() {
    closeMobileSettings();

    if (workspaceView !== 'editor')
      switchWorkspace('editor');

    harmonyOpen = true;
  }

  function showAbout() {
    closeMobileSettings();
    aboutOpen = true;
  }

  function showCommands() {
    closeMobileSettings();
    commandReferenceOpen = true;
  }

  function applyScoreDefaults(kind: 'length' | 'accidental') {
    if (busy || !selectedNotes.length)
      return;

    const signature = project.keySignature ?? 'C';
    const edited = selectedNotes.map(note => {
      if (kind === 'length')
        return { ...note, entryDuration: 'authored' as const, duration: Math.min(scoreLength, editorTicks - note.start) };

      const spelling = spellingAtStep(staffStep(spellPitch(note, signature)), scoreAccidental, signature);
      const key = pitchFromSpelling(spelling);

      if (key === null || key < 0 || key > 127 || selected.instrument.isDrum)
        return note;

      return {
        ...note,
        key,
        fingering: key === note.key ? note.fingering : retainedBassFingering(note, fingeringPatch(selected), key),
        notation: { ...note.notation, spelling }
      };
    });

    changeSelectedNotes(edited);
  }

  onMount(() => {
    const query = window.matchMedia(COMPACT_WORKSPACE_QUERY);
    const expandedQuery = window.matchMedia(TABLET_SIDEBAR_QUERY);

    function updateLayout() {
      const next = query.matches;

      if (next && !compact && metronome) {
        // A desktop session may already have scheduled metronome clicks.
        // Cancel it before switching to the simpler mobile transport.
        if (playing)
          pause();
        else if (starting)
          stop();

        metronome = false;
      }

      // Sidebar collapse and tablet rotation are layout-only changes. Keep
      // the same editor instance, selection, zoom, marker and transport.
      if (next !== compact) {
        if (!next) {
          closeMobileSettings();
          editorTool = 'edit';
        }
        arrangementActionsOpen = false;
        arrangementDrag = false;
      }

      compact = next;
      tablet = next && expandedQuery.matches;
    }

    updateLayout();
    query.addEventListener('change', updateLayout);
    expandedQuery.addEventListener('change', updateLayout);
    // WebKit can deliver the width and height media changes in different
    // frames during rotation. Reconcile both values after the viewport settles.
    window.addEventListener('resize', updateLayout);

    return () => {
      query.removeEventListener('change', updateLayout);
      expandedQuery.removeEventListener('change', updateLayout);
      window.removeEventListener('resize', updateLayout);
    };
  });

  onMount(() => {
    if (import.meta.env.PROD)
      return watchOfflineUpdates(update => offlineUpdate = update);
  });

  $effect(() => {
    if (offlineUpdate?.updated && !updatedNoticeDismissed) {
      updatedNoticeDismissed = true;
      notify('Schreger has been updated.', 'warning');
    }
  });

  async function applyUpdate() {
    if (!offlineUpdate || !loaded || busy || recoveryBusy || catalogLoading ||
      performanceOpen || document.querySelector('dialog[open]'))
      return;

    const update = offlineUpdate;
    updateError = '';

    try {
      // Do not lose the composition if browser storage is full or unavailable.
      // Save synchronously before asking the waiting worker to activate.
      requireCached(project);
      saveLocal(project);
      autosaveStatus = 'saved';
    } catch (cause) {
      autosaveStatus = 'failed';
      updateError = `Could not save before updating: ${message(cause)}. Download your project first.`;
      return;
    }

    applyingUpdate = true;

    try {
      if (!update.reloadRequired)
        await activateOfflineUpdate(update.registration);

      window.location.reload();
    } catch (cause) {
      updateError = message(cause);
      applyingUpdate = false;
    }
  }

  function closeMenus(event: MouseEvent) {
    const target = event.target;

    if (!(target instanceof Element))
      return;

    if (target.closest('details[name="toolbar-menu"], .tempo-marker'))
      return;

    const openMenus = document.querySelectorAll<HTMLDetailsElement>(
      'details[name="toolbar-menu"][open]'
    );

    for (const menu of openMenus)
      menu.open = false;
  }
</script>


{#snippet copyTrackIcon()}
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <rect x="8" y="8" width="12" height="12" rx="2" />
    <path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" />
  </svg>
{/snippet}

{#snippet projectFiles()}
  <button
    onclick={() => void replace(newComposition(createProject()))}
    disabled={busy}
  >
    New
  </button>
  <button onclick={() => fileInput.click()} disabled={busy}>
    Open
  </button>
  <button disabled={audioBusy} onclick={saveFile} title={project.audioTracks?.length ? 'Save .schreger with original audio, including muted and trimmed material' : 'Save .music.json'}>Save</button>
  {#if compact}
    <button onclick={() => void loadDemo()} disabled={busy || catalogLoading || recoveryBusy}>Load demo</button>
  {/if}
{/snippet}

{#snippet applicationSettings()}
  <ViewSettings preferences={{ ...preferences, zoom: gridZoom, scoreZoom }} onChange={applyViewPreferences}
    {metronome} onMetronome={compact ? undefined : (value) => metronome = value} metronomeDisabled={busy} onAbout={showAbout} onHealth={showHealth} onPanic={panic} panicDisabled={!ready || applyingUpdate} />
  <RecoveryPanel {backups} disabled={busy} busy={recoveryBusy} canBackup={loaded}
    onRefresh={refreshBackups} onBackup={() => void checkpoint(project, true)} onRestore={restoreCheckpoint} />
  <OfflinePanel />
{/snippet}

{#snippet importExport()}
  <button disabled={busy || catalogLoading} onclick={openScoreImport}>Import</button>
  <details class="export-menu" name="toolbar-menu" ontoggle={event => {
    if (!event.currentTarget.open) { includeProject = bakePerformance = false; alignExport=undefined; }
  }}>
    <summary>Export</summary>
    <div class="export-options">
      <label class="embed-option">
        <input type="checkbox" bind:checked={includeProject} disabled={transportLocked} />
        Include Schreger project
      </label>
      <small>{includeProject
        ? 'Includes the editable score, muted instruments and unused notes. Audio tracks and SoundFont files stay separate.'
        : 'Optional for MIDI and MusicXML. Share editable instruments, effects and automation with other Schreger users.'}</small>
      {#if project.audioTracks?.length}<small>Use Save for original audio or WAV for the mix. MIDI and MusicXML omit audio.</small>{/if}
      {#if project.ensemble || project.tracks.some(t=>t.feel)}
        <label class="embed-option"><input type="checkbox" bind:checked={bakePerformance} disabled={transportLocked} /> Bake performance into MIDI</label>
        <small>Standard MIDI omits physical gestures. Include the project to keep them in Schreger, or export WAV to hear them elsewhere.</small>
        {#if bakePerformance}
          <small>Writes played timing, lengths and velocities. The editable project keeps its original notes. Use WAV for room sound.</small>
        {/if}
      {/if}
      <button disabled={transportLocked} onclick={() => exportFile('midi')}>MIDI</button>
      <button disabled={transportLocked} onclick={() => exportFile('musicxml')}>MusicXML</button>
      <label class="embed-option"><input type="checkbox" bind:checked={highQuality} disabled={transportLocked} /> High model quality for offline WAV</label>
      <label class="embed-option" title="Use a common sample clock for preset attacks, controls and models across different takes.">
        <input type="checkbox" checked={alignedWav} onchange={event=>alignExport=event.currentTarget.checked} disabled={transportLocked}/> Align attacks for offline WAV
      </label>
      <button disabled={!ready || busy} onclick={() => exportAudio(true)}>WAV (offline)</button>
      <button disabled={!ready || busy} onclick={() => exportAudio()}>WAV (real time)</button>
    </div>
  </details>

{/snippet}

{#snippet trackFields()}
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
      <option value="">Auto ({selected.instrument.isDrum ? 'percussion' : 'keyboard'})</option>
      <option value="keyboard">Keyboard</option>
      <option value="tablature">Tablature</option>
      <option value="strings">Bowed strings</option>
      <option value="melodic">Melodic</option>
      <option value="mallet">Mallet</option>
    </select>
  </div>

{/snippet}

{#snippet durationFields(view: 'arrangement' | 'editor')}
  <div class="duration-fields" role="group" aria-label={view === 'arrangement' ? 'Song length' : 'Instrument editor length'}>
    <label>
      <span title="Minutes/seconds">M:S</span>

      <input
        type="text"
        class="duration-time"
        aria-label="Duration in minutes and seconds"
        title="Minutes:seconds or total seconds; rounded up to whole bars"
        value={durationFor(view)}
        disabled={busy}
        onchange={(event) => {
          changeDurationText(event.currentTarget.value, view);
          event.currentTarget.value = durationFor(view);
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
        value={view === 'arrangement' ? project.bars : editorBars}
        title={view === 'arrangement' ? 'Song length in bars' : 'Editor length: at least this many bars, and enough to hold all sections'}
        disabled={busy}
        onchange={(event) => {
          changeDurationBars(event.currentTarget.valueAsNumber, view);
          event.currentTarget.value = String(view === 'arrangement' ? project.bars : editorBars);
        }}
      />
    </label>
  </div>

{/snippet}

{#snippet transportFields(view: 'arrangement' | 'editor')}
  <label>
    BPM

    <input
      type="number"
      min={MIN_BPM}
      max={MAX_BPM}
      step="any"
      value={formatNumber(project.bpm)}
      disabled={busy}
      onchange={(event) => {
        const bpm = readDisplayedNumber(event.currentTarget, project.bpm);

        if (bpm !== project.bpm)
          commit({ ...project, bpm });
      }}
    />
  </label>

  <label>
    <span class="meter-label" title="Change the meter from the bar containing the playback marker; existing note timing stays fixed">Meter · {markerBar + 1}</span>

    <select
      aria-label={`Time signature at bar ${markerBar + 1}`}
      value={markerSignature}
      disabled={busy}
      onchange={(event) => {
        const [numerator, denominator] = event.currentTarget.value.split('/').map(Number);

        changeMeter([numerator, denominator]);
      }}
    >
      {#each meterOptions as meter}
        <option value={meter}>{meter}</option>
      {/each}
    </select>
  </label>

  {#if project.meterChanges?.length}
    <button title="Remove the meter change at this bar" disabled={busy || !project.meterChanges.some(change => change.bar === markerBar)} onclick={() => changeMeter(null)}>Reset meter</button>
  {/if}

  {@render durationFields(view)}

  <label>
    Master

    <input
      aria-label="Master volume"
      type="range"
      min="0"
      max={MAX_VOLUME}
      aria-valuetext={formatNumber(masterDisplay) + '%, ' + gainLabel(masterDisplay)}
      value={masterDisplay}
      disabled={transportLocked}
      oninput={(event) => {
        masterPreview = event.currentTarget.valueAsNumber;
        engine?.setMaster(masterPreview);
      }}
      onblur={() => { masterPreview = undefined; engine?.setMaster(project.masterVolume); }}
      onpointercancel={() => { masterPreview = undefined; engine?.setMaster(project.masterVolume); }}
      onchange={(event) => changeMaster(Number(event.currentTarget.value))}
    />
    <span class="master-level" title="Gain relative to 100% before processing">{formatNumber(masterDisplay)}%<br />{gainLabel(masterDisplay)}</span>
  </label>

{/snippet}

{#snippet selectionToggle()}
  <button class:engaged={editorTool === 'select'} aria-pressed={editorTool === 'select'} disabled={busy}
    onclick={() => editorTool = editorTool === 'select' ? 'edit' : 'select'}>
    {editorTool === 'select' ? 'Selection mode on' : 'Select multiple'}
  </button>
{/snippet}

{#snippet listeningControls()}
  <div class="segmented-controls listening-modes" role="group" aria-label="Listen to instruments">
    {#each [{ id: 'track', label: 'Track', title: 'Only the selected instrument' }, { id: 'ghosts', label: compact ? 'Ghost' : 'Ghosts', title: 'Selected and ghosted instruments' }, { id: 'all', label: 'All', title: 'Whole composition, respecting Mute and Solo' }] as mode}
      <button class:engaged={listeningMode === mode.id} aria-pressed={listeningMode === mode.id}
        disabled={transportLocked} title={mode.title} onclick={() => changeListeningMode(mode.id as ListeningMode)}>{mode.label}</button>
    {/each}
  </div>
  <PlaybackSound sound={playbackSound} disabled={transportLocked} onChange={changePlaybackSound}/>
{/snippet}

{#snippet trackManagement()}
  <button class="mini" aria-label="Add track" title="Add track" disabled={busy || project.tracks.length >= 64} onclick={addTrack}><ActionIcon name="add" /></button>
  <button class="mini duplicate-track" aria-label="Duplicate selected track" title="Duplicate selected track" disabled={busy || project.tracks.length >= 64} onclick={() => void copyTrack()}>{@render copyTrackIcon()}</button>
  <button class="mini" aria-label="Remove selected track" title="Remove selected track" disabled={busy || project.tracks.length <= 1} onclick={() => deleteTrack()}><ActionIcon name="remove" /></button>
{/snippet}

{#snippet arrangementReview()}
  <button class="composition-trigger" disabled={busy || catalogLoading} aria-haspopup="dialog" onclick={()=>openHumanize('Arrangement')}>Humanize</button>
{/snippet}

{#snippet autoPanel()}
  <button class="composition-trigger" disabled={busy || catalogLoading} aria-haspopup="dialog" aria-label="Humanize"
    title="Review phrasing, dynamics, instrument tone and balance"
    onclick={()=>selection.length?reevaluateSelected():openHumanize()}>
    <svg aria-hidden="true" width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor"
      stroke-linecap="round" stroke-width="1.5"><path d="M1 7v2m3-5v8m3-10v12m3-9v6m3-5v4"/></svg>
    Humanize
  </button>
  {#if familyOf(selected)==='bass'}
    {#if selection.length > 1 || slapPending}
      <button class={slapPending ? 'engaged' : ''} aria-haspopup="dialog" disabled={busy || catalogLoading}
        onclick={()=>slapPanel?.open()}>{slapPending ? 'Review slap' : 'Play as slap'}</button>
    {/if}
    <AutoPerformancePanel track={selected} decisions={autoDecisions} {selection} {ready} onInitialize={initialize} disabled={busy || catalogLoading}
      onChange={next=>{engine?.stopPreview();changeTrack(selected.id,()=>next);}}
      onHear={note=>preview(note.key,note.velocity,note.articulation,note.fingering?.string,note.actions,note,'tuned')} />
  {/if}
{/snippet}

<!-- Keep the temporary phrase alive while the musician edits the roll. -->
{#if workspaceView === 'editor' && familyOf(selected)==='bass'}
  {#key selected.id}
    <SlapPreview bind:this={slapPanel} bind:pending={slapPending} {project} track={selected}
      {selection} {engine} {ready} {initialize} disabled={busy || catalogLoading}
      onApprove={(before,next)=>before===project && !busy && commit(next,false,false,true)} />
  {/key}
{/if}

{#if replayHint && replayHint.track === selected && workspaceView === 'editor' && !soundboardOpen}
  <div class="gesture-replay" role="status">
    <button onclick={hearRun} disabled={!replaying && (busy || catalogLoading)}
      title="Hear the revised gestures together with the new note">
      {#if replaying}Stop replay{:else}
        {replayHint.run.changed} {replayHint.run.changed===1?'gesture':'gestures'} changed · Replay {replayHint.run.selection.length} notes
      {/if}
    </button>
    <button aria-label="Dismiss gesture replay" disabled={replaying} onclick={()=>replayHint=undefined}>×</button>
  </div>
{/if}

<svelte:document onvisibilitychange={resetFrameSample} />
<svelte:window onkeydown={keyboard} onclick={closeMenus}></svelte:window>

<div class="studio" class:mobile-studio={compact} class:tablet-studio={tablet} class:tablet-sidebar={compact && showSidebar}>
  <input type="file" accept=".wav,.mp3,audio/wav,audio/mpeg" hidden multiple bind:this={audioInput}
    onchange={e => { const files = Array.from(e.currentTarget.files ?? []); e.currentTarget.value = ''; void importAudio(files); }} />
  <input type="file" accept=".json,.schreger,application/json" hidden bind:this={fileInput} onchange={openFile} />
  <div class="studio-toolbar">
    {#if !compact}
    <header class="topbar">
      <div class="brand" title="Schreger · v1.0.0-rc.64.3">Schreger</div>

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

      <div class="toolbar-actions">
        {@render projectFiles()}
        {@render applicationSettings()}
        {@render importExport()}
      </div>
    </header>

    <div class="transport">
      {#if !ready}
        <button
          class="primary"
          disabled={loading || catalogLoading || libraryBusy}
          onclick={initialize}
        >
          {loading ? 'Initializing audio…' : engine ? 'Resume audio' : 'Enable audio'}
        </button>
      {:else}
        <button class="primary transport-play" class:transport-running={playing} disabled={transportLocked} onclick={togglePlayback} aria-label={showPause ? 'Pause' : 'Play'}>
          <ActionIcon name={showPause ? 'pause' : 'play'} />
          {showPause ? 'Pause' : positionTick > 0 && positionTick < totalTicks ? 'Resume' : 'Play'}
        </button>
        <button disabled={exporting} onclick={stop} title="Stop and return to start (Ctrl+Space)" aria-label="Stop"><ActionIcon name="stop" /> Stop</button>
      {/if}

      <button disabled={busy} title="Add WAV or MP3 at the playback marker" aria-label="Import audio" onclick={() => audioInput.click()}>{#if audioBusy}Loading…{:else}<ActionIcon name="add" /> Audio{/if}</button>
      <button class={voiceTake?.enabled ? 'engaged' : ''} aria-label="Voice recorder" aria-haspopup="dialog"
        title="Voice recorder" disabled={busy || catalogLoading} onclick={openVoice}>
        <ActionIcon name="voice" /> Voice{voiceTake?.enabled ? ' ✓' : ''}
      </button>
      <button class="loop-toggle" class:engaged={loop} aria-pressed={loop} disabled={transportLocked}
        onclick={toggleLoop} title={loop ? 'Disable loop playback' : 'Enable loop playback'}
        aria-label="Loop playback">
        <ActionIcon name="loop" /> Loop
      </button>

      <span class="clock">
        {Math.floor(clockTenths / 600).toString().padStart(2, '0')}:{Math.floor(clockTenths / 10 % 60).toString().padStart(2, '0')}.{clockTenths % 10}
      </span>

      <div class="transport-settings">
        {#if workspaceView === 'arrangement'}
          {@render transportFields('arrangement')}
          <button aria-haspopup="dialog" onclick={openSoundboard}>Soundboard</button>
        {:else}
          {@render durationFields('editor')}
        {/if}
      </div>

      <nav class="workspace-switch" aria-label="Workspace view">
        <button class:engaged={workspaceView === 'arrangement'} aria-pressed={workspaceView === 'arrangement'}
          title="Ctrl+Left" onclick={() => switchWorkspace('arrangement')}>Arrangement</button>
        <button class:engaged={workspaceView === 'editor'} aria-pressed={workspaceView === 'editor'}
          title="Ctrl+Right" onclick={() => switchWorkspace('editor')}>Instrument</button>
      </nav>
    </div>

    {:else}
      <div class="mobile-header">
        <div class="mobile-brand-row">
          <div class="brand" title="Schreger · v1.0.0-rc.64.3">Schreger</div>
          <div class="mobile-button-group segmented-controls mobile-history" role="group" aria-label="Studio shortcuts">
            <button class="mobile-icon" aria-label="Undo" title="Undo" disabled={busy || !past.length} onclick={undo}>
              <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                <path d="M9 5 4 10l5 5M4 10h10a6 6 0 0 1 0 12" transform="translate(0 -2)" />
              </svg>
            </button>
            <button class="mobile-icon" aria-label="Redo" title="Redo" disabled={busy || !future.length} onclick={redo}>
              <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                <path d="M15 5l5 5-5 5m5-5H10a6 6 0 0 0 0 12" transform="translate(0 -2)" />
              </svg>
            </button>
            <button class="mobile-icon" aria-label="Music theory" title="Music theory" onclick={() => theoryOpen = true}>
              <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round">
                <path d="M8 1.5 10 5 8 7 6 5Z M14.5 8 11 10 9 8 11 6Z M8 14.5 6 11 8 9 10 11Z M1.5 8 5 6 7 8 5 10Z" />
              </svg>
            </button>
            {#if tablet}
              <button class="mobile-icon mobile-sidebar-toggle" class:engaged={tabletSidebarOpen}
                aria-label={tabletSidebarOpen ? 'Hide instrument sidebar' : 'Show instrument sidebar'}
                aria-expanded={tabletSidebarOpen} aria-controls="instrument-sidebar" title="Toggle instrument sidebar"
                onclick={() => tabletSidebarOpen = !tabletSidebarOpen}>
                <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round">
                  <rect x="3" y="4" width="18" height="16" rx="2" /><path d="M10 4v16M6 9h1m-1 4h1" />
                </svg>
              </button>
            {/if}
            <button class="mobile-icon" aria-label="Settings" title="Settings" onclick={() => showMobileSettings()}>
              <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
                <path d="M4 5h16M4 12h16M4 19h16M9 2v6m6 1v6m-5 1v6" />
              </svg>
            </button>
          </div>
        </div>
        <div class="mobile-toolbar">
          <div class="mobile-button-group segmented-controls" role="group" aria-label="Playback">
            <button class="mobile-icon mobile-rewind" disabled={transportLocked} aria-label="Return to beginning" title="Return to beginning" onclick={rewind}>
              <svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor"><path d="M5 5h3v14H5zM19 5 9 12l10 7z" /></svg>
            </button>
            <button class="mobile-icon primary" class:transport-running={playing} disabled={transportLocked || catalogLoading} aria-label={showPause ? 'Pause' : ready ? 'Play' : 'Enable audio and play'} title={showPause ? 'Pause' : 'Play'} onclick={() => void toggleMobilePlayback()}>
              <svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor">
                {#if showPause}<path d="M6 5h4v14H6zm8 0h4v14h-4z" />{:else}<path d="M8 4 20 12 8 20z" />{/if}
              </svg>
            </button>
            <button class="mobile-icon mobile-stop" disabled={exporting || loading} aria-label="Stop" title="Stop" onclick={stop}>
              <svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="1" /></svg>
            </button>
            <button class="mobile-icon mobile-loop" class:engaged={loop} disabled={transportLocked}
              aria-label="Loop playback" aria-pressed={loop} title={loop ? 'Disable loop playback' : 'Enable loop playback'}
              onclick={toggleLoop}>
              <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M20 7v5h-5M4 17v-5h5"/><path d="M5.5 9A7 7 0 0 1 18 7l2 5M18.5 15A7 7 0 0 1 6 17l-2-5"/></svg>
            </button>
          </div>
          <div class="mobile-button-group segmented-controls mobile-workspace-switch" role="group" aria-label="Workspace view">
            <button class="mobile-icon" class:engaged={workspaceView === 'arrangement'} aria-pressed={workspaceView === 'arrangement'} aria-label="Arrangement" title="Arrangement" onclick={() => switchWorkspace('arrangement')}>
              <svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor"><rect x="3" y="4" width="12" height="3" rx="1" /><rect x="7" y="10" width="14" height="3" rx="1" /><rect x="3" y="16" width="10" height="3" rx="1" /></svg>
            </button>
            <button class="mobile-icon" class:engaged={workspaceView === 'editor'} aria-pressed={workspaceView === 'editor'} aria-label="Instrument editor" title="Instrument editor" onclick={() => switchWorkspace('editor')}>
              <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="3" y="4" width="18" height="16" rx="1" /><path d="M9 4v16m6-16v16" /><path d="M7 4h3v9H7zm6 0h3v9h-3z" fill="currentColor" /></svg>
            </button>
          </div>
          <button class="mobile-icon mobile-pan" class:engaged={editorTool === 'pan'}
            aria-label="Pan" aria-pressed={editorTool === 'pan'}
            title={editorTool === 'pan' ? 'Pan on: drag to scroll. Tap to edit.' : 'Pan: drag to scroll'}
            onclick={() => { arrangementDrag = false; editorTool = editorTool === 'pan' ? 'edit' : 'pan'; }}>
            <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
              <path d="M12 3v18M3 12h18M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3m12-6 3 3-3 3" />
            </svg>
          </button>
          <button class="mobile-icon mobile-soundboard" aria-label="Soundboard" title="Soundboard" aria-haspopup="dialog" onclick={openSoundboard}>
            <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round">
              <rect x="3" y="5" width="18" height="14" rx="2" /><path d="M6 13h2l2-4 3 7 3-5 2 2" />
            </svg>
          </button>
        </div>
      </div>
      {#if !showSidebar}
        <div class="mobile-instrument-controls">
          <div class="mobile-track-bar">
            <select class="mobile-track-select" disabled={transportLocked} aria-label="Active instrument track" value={selected.id} onchange={(event) => selectTrack(event.currentTarget.value)}>
              {#each project.tracks as track (track.id)}
                <option value={track.id}>{track.name}</option>
              {/each}
            </select>
            <div class="mobile-track-toggles segmented-controls" role="group" aria-label="Selected instrument controls">
              <button class="mini ghost-toggle" class:engaged={ghostIds.has(selected.id)} aria-label="Ghost selected instrument" aria-pressed={ghostIds.has(selected.id)} disabled={transportLocked} title="Show reference notes" onclick={() => toggleGhost(selected.id)}>G</button>
              <button class="mini" class:engaged={selected.muted} aria-label="Mute selected instrument" aria-pressed={selected.muted} disabled={busy} onclick={() => changeTrack(selected.id, track => ({ ...track, muted: !track.muted }))}>M</button>
              <button class="mini" class:engaged={selected.solo} aria-label="Solo selected instrument" aria-pressed={selected.solo} disabled={busy} onclick={() => changeTrack(selected.id, track => ({ ...track, solo: !track.solo }))}>S</button>
            </div>
            <div class="mobile-track-actions track-actions" role="group" aria-label="Manage instrument tracks">
              {@render trackManagement()}
            </div>
          </div>
          <div class="mobile-listening">
            {@render listeningControls()}
          </div>
        </div>
      {/if}
    {/if}
  </div>

  {#if deviceStatus && !loading}
    <div class="update-notice" role="status">
      <span>{deviceStatus==='failed'?'Audio stopped':'Audio '+deviceStatus}. Your project is still open.</span>
      <button onclick={showHealth}>Audio Health</button>
      <button class="primary" disabled={catalogLoading || libraryBusy} onclick={initialize}>{engine?'Resume audio':'Retry audio'}</button>
    </div>
  {/if}

  {#if offlineUpdate?.ready || offlineUpdate?.reloadRequired || applyingUpdate || updateError}
    <div class="update-notice" role="status">
      <span>{updateError || (applyingUpdate ? 'Saving and applying update…' : busy ? 'Update ready. Pause playback or finish the current operation to update.' : 'A Schreger update is ready.')}</span>
      <button class="primary" disabled={busy || !loaded || recoveryBusy || catalogLoading || performanceOpen || (!offlineUpdate?.ready && !offlineUpdate?.reloadRequired)}
        onclick={() => void applyUpdate()}>{applyingUpdate ? 'Updating…' : 'Save and reload'}</button>
    </div>
  {/if}

  {#if exporting}
    <div class="export-progress" role="status">
      <span>{exportCancelling ? 'Cancelling WAV export…' : exportProgress === 0 ? 'Preparing WAV export…' : offlineRender ? 'Rendering WAV offline…' : 'Recording WAV in real time · keep this tab open'}</span>
      <progress aria-label="WAV export progress" max="1" value={exportProgress}></progress>
      <span class="export-percent">{Math.round(exportProgress * 100)}%</span>
      <button disabled={exportCancelling} onclick={cancelExport}>Cancel export</button>
    </div>
  {/if}

  {#if toastNotice}
    {#key toastNotice.id}
      <ToastNotice notice={toastNotice} onDismiss={dismissNotice} />
    {/key}
  {/if}

  <div class="workspace"
    style:--tracks-width={`${preferences.tracksWidth}px`}>

    {#if showSidebar}
    <aside class="tracks" id="instrument-sidebar" aria-label="Instruments">
      <div class="panel-heading">
        <h2>Instruments</h2>
        <div class="track-actions">
          <button onclick={addTrack} disabled={busy || project.tracks.length >= 64}
            title="Add track" aria-label="Add track"><ActionIcon name="add" /></button>
          <button class="duplicate-track" title="Duplicate selected track" aria-label="Duplicate selected track"
            disabled={busy || project.tracks.length >= 64} onclick={() => void copyTrack()}>{@render copyTrackIcon()}</button>
          <button onclick={() => deleteTrack()} disabled={busy || project.tracks.length <= 1}
            title="Remove selected track" aria-label="Remove selected track"><ActionIcon name="remove" /></button>
        </div>
      </div>

      {@render listeningControls()}
      <div class="tracks-scroll" aria-label="Instrument tracks and libraries">
        {#if project.audioTracks?.length}
          <div class="audio-list-title">Audio <button class="mini" disabled={busy} onclick={() => audioInput.click()} aria-label="Add audio track"><ActionIcon name="add" /></button></div>
          {#each project.audioTracks as audio (audio.id)}
            <div class="track" data-audio-id={audio.id}>
              <button class="track-select" disabled={transportLocked} onclick={() => focusAudio(audio)}>
                <span aria-hidden="true">∿</span><span>{audio.name}<small>{audio.clips.length} {audio.clips.length === 1 ? 'clip' : 'clips'} · {audio.volume}%</small></span>
              </button>
              <button class="mini" disabled={busy} aria-pressed={audio.muted} aria-label={`Mute ${audio.name}`}
                onclick={() => editAudioTrack(audio.id, { ...audio, muted: !audio.muted })}>M</button>
              <button class="mini" disabled={busy} aria-pressed={audio.solo} aria-label={`Solo ${audio.name}`}
                onclick={() => editAudioTrack(audio.id, { ...audio, solo: !audio.solo })}>S</button>
            </div>
          {/each}
        {/if}
        {#each project.tracks as track, index (track.id)}
          <div
            class="track"
            class:active={track.id === selected.id}
            class:reorder-before={reorderTarget?.id === track.id && reorderTarget.edge === 'before'}
            class:reorder-after={reorderTarget?.id === track.id && reorderTarget.edge === 'after'}
            ondragover={event => trackReorderOver(event, track.id)}
            ondragleave={event => leaveTrackReorder(event, track.id)}
            ondrop={event => dropTrackReorder(event, track.id)}
            role="group" aria-label={`${track.name} track controls`}
            oncontextmenu={event => openTrackContext(event, track.id)}
          >
            {#if !compact}
              <button class="track-reorder" draggable={!busy} disabled={busy}
                data-track-id={track.id} aria-haspopup="dialog"
                aria-label={`Reorder ${track.name}, track ${index + 1} of ${project.tracks.length}`}
                aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
                title="Drag to reorder, or use Alt+Up / Alt+Down. Click for track actions."
                ondragstart={event => beginTrackReorder(event, track.id)} ondragend={finishTrackReorder}
                onclick={event => openReorderActions(event, track.id)}
                onkeydown={event => {
                  if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey &&
                      (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
                    event.preventDefault();
                    event.stopPropagation();
                    void moveInstrument(track.id, event.key === 'ArrowUp' ? -1 : 1);
                  }
                }}><svg viewBox="0 0 10 18" width="10" height="18" aria-hidden="true"><path d="M2 3h1m4 0h1M2 9h1m4 0h1M2 15h1m4 0h1" stroke="currentColor" stroke-width="2" stroke-linecap="round" /></svg></button>
            {/if}
            <button
              class="track-select"
              disabled={transportLocked}
              draggable={!compact && !busy && workspaceView === 'arrangement'}
              title={!compact && workspaceView === 'arrangement' ? 'Drag onto this instrument’s timeline lane to place a section' : 'Select instrument'}
              ondragstart={(event) => beginTrackDrag(event, track)}
              ondragend={() => draggedTrackId = ''}
              onclick={() => selectTrack(track.id)}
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

            <button class="mini ghost-toggle" class:engaged={ghostIds.has(track.id)} disabled={transportLocked}
              title="Show reference notes" aria-label={`Ghost ${track.name}`} aria-pressed={ghostIds.has(track.id)}
              onclick={() => toggleGhost(track.id)}>G</button>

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

        <InstrumentLibrary {banks} {referencedBanks} bind:profileImport {profileStatus} profiling={!!profileController}
          probeLabel={noteName(profilePitch)+' · velocity '+profileVelocity} onProfiles={refresh=>void prepareProfiles(undefined,refresh)}
          onCancel={cancelProfiles} onClearProfiles={clearPresetCache} disabled={busy || catalogLoading}
          onImport={importBank} onRemove={removeBank} onAddMuseScore={addMuseScoreGeneral} />
      </div>
    </aside>

    {#if !compact}
      <PanelResize label="Instruments panel" width={preferences.tracksWidth}
        onResize={(tracksWidth) => changePreferences({ ...preferences, tracksWidth })} />
    {/if}
    {/if}

    <main class="center">
      {#snippet touchTools()}
        <div class="touch-edit-row" role="group" aria-label="Touch editing tools">
          {#if workspaceView === 'arrangement'}
            <button class:engaged={arrangementDrag && !busy} aria-pressed={arrangementDrag && !busy} disabled={busy}
              aria-label="Drag sections and clips" title="Drag to move or trim clips and draw loops. Turn off to scroll."
              onclick={() => { arrangementDrag = !arrangementDrag; editorTool = 'edit'; }}>Drag</button>
          {/if}
          <button class:engaged={editorTool === 'select'} aria-pressed={editorTool === 'select'} disabled={busy}
            onclick={() => { arrangementDrag = false; editorTool = editorTool === 'select' ? 'edit' : 'select'; }}>Select</button>
          <button disabled={busy} onclick={event => workspaceView === 'arrangement' ? void showArrangementActions(event) : showNoteActions()}>Actions</button>
          {#if workspaceView === 'editor'}
            <span>{editorTool === 'pan' ? 'Pan' : editorTool === 'select' ? 'Select' : 'Edit'}</span>
          {:else}
            <span class="touch-hint">{editorTool === 'pan' ? 'Pan only' : arrangementDrag && !busy ? 'Drag to edit' : 'Swipe to scroll'}</span>
          {/if}
        </div>
      {/snippet}
      {#if compact && workspaceView === 'editor'}
        {@render touchTools()}
      {/if}
      {#if workspaceView === 'arrangement'}
        {#key arrangementView}
          <ArrangementEditor
            onReview={ids=>openHumanize(ids.size?'Selected sections':'Arrangement',ids.size?ids:undefined)}
            {project} {compact} tools={touchTools} touchDrag={arrangementDrag && !busy} bind:sectionMenuOpen={arrangementActionsOpen} tool={editorTool} selectedId={selected.id} zoom={preferences.arrangementZoom} resetVersion={rewindVersion} memory={arrangementView}
            position={positionTick} {loop} {loopStart} {loopEnd} {colors}
            disabled={busy} seekDisabled={transportLocked} onZoom={zoomArrangement}
            onSeek={seek} onLoop={setLoopRegion} onSelectTrack={selectTrack} onOpenTrack={openTrackSection}
            onSelectSection={(id) => arrangementSectionId = id}
            onSoundboard={(id, sectionId) => { selectTrack(id); arrangementSectionId = sectionId; openSoundboard(); }}
            onChangeTrack={(track) => changeTrack(track.id, () => track)} onChangeTracks={changeArrangementTracks}
            {vocalRegion} onVoice={openVoice} bind:audioSelection onAudio={editAudioTrack}
            {draggedTrackId} onDropComplete={() => draggedTrackId = ''} onTempo={changeTempo}
            onMoveTempo={(from, to) => {
              const next = moveTempo(project, from, to);
              if (!busy && next !== project) commit(next);
            }}
            onError={(message) => error = message}
          />
        {/key}
      {:else}
        {#if !compact}
        <div class="editor-heading">
          {@render trackFields()}
          <button class="instrument-soundboard" aria-haspopup="dialog" onclick={openSoundboard}>Soundboard</button>
          {@render autoPanel()}

          <div class="segmented-controls editor-mode-switch" role="group" aria-label="Instrument editor mode">
            <button class:engaged={editorMode === 'simplified'} aria-pressed={editorMode === 'simplified'}
              onclick={() => editorMode = 'simplified'}>{selectedLayout === 'percussion' ? 'Drums' : selectedLayout === 'keyboard' ? 'Keyboard' : 'Editor'}</button>
            <button disabled={busy || catalogLoading} aria-haspopup="dialog" onclick={openPerformance}>Realistic</button>
            <button class:engaged={editorMode === 'score'} aria-pressed={editorMode === 'score'}
              onclick={() => editorMode = 'score'}>Scoresheet</button>
          </div>

          <button disabled={busy || (selected.instrument.isDrum && Boolean(selected.instrument.bankId))}
            title={selected.instrument.isDrum && selected.instrument.bankId ? 'Built-in rhythms require a General MIDI drum kit' : 'Generate notes for the selected instrument at the playback marker'}
            onclick={() => harmonyOpen = true}>{selected.instrument.isDrum ? 'Rhythm' : 'Chords'}</button>

          {#if selection.length || clipboard}
            <button class="desktop-note-actions" disabled={busy} onclick={() => showNoteActions()}>Actions{selection.length ? ` (${selection.length})` : ''}</button>
          {/if}

          <div class="editor-zoom">
            {#if editorMode === 'score'}
              <ZoomControls label="scoresheet" zoom={scoreZoom}
                minimum={MIN_SCORE_ZOOM} onZoom={zoomScore} fitPage={true} />
            {:else}
              <ZoomControls label="editor" zoom={gridZoom}
                minimum={MIN_EDITOR_ZOOM} onZoom={zoomEditor} />
            {/if}
          </div>
        </div>
        {/if}

        {#if editorMode === 'simplified'}
          {#key gridView}
            <GridEditor
              {autoDecisions} {compact} bind:step={gridStep} bind:length={gridLength} bind:fret={gridFret}
              tool={editorTool}
              zoom={gridZoom}
              onZoom={zoomEditor}
              resetVersion={rewindVersion} memory={gridView}
              initialPitch={lastPianoRollPitch}
              onPitchViewChange={key => lastPianoRollPitch = key}
              track={selected}
              {ghosts}
              totalTicks={gridTicks}
              measureTicks={barTicks(project)} boundaries={gridBoundaries} meter={project.timeSignature} meterChanges={project.meterChanges}
              playhead={editorPlayhead}
              disabled={busy}
              {selection}
              onSeek={seekSource}
              seekDisabled={transportLocked}
              onSelection={setSelection}
              onChange={changeNotes}
              onEditSelection={changeSelectedNotes}
              {noteReview} onNoteProperties={changeNoteProperties}
              velocityLocked={transportLocked || (playing && !engine?.liveVelocities)}
              onVelocityPreview={(id, values) => engine?.setVelocities(id, values)}
              onVelocityCommit={commitVelocities}
              {loop} loopRegions={editorLoopRegions} onLoop={setSourceLoopRegion}
              onPreview={preview}
              onContext={showNoteActions}
            />
          {/key}
        {:else}
          {#key scoreView}
            <ScoreEditor
              {compact} bind:length={scoreLength} bind:manualClef={scoreClef}
              bind:accidental={scoreAccidental} bind:drumKey={scoreDrumKey}
              tool={editorTool}
              zoom={scoreZoom}
              onZoom={zoomScore}
              resetVersion={rewindVersion} memory={scoreView}
              track={selected}
              projectName={project.name}
              totalTicks={editorTicks}
              measureTicks={barTicks(project)} boundaries={scoreBoundaries}
              meter={project.timeSignature} meterChanges={project.meterChanges}
              signature={project.keySignature ?? 'C'}
              playhead={editorPlayhead}
              disabled={busy}
              {selection}
              onSeek={seekSource}
              seekDisabled={transportLocked}
              onSelection={setSelection}
              onSignature={(keySignature) => commit({ ...project, keySignature })}
              onChange={changeNotes}
              onEditSelection={changeSelectedNotes}
              {noteReview} onNoteProperties={changeNoteProperties}
              onPreview={preview}
              onContext={showNoteActions}
            />
          {/key}
        {/if}
      {/if}
    </main>


  </div>

  {#if !compact}
  <footer>
    <div class="footer-status">
      <span class="autosave-status" class:save-failed={autosaveStatus === 'failed'} role="status" title="Local browser autosave is not a downloaded backup">{autosaveStatus === 'saved' ? 'Saved locally' : autosaveStatus === 'failed' ? 'Autosave failed · Save a file' : 'Local project'}</span>
      <span aria-hidden="true">·</span>
      <button
        class="quiet demo"
        onclick={() => void loadDemo()}
        disabled={busy || catalogLoading || recoveryBusy}
      >
        Load demo
      </button>

      <span class="status" title={`${project.tracks.length} instruments · ${noteCount.toLocaleString()} notes · ${project.bars} bars · ${formatDuration(tempo.secondsAt(totalTicks))}`}>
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
  {/if}
</div>

{#if fileDragActive && !scoreImportOpen && !commandReferenceOpen && !harmonyOpen && !theoryOpen && !noteActionsOpen && !mobileSettingsOpen && !soundboardOpen && !performanceOpen && !aboutOpen && !busy && !catalogLoading}
  <div class="workspace-file-drop" aria-hidden="true">
    <div>
      <strong>Drop audio, a project, score or SoundFont</strong>
      <small>WAV, MP3, .schreger, {import.meta.env.VITE_PUBLIC_RELEASE === '1' ? 'MIDI, MusicXML, MXL, SF2 or SF3' : 'MIDI, MusicXML, MXL, PDF, image, SF2 or SF3'}</small>
    </div>
  </div>
{/if}

 {#if healthOpen}
  <AudioHealth {engine} {loading} {ready} {playing} status={deviceStatus} history={deviceHistory}
    interruptions={interruptedCount} failures={failureCount} {initializationError}
    locked={transportLocked || catalogLoading} mode={audioMode} selectMode={selectAudioMode}
    device={healthDevice} onClose={()=>healthOpen=false} />
{/if}
{#if recorderOpen}
  <VoiceRecorder {engine} {project} position={positionTick} take={voiceTake}
    enable={initialize} {loading} audioError={error} onAdd={addVoice} onTake={take => voiceTake = take}
    onClose={() => recorderOpen = false} />
{/if}

{#if scoreImportOpen}
  <ScoreImport
    {project}
    {selected}
    {presets}
    options={instrumentOptions}
    marker={Math.round(sourceCursorTick)}
    {droppedScore}
    draggingFile={fileDragActive}
    onClose={closeScoreImport}
    onRestore={async copy => {
      if (!await replace(copy)) return false;
      error = '';
      storageError = '';
      return true;
    }}
    onImport={commitScoreImport}
  />
{/if}


{#if aboutOpen}
  <About onClose={() => aboutOpen = false} />
{/if}

{#if commandReferenceOpen}
  <CommandReference onClose={() => commandReferenceOpen = false} />
{/if}

{#if harmonyOpen}
  <HarmonyPanel {project} instrument={selected.instrument} tracks={project.tracks} selectedId={selected.id} meter={sourceMarkerMeasure.meter}
    marker={Math.round(sourceCursorTick)} maxTicks={ticksForBars(project, MAX_PROJECT_BARS)}
    onInsert={insertHarmony} onClose={() => harmonyOpen = false} />
{/if}

{#if theoryOpen}
  <TheoryReference onClose={() => theoryOpen = false} />
{/if}

{#if trackContext}
  {#key trackContext}
    <ContextMenu point={trackContext.point} label={project.tracks.find(track => track.id === trackContext?.trackId)?.name ?? 'Instrument'}
      actions={trackContextActions(trackContext.trackId)} onClose={() => trackContext = null} />
  {/key}
{/if}

{#if noteActionsOpen && noteContext}
  {#key noteContext}
    <ContextMenu point={noteContext} label="Grid actions"
      actions={noteContextActions(noteContext.tick)} onClose={closeNoteActions} />
  {/key}
{:else if noteActionsOpen}
  <NoteActions {project} onReevaluate={reevaluateSelected} track={selected} engine={ready ? engine : undefined} {initialize} disabled={busy || catalogLoading}
    onBalanced={(snapshot,notes)=>snapshot===project && changeTrack(selected.id,track=>({...track, notes}))}
    instrument={selected.instrument} notes={selectedNotes} marker={sourceCursorTick} canPaste={Boolean(clipboard)}
    onCopy={copySelection} onCut={cutSelection} onPaste={() => clipboard && pastePattern(clipboard)}
    onDuplicate={duplicateSelection} onSplit={() => splitNotes()} onDelete={deleteSelection}
    onClear={() => setSelection([])} onAll={selectAll} defaultStep={gridStep} onAdjust={adjustSelection}
    previewAdjustment={adjustment => adjustNotes(selected.notes, new Set(selection), fingeringPatch(selected), adjustment, tempo, workingTicks)}
    onClose={closeNoteActions} />
{/if}

{#if compact && mobileSettingsOpen}
  <MobileSettings category={mobileCategory} onCategory={navigateMobileSettings}
    onClose={closeMobileSettings} notice={error || storageError}>
    {#if mobileCategory === 'project'}
      <label>Project name
        <input aria-label="Project name" maxlength="200" value={project.name} disabled={busy}
          onchange={(event) => commit({ ...project, name: event.currentTarget.value.trim() || 'Untitled' })} />
      </label>
      <small class="autosave-status" class:save-failed={autosaveStatus === 'failed'}>{autosaveStatus === 'saved' ? 'Saved locally' : autosaveStatus === 'failed' ? 'Autosave failed · Save a file' : 'Local project'}</small>
      <small>{project.tracks.length} instruments · {noteCount.toLocaleString()} notes · {project.bars} bars · {formatDuration(tempo.secondsAt(totalTicks))}</small>
      <div class="settings-buttons">{@render projectFiles()}</div>
      <div class="settings-buttons">{@render importExport()}
        <button disabled={busy} onclick={() => audioInput.click()}>Import audio</button>
        <button disabled={busy || catalogLoading} onclick={openVoice}>Voice recorder</button>
      </div>
      <div class="settings-buttons">
        <button onclick={undo} disabled={busy || !past.length}>Undo</button>
        <button onclick={redo} disabled={busy || !future.length}>Redo</button>
      </div>
    {:else if mobileCategory === 'arrangement'}
      {@render transportFields('arrangement')}
      <small>Playback position: {formatDuration(elapsed)}</small>
      {@render arrangementReview()}
      <button onclick={event => void showArrangementActions(event)}>Section actions</button>
      {@render selectionToggle()}
    {:else if mobileCategory === 'instrument'}
      {@render trackFields()}
      {@render durationFields('editor')}
      <label>Editor
        <select value={editorMode} onchange={(event) => editorMode = event.currentTarget.value === 'score' ? 'score' : 'simplified'}>
          <option value="simplified">{selectedLayout === 'percussion' ? 'Drums' : selectedLayout === 'keyboard' ? 'Keyboard' : 'Editor'}</option>
          <option value="score">Scoresheet</option>
        </select>
      </label>
      <button disabled={busy || catalogLoading} onclick={openPerformance}>Realistic · Play and record</button>
      <label>
        <SelectionVelocity notes={selected.notes} {selection} disabled={busy} onEditSelection={changeSelectedNotes} />
      </label>
      {@render autoPanel()}
      <SelectionArticulation track={selected} {selection} disabled={busy} {noteReview} onNoteProperties={changeNoteProperties} />
      {#if editorMode === 'simplified'}
        <label>Snap
          <select bind:value={gridStep} disabled={busy}>
            <GridDivisions />
          </select>
        </label>
        <label>Default note length
          <select bind:value={gridLength} disabled={busy}>
            <GridDivisions includeLong />
          </select>
        </label>
        {#if selectedLayout === 'tablature' || selectedLayout === 'strings'}
          <label>{selectedLayout === 'tablature' ? 'Fret' : 'Semitones above open string'}
            <input type="number" min="0" max="24" value={gridFret} disabled={busy}
              onchange={(event) => gridFret = readInteger(event.currentTarget, 0)} />
          </label>
        {/if}
      {:else}
        <label>Default note length
          <select bind:value={scoreLength} disabled={busy}>
            {#each DURATIONS as duration}<option value={duration.ticks}>{duration.label}</option>{/each}
          </select>
        </label>
        {#if selected.instrument.isDrum}
          <label>Drum
            <select bind:value={scoreDrumKey} disabled={busy}>
              {#each rowsFor(selected.instrument, selected.notes) as drum}<option value={drum.key}>{drum.label}</option>{/each}
            </select>
          </label>
        {:else}
          <label>Clef
            <select bind:value={scoreClef}>
              <option value="auto">Auto</option><option value="treble">Treble</option><option value="bass">Bass</option><option value="alto">Alto</option>
            </select>
          </label>
          <label>Key signature
            <select value={project.keySignature ?? 'C'} disabled={busy} onchange={(event) => commit({ ...project, keySignature: event.currentTarget.value })}>
              {#each KEY_SIGNATURES as key}<option value={key}>{key}</option>{/each}
            </select>
          </label>
          <label>Accidental
            <select bind:value={scoreAccidental} disabled={busy}>
              <option value="">Key signature</option><option value="#">Sharp ♯</option><option value="b">Flat ♭</option><option value="n">Natural ♮</option>
            </select>
          </label>
        {/if}
        {#if selectedNotes.length}
          <div class="settings-buttons">
            <button disabled={busy} onclick={() => applyScoreDefaults('length')}>Apply length</button>
            {#if !selected.instrument.isDrum}<button disabled={busy} onclick={() => applyScoreDefaults('accidental')}>Apply accidental</button>{/if}
          </div>
        {/if}
      {/if}
      {@render selectionToggle()}
      <button disabled={busy || (selected.instrument.isDrum && Boolean(selected.instrument.bankId))} onclick={showHarmony}>
        {selected.instrument.isDrum ? 'Rhythm' : 'Chords / progressions'}
      </button>
      <button disabled={busy} onclick={() => { closeMobileSettings(); if (workspaceView !== 'editor') switchWorkspace('editor'); showNoteActions(); }}>Note actions</button>
      <InstrumentLibrary {banks} {referencedBanks} bind:profileImport {profileStatus} profiling={!!profileController}
          probeLabel={noteName(profilePitch)+' · velocity '+profileVelocity} onProfiles={refresh=>void prepareProfiles(undefined,refresh)}
          onCancel={cancelProfiles} onClearProfiles={clearPresetCache} disabled={busy || catalogLoading} onImport={importBank} onRemove={removeBank} onAddMuseScore={addMuseScoreGeneral} />
    {:else if mobileCategory === 'sound'}
      <button onclick={openSoundboard}>Open Soundboard</button>
      <button onclick={showHealth}>Audio Health</button>
      <button disabled={busy} onclick={() => audioInput.click()}>Import audio</button>
      <button disabled={busy || catalogLoading} onclick={openVoice}>Voice recorder</button>
    {:else if mobileCategory === 'application'}
      {@render applicationSettings()}
      <button onclick={showCommands}>Commands and shortcuts</button>
    {/if}
  </MobileSettings>
{/if}

{#if soundboardOpen}
  <Soundboard score={project} {playbackSound} onPlaybackSound={changePlaybackSound} {selection} bind:reference onPerformance={next=>{engine?.stopPreview();commit(next);}} onSpace={changeSpace} {presets} onImpact={changeImpact} onSustained={changeSustained} initialKey={selectedNotes[0]?.key}
    onFamily={family=>{ engine?.stopPreview(); changeTrack(selected.id,t=>changeFamily(t,family)); }}
    onArticulation={changeArticulation} initialArticulation={selectedNotes[0]?.articulation} onPreset={changeRealism} onMaster={changeMaster} onEffects={changeEffects}
    onFeel={feel => { engine?.stopPreview(); changeTrack(selected.id, track => ({ ...track, feel })); }}
    onVariation={variation => { engine?.stopPreview(); changeTrack(selected.id, track => ({ ...track, variation })); }}
    onDrumRoom={changeDrumRoom} onDrumClarity={v=>commit(updateTrack(project, selected.id, t=>({...t, drumClarity:v})), true)}
    onInstrumentEffects={changeInstrumentEffects} name={selected.name} trackId={selected.id} track={soundboardTrack} project={soundboardProject} marker={soundboardMarker} settings={soundboardTrack.sound}
    sections={soundSections} sectionId={soundSection?.id ?? null} onScope={changeSoundScope} onInherit={resetSectionSound}
    sectionCustomized={Boolean(soundSection?.sound || soundSection?.automation)}
    onAutomation={changeAutomation} onUndo={() => soundboardHistory('undo')} onRedo={() => soundboardHistory('redo')} canUndo={past.length > 0} canRedo={future.length > 0}
    engine={ready ? engine : undefined} {playing} {showPause} disabled={transportLocked} repetitionDisabled={busy}
    canEnable={!transportLocked && !catalogLoading} notice={error || storageError}
    onEnable={() => void initialize()} onAudition={auditionSound}
    onPlay={() => void toggleMobilePlayback()} onStop={stop}
    onPreview={previewSound}
    onChange={changeSound} onClose={closeSoundboard} />
{/if}


<!-- These dialogs stay mounted in Arrangement and when the phone settings close. -->
  {#key viewKey}
    <InterpretationPanel bind:this={interpretationPanel} {project} track={selected} {selection} digest={engine?.generalDigest??(catalogDigest||undefined)} rate={engine?.voiceContext.sampleRate??48000}
      status={analysisMessage} disabled={busy || catalogLoading} {ready} onInitialize={initialize}
      onRetry={()=>{unavailable=new Set();}}
      onChange={next=>{engine?.stopPreview();changeTrack(selected.id,()=>next);}}
      onAll={mode=>{engine?.stopPreview();commit({...project,tracks:project.tracks.map(t=>withInterpretation(t,mode))});}}
      onHear={n=>noteReview.hear(automaticVoice(selected,noteReview.digest,noteReview.rate),n)}/>
  {/key}
  {#if !selected.instrument.isDrum}
    {#key viewKey}
      <EnhancementPanel bind:this={enhancementPanel} {engine} {project} onActivity={value=>enhancing=value} track={selected} bank={banks.find(b=>b.id===(selected.instrument.bankId??'generaluser'))}
        digest={selected.instrument.bankId??engine?.generalDigest??''} {ready}
        disabled={busy || catalogLoading || !!profileController} {initialize} source={analysisSource}
        onChange={(next,keepPreview)=>{if(!keepPreview)engine?.stopPreview();return changeTrack(selected.id,()=>next);}}
        onHear={()=>preview(profilePitch,profileVelocity,profileNote?.articulation,profileNote?.fingering?.string,profileNote?.actions,profileNote,'tuned')}
        onAdvanced={openSoundboard}/>
    {/key}
  {/if}
{#if human}
  <HumanizePanel {project} track={selected} initial={human} {selection} {banks} device={healthDevice}
    position={selected.sections?positionTick:sourceCursorTick}
    locked={lockedForMatch} onApply={applyReviewed} onClose={()=>human=undefined}
    enhancement={enhancementPanel?.menuState()} onReview={openRebuild}
    onCompare={()=>openBalance('presets')} onBalance={()=>openBalance('mix')}
    onInterpret={()=>interpretationPanel?.open()} onEnhance={()=>enhancementPanel?.open()} />
{/if}
{#if rebuild}
  <Reevaluate {project} track={selected} initial={rebuild} device={healthDevice}
    digest={engine?.generalDigest??catalogDigest} rate={engine?.voiceContext.sampleRate??48000}
    locked={lockedForMatch} onApply={applyReviewed} onClose={()=>rebuild=undefined}/>
{/if}
{#if balanceTab}
  <BalancePanel {project} track={selected} {selection} {banks} device={healthDevice} tab={balanceTab}
    position={positionTick} voiceActive={!!voiceTake?.enabled}
    onApply={applyReviewed} onClose={()=>balanceTab=undefined}/>
{/if}

{#if performanceOpen}
  <PerformanceEditor {project} track={selected} octave={performanceOctave} onOctaveChange={value => performanceOctave = value} marker={performanceMarker} arrangementMarker={performanceArrangementMarker}
    engine={ready ? engine : undefined} canEnable={!transportLocked && !catalogLoading}
    {listeningMode} {ghostIds} notice={error || storageError} onEnable={initialize} onKeep={keepPerformance}
    onClose={() => performanceOpen = false} />
{/if}

<style>
  .gesture-replay {
    position:fixed; z-index:12; right:12px; bottom:calc(40px + env(safe-area-inset-bottom,0px));
    display:flex; gap:3px; max-width:calc(100vw - 24px);
    background:var(--panel); border-radius:7px; padding:3px; box-shadow:0 2px 12px #0004;
  }
  .gesture-replay button:first-child { border-color:var(--accent); background:var(--active-bg); }
  .gesture-replay button { min-height:32px; min-width:32px; font-size:12px; }
</style>
