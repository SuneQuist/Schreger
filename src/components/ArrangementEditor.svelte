<script lang="ts">
  import { formatNumber, readDisplayedNumber } from '../ui/numbers';
  import { tick, untrack, type Snippet } from 'svelte';
  import { formatDuration } from '../core/duration';
  import { TempoMap, tempoDestination } from '../core/tempo';
  import { PPQ, MIN_BPM, MAX_BPM, barTicks, barBoundaries, measureAt, clamp, songTicks, type ArrangementSection, type Project, type Track } from '../core/project';
  import {
    SECTION_SNAP, TRACK_DRAG_TYPE, MAX_ARRANGEMENT_PREVIEW_NOTES, MAX_SECTION_PREVIEW_NOTES, addSection, editSection, sectionEntries, removeSections,
    placeInstrumentSection, continuationSourceStart, canContinueInstrument, renameSection, sectionBounds, sectionEnd, sectionsForTrack, splitSection,
    type SectionEdit, type SectionPlacement
  } from '../core/arrangement';
  import { arrangementShortcut, arrangementWidth, MIN_ARRANGEMENT_ZOOM, zoomForRange, type EditorTool } from '../core/timeline';
  import { browseTimeline, timelineViewport } from '../ui/timeline-viewport';
  import type { WorkspaceView } from '../ui/workspace-views';
  import { touchHold } from '../ui/touch-gestures';
  import { createNoteWindowReader, sectionSourceStart } from '../core/arrangement-render';
  import SectionPlacementDialog from './SectionPlacementDialog.svelte';
  import SectionPreview from './SectionPreview.svelte';
  import AudioLane from './AudioLane.svelte';
  import { clipEnd, splitAudio, type AudioSelection } from '../core/audio-clips';
  import type { AudioTrack } from '../core/project';
  import TimelineRuler from './TimelineRuler.svelte';
  import TimelinePosition from './TimelinePosition.svelte';
  import ZoomControls from './ZoomControls.svelte';
  import ContextMenu from './ContextMenu.svelte';
  import { isTouchContext, type TimelineContext, type ContextAction } from '../ui/context-menu';

  let { project, onReview, compact = false, touchDrag = false, tools, sectionMenuOpen = $bindable(false), tool = 'edit', selectedId, zoom, resetVersion, memory, position, loop, loopStart, loopEnd,
    disabled, seekDisabled, colors, onZoom, onSeek, onLoop, onSelectTrack, onOpenTrack,
    onChangeTrack, onChangeTracks, onSelectSection, onSoundboard, draggedTrackId, onDropComplete, onTempo, onMoveTempo, onVoice, vocalRegion, audioSelection = $bindable(null), onAudio, onError }: {
    project: Project;
    onReview:(ids:Map<string,Set<string>>)=>void;
    compact?: boolean;
    touchDrag?: boolean;
    tools?: Snippet;
    sectionMenuOpen?: boolean;
    tool?: EditorTool;
    selectedId: string;
    zoom: number;
    resetVersion: number;
    memory?: WorkspaceView;
    position: number;
    loop: boolean;
    loopStart: number;
    loopEnd: number;
    disabled: boolean;
    seekDisabled: boolean;
    colors: string[];
    onZoom: (zoom: number) => void;
    onSeek: (tick: number) => void;
    onLoop: (start: number, end: number) => void;
    onSelectTrack: (id: string) => void;
    onOpenTrack: (id: string, sourceTick: number, sectionId: string) => void;
    onSelectSection: (id: string | null) => void;
    onSoundboard: (trackId: string, sectionId: string | null) => void;
    onChangeTrack: (track: Track) => boolean;
    onChangeTracks: (tracks: Track[]) => boolean;
    draggedTrackId: string;
    onDropComplete: () => void;
    vocalRegion?: { start: number; end: number };
    onVoice: () => void;
    audioSelection?: AudioSelection | null;
    onAudio: (id: string, value: AudioTrack | null) => boolean;
    onMoveTempo: (origin: number, destination: number) => void;
    onTempo: (tick: number, bpm: number | null) => void;
    onError: (message: string) => void;
  } = $props();

  // Scrolling has priority on touch screens until the user chooses Drag.
  // A mouse or stylus can still move a section in either layout.
  let nativeTouch = $derived(compact && !touchDrag && tool !== 'pan');
  let touchTap = false;
  $effect(() => {
    const node = viewport;
    let x = 0, y = 0, left = 0, max = 0;
    function pointer(event: PointerEvent) {
      touchTap = event.type === 'pointerdown' && event.pointerType === 'touch' && nativeTouch;
    }
    function start(event: TouchEvent) {
      if (event.touches.length === 1) {
        x = event.touches[0].clientX;
        y = event.touches[0].clientY;
        left = node.scrollLeft;
        max = node.scrollWidth - node.clientWidth;
      } else if (nativeTouch) {
        // Only a second finger transfers scrolling to the pinch controller.
        // Leave the native one-finger scroll path entirely passive.
        node.addEventListener('touchmove', pinch, { passive: false });
      }
    }
    function pinch(event: TouchEvent) {
      if (event.touches.length > 1 && event.cancelable) event.preventDefault();
    }
    function end(event: TouchEvent) {
      if (event.touches.length < 2) node.removeEventListener('touchmove', pinch);
    }
    function move(event: TouchEvent) {
      if (!following) return;
      if (event.touches.length > 1) {
        following = false;
      } else if (event.touches.length === 1 && (nativeTouch || tool === 'pan')) {
        // Vertical swipes through tracks keep following playback. Touch
        // events outlive pointercancel during a native horizontal scroll.
        const dx = x - event.touches[0].clientX;
        const dy = y - event.touches[0].clientY;
        if (Math.abs(dx) > Math.max(8, Math.abs(dy)) && (dx < 0 ? left > 0 : left < max))
          following = false;
      }
    }
    node.addEventListener('pointerdown', pointer, true);
    node.addEventListener('pointercancel', pointer, true);
    node.addEventListener('touchstart', start, { passive: true });
    node.addEventListener('touchmove', move, { passive: true });
    node.addEventListener('touchend', end, { passive: true });
    node.addEventListener('touchcancel', end, { passive: true });
    return () => {
      node.removeEventListener('pointerdown', pointer, true);
      node.removeEventListener('pointercancel', pointer, true);
      node.removeEventListener('touchstart', start);
      node.removeEventListener('touchmove', pinch);
      node.removeEventListener('touchmove', move);
      node.removeEventListener('touchend', end);
      node.removeEventListener('touchcancel', end);
    };
  });

  let viewportWidth = $state(0);
  let viewport!: HTMLDivElement;
  let following = $state(untrack(() => memory?.following ?? true));
  let observedResetVersion = untrack(() => resetVersion);

  $effect(() => {
    if (resetVersion !== observedResetVersion) {
      observedResetVersion = resetVersion;
      following = true;
    }
  });

  function reviewSelection(){
    const ids=new Map<string,Set<string>>();
    const readers=new Map<string,ReturnType<typeof createNoteWindowReader>>();
    for(const {lane,section} of selectedEntries){
      const part=ids.get(lane.track.id)??new Set<string>();
      const start=sectionSourceStart(section);
      const read=readers.get(lane.track.id)??createNoteWindowReader(lane.track.notes);
      readers.set(lane.track.id,read);
      for(const n of read(start,section.duration,start))part.add(n.id);
      ids.set(lane.track.id,part);
    }
    sectionMenuOpen=false;
    onReview(ids);
  }

  function browse(tickPosition: number) {
    following = false;
    browseTimeline(viewport, tickPosition * scale);
  }

  async function fit() {
    const sections: {start:number;duration:number}[] = lanes.flatMap(lane => lane.sections);
    for (const track of project.audioTracks ?? [])
      for (const clip of track.clips) sections.push({ start:clip.tick, duration:clipEnd(map,clip)-clip.tick });
    if (vocalRegion) sections.push({ start:vocalRegion.start, duration:vocalRegion.end-vocalRegion.start });
    const range = sections.length ? {
      start: Math.min(...sections.map(section => section.start)),
      end: Math.max(...sections.map(section => section.start + section.duration))
    } : { start: 0, end: totalTicks };

    following = false;
    onZoom(zoomForRange(arrangementWidth(project.bars, viewportWidth, 100) / totalTicks,
      viewportWidth, range, MIN_ARRANGEMENT_ZOOM));
    await tick();
    browse(range.start);
  }
  let content!: HTMLDivElement;
  interface SectionSelection {
    trackId: string;
    sectionId: string;
  }

  let selection = $state.raw<SectionSelection[]>([]);
  let selectedTempo = $state<number | null>(null);
  let tempoValue = $state(120);
  let context = $state.raw<TimelineContext | null>(null);
  let placement = $state.raw<{ trackId: string; tick: number } | null>(null);

  let measureTicks = $derived(barTicks(project));
  let totalTicks = $derived(songTicks(project));
  let map = $derived(new TempoMap(project));
  let duration = $derived(formatDuration(map.secondsAt(totalTicks)));
  let boundaries = $derived(barBoundaries(project, project.bars));
  let beatTicks = $derived(PPQ * 4 / measureAt(project, Math.min(position, totalTicks - 1)).meter[1]);
  let width = $derived(arrangementWidth(project.bars, viewportWidth, zoom));
  let scale = $derived(width / totalTicks);
  let sourceLanes = $derived(project.tracks.map(track => {
    const sections = sectionsForTrack(track, measureTicks, totalTicks, boundaries);
    return { track, sections };
  }));
  let previewLimit = $derived(Math.min(MAX_SECTION_PREVIEW_NOTES, Math.floor(MAX_ARRANGEMENT_PREVIEW_NOTES /
    Math.max(1, sourceLanes.reduce((count, lane) => count + lane.sections.length, 0)))));
  let lanes = $derived(sourceLanes.map(lane => ({
    ...lane, entries: sectionEntries(lane.track, lane.sections, previewLimit)
  })));
  let placementLane = $derived(lanes.find(lane => lane.track.id === placement?.trackId));
  let selectedLane = $derived(lanes.find(lane => lane.track.id === selectedId));
  let selectedEntries = $derived.by(() => {
    return lanes.flatMap(lane => {
      const ids = new Set(selection.filter(item => item.trackId === lane.track.id).map(item => item.sectionId));

      return lane.sections.filter(section => ids.has(section.id)).map(section => ({ lane, section }));
    });
  });
  let selectedSection = $derived(selectedEntries.length === 1 && selectedEntries[0].lane.track.id === selectedId
    ? selectedEntries[0].section
    : undefined);

  $effect(() => {
    onSelectSection(selectedSection?.id ?? null);
  });

  interface Gesture {
    pointer: number;
    clientX: number;
    scale: number;
    track: Track;
    sections: ArrangementSection[];
    section: ArrangementSection;
    edit: SectionEdit;
    delta: number;
  }

  let gesture = $state.raw<Gesture | null>(null);
  let draft = $derived(gesture ? sectionBounds(
    gesture.sections, gesture.section.id, gesture.edit, gesture.delta, totalTicks
  ) : null);

  function percent(tick: number): number {
    return clamp(tick / totalTicks * 100, 0, 100);
  }

  function snap(tick: number): number {
    return Math.round(tick / SECTION_SNAP) * SECTION_SNAP;
  }

  function tickAt(clientX: number): number {
    const bounds = content.getBoundingClientRect();
    const fraction = (clientX - bounds.left) / Math.max(1, bounds.width);

    return clamp(snap(fraction * totalTicks), 0, totalTicks);
  }

  function isSelected(trackId: string, sectionId: string): boolean {
    return selection.some(item => item.trackId === trackId && item.sectionId === sectionId);
  }

  function selectSection(track: Track, section: ArrangementSection, additive = false) {
    audioSelection = null;
    onSelectTrack(track.id);

    const item = { trackId: track.id, sectionId: section.id };

    if (!additive) {
      selection = [item];
    } else if (isSelected(track.id, section.id)) {
      selection = selection.filter(selected => selected.trackId !== track.id || selected.sectionId !== section.id);
    } else {
      selection = [...selection, item];
    }
  }

  function openSection(trackId: string, section: ArrangementSection) {
    onOpenTrack(trackId, sectionSourceStart(section), section.id);
  }

  function begin(event: PointerEvent, track: Track, sections: ArrangementSection[], section: ArrangementSection) {
    if (tool === 'pan' || !event.isPrimary || event.button !== 0 || (nativeTouch && event.pointerType === 'touch'))
      return;

    if (event.ctrlKey || event.metaKey || tool === 'seek') {
      event.preventDefault();

      if (!seekDisabled)
        onSeek(tickAt(event.clientX));

      return;
    }

    const additive = event.shiftKey || tool === 'select';

    if (additive || !isSelected(track.id, section.id))
      selectSection(track, section, additive);
    else
      onSelectTrack(track.id);

    if (additive || disabled)
      return;

    const button = event.currentTarget as HTMLButtonElement;
    const bounds = button.getBoundingClientRect();
    const edgeWidth = Math.min(event.pointerType === 'touch' ? 18 : 9, bounds.width / 4);
    const offset = event.clientX - bounds.left;
    const edit: SectionEdit = offset < edgeWidth ? 'start' : offset > bounds.width - edgeWidth ? 'end' : 'move';

    gesture = {
      pointer: event.pointerId,
      clientX: event.clientX,
      scale: width / totalTicks,
      track,
      sections,
      section,
      edit,
      delta: 0
    };

    button.setPointerCapture(event.pointerId);
  }

  function move(event: PointerEvent) {
    if (!gesture || gesture.pointer !== event.pointerId)
      return;

    const distance = event.clientX - gesture.clientX;
    const delta = Math.abs(distance) < 3 ? 0 : snap(distance / gesture.scale);

    gesture = { ...gesture, delta };
  }

  function finish(event: PointerEvent) {
    if (!gesture || gesture.pointer !== event.pointerId)
      return;

    const active = gesture;
    const distance = event.clientX - active.clientX;
    const delta = Math.abs(distance) < 3 ? 0 : snap(distance / active.scale);

    gesture = null;

    if (disabled || !delta || project.tracks.find(track => track.id === active.track.id) !== active.track)
      return;

    perform(() => editSection(active.track, active.sections, active.section.id, active.edit, delta, totalTicks));
  }

  function perform(operation: () => Track): boolean {
    if (disabled)
      return false;

    try {
      const next = operation();
      const previous = project.tracks.find(track => track.id === next.id);

      if (next === previous)
        return false;

      return onChangeTrack(next);
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));

      return false;
    }
  }

  function addAt(track: Track, sections: ArrangementSection[], tick: number) {
    onSelectTrack(track.id);

    let added: ArrangementSection | undefined;

    const success = perform(() => {
      const measure = measureAt(project, tick);
      const next = addSection(track, sections, tick, measure.end - measure.start, totalTicks);
      added = next.sections!.find(section => section.start === tick);

      return next;
    });

    if (success && added)
      selectSection(track, added);
  }

  function laneClick(event: MouseEvent, track: Track) {
    if (tool === 'pan')
      return;

    if (event.ctrlKey || event.metaKey || tool === 'seek') {
      if (!seekDisabled)
        onSeek(tickAt(event.clientX));

      return;
    }

    audioSelection = null;
    onSelectTrack(track.id);

    if (!event.shiftKey && tool !== 'select')
      selection = [];
  }

  function editSelected(edit: SectionEdit, delta: number) {
    const lane = selectedLane;
    const section = selectedSection;

    if (!lane || !section || !Number.isFinite(delta) || delta === 0)
      return;

    perform(() => editSection(lane.track, lane.sections, section.id, edit, delta, totalTicks));
  }

  function rename(name: string) {
    const lane = selectedLane;
    const section = selectedSection;

    if (lane && section)
      perform(() => renameSection(lane.track, lane.sections, section.id, name));
  }

  function split() {
    splitAt(snap(position));
  }

  function splitAt(tick: number) {
    if (disabled || !selectedEntries.length)
      return;

    const changed: Track[] = [];

    try {
      for (const lane of lanes) {
        const section = lane.sections.find(candidate =>
          isSelected(lane.track.id, candidate.id) && tick > candidate.start && tick < sectionEnd(candidate));

        if (section)
          changed.push(splitSection(lane.track, lane.sections, section.id, tick));
      }

      if (!changed.length)
        throw Error('Place the marker inside a selected section.');

      onChangeTracks(changed);
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    }
  }

  function remove() {
    if (disabled || !selectedEntries.length)
      return;

    const changed = lanes.flatMap(lane => {
      const ids = new Set(lane.sections.filter(section => isSelected(lane.track.id, section.id)).map(section => section.id));

      return ids.size ? [removeSections(lane.track, lane.sections, ids)] : [];
    });

    if (onChangeTracks(changed))
      selection = [];
  }

  function keyboard(event: KeyboardEvent) {
    if (event.defaultPrevented || disabled || document.querySelector('dialog[open]'))
      return;

    const target = event.target instanceof Element ? event.target : null;
    const editingControl = target?.closest(
      'input, textarea, select, [contenteditable=true], dialog[open], details[name="toolbar-menu"]'
    );
    const shortcut = arrangementShortcut(
      event.key, event.ctrlKey || event.metaKey || event.altKey, Boolean(editingControl)
    );

    if (shortcut === 'clear') {
      ignoreTempoClick = !!tempoDrag;
      tempoDrag = null;
      tempoFeedback = '';
      audioSelection = null;
      selection = [];

      return;
    }

    if (shortcut && audioSelection) {
      const track = project.audioTracks?.find(t => t.id === audioSelection?.trackId);
      const clip = track?.clips.find(c => c.id === audioSelection?.clipId);
      if (!track || !clip) return;
      event.preventDefault();
      if (event.repeat) return;
      try {
        const next = shortcut === 'split' ? splitAudio(project,track,clip,position)
          : { ...track, clips:track.clips.filter(c => c.id !== clip.id) };
        if (next !== track) onAudio(track.id,next);
      } catch (error) { onError(String(error)); }
      return;
    }
    if (!shortcut || !selectedEntries.length)
      return;

    event.preventDefault();

    if (event.repeat)
      return;

    if (shortcut === 'split')
      split();
    else
      remove();
  }

  function desktopContext(event: MouseEvent, track: Track, section?: ArrangementSection) {
    event.preventDefault();
    if (isTouchContext(event) || disabled || gesture || tool === 'pan')
      return;

    sectionMenuOpen = false;
    if (section && !isSelected(track.id, section.id))
      selectSection(track, section);
    else
      onSelectTrack(track.id);

    context = { clientX: event.clientX, clientY: event.clientY, tick: tickAt(event.clientX) };
  }

  function selectAllSections() {
    selection = lanes.flatMap(lane => lane.sections.map(section => ({
      trackId: lane.track.id, sectionId: section.id
    })));
  }

  function contextActions(at: number): ContextAction[] {
    return [
      { label: 'Set indicator here', disabled: seekDisabled, run: () => onSeek(at) },
      { label: 'Select all', disabled: !lanes.some(lane => lane.sections.length), run: selectAllSections },
      { label: 'Clear selection', disabled: !selectedEntries.length, run: () => selection = [] },
      { label: 'Split here', disabled: !selectedEntries.some(({ section }) => at > section.start && at < sectionEnd(section)), run: () => splitAt(at) }
    ];
  }

  function dragOver(event: DragEvent, trackId: string) {
    if (disabled || draggedTrackId !== trackId || !event.dataTransfer?.types.includes(TRACK_DRAG_TYPE))
      return;

    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  }

  function placeAt(track: Track, sections: ArrangementSection[], tick: number, mode?: SectionPlacement) {
    if (!mode && continuationSourceStart(sections, tick) !== undefined &&
        !sections.some(section => tick >= section.start && tick < sectionEnd(section))) {
      placement = { trackId: track.id, tick };
      return;
    }
    const sourceId = selection.find(item => item.trackId === track.id)?.sectionId;
    let added: ArrangementSection | undefined;
    const success = perform(() => {
      const measure = measureAt(project, tick);
      const next = placeInstrumentSection(track, sections, sourceId, tick, measure.end - measure.start, totalTicks, mode ?? 'restart');
      added = next.sections!.find(section => section.start === tick);
      return next;
    });
    if (success && added) selectSection(track, added);
  }

  function confirmPlacement(mode: SectionPlacement) {
    const target = placement;
    const lane = placementLane;
    placement = null;
    if (target && lane) placeAt(lane.track, lane.sections, target.tick, mode);
  }

  function dropInstrument(event: DragEvent, track: Track, sections: ArrangementSection[]) {
    if (disabled || draggedTrackId !== track.id || event.dataTransfer?.getData(TRACK_DRAG_TYPE) !== track.id)
      return;

    event.preventDefault();

    try {
      placeAt(track, sections, tickAt(event.clientX));
    } finally {
      onDropComplete();
    }
  }

  type TempoDrag = { pointer: number; x: number; origin: number; target: number; moved: boolean };
  let tempoDrag = $state<TempoDrag | null>(null);
  let ignoreTempoClick = false;
  let tempoFeedback = $state('');

  function tempoPreview(origin: number) {
    return tempoDrag?.origin === origin && tempoDrag.moved ? tempoDrag.target : origin;
  }

  function startTempo(e: PointerEvent, origin: number) {
    if (disabled || tool === 'pan' || e.button !== 0 || tempoDrag || (nativeTouch && e.pointerType === 'touch')) return;
    ignoreTempoClick = false;
    tempoFeedback = '';
    tempoDrag = { pointer: e.pointerId, x: e.clientX, origin, target: origin, moved: false };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }

  function previewTempo(e: PointerEvent) {
    const drag = tempoDrag;
    if (!drag || drag.pointer !== e.pointerId) return;
    const dx = e.clientX - drag.x;
    if (!drag.moved && Math.abs(dx) < 4) return;
    drag.moved = true;
    const delta = dx * totalTicks / Math.max(1, content.getBoundingClientRect().width);
    drag.target = tempoDestination(drag.origin, delta, e.shiftKey ? 1 : SECTION_SNAP, totalTicks);
  }

  function placeTempo(origin: number, target: number, focus = false) {
    if (disabled || tool === 'pan' || origin === target) return;
    if (project.tempoChanges?.some(change => change.tick === target)) {
      tempoFeedback = 'A tempo change already occupies that beat.';
      return;
    }
    tempoFeedback = '';
    onMoveTempo(origin, target);
    if (selectedTempo === origin) selectedTempo = target;
    if (focus) void tick().then(() =>
      content.querySelector<HTMLButtonElement>(`[data-tempo="${target}"]`)?.focus());
  }

  function endTempo(e: PointerEvent) {
    if (tempoDrag?.pointer !== e.pointerId) return;
    previewTempo(e);
    const { origin, target, moved } = tempoDrag;
    tempoDrag = null;
    ignoreTempoClick = moved;
    if (moved) placeTempo(origin, target);
  }

  function tempoKey(e: KeyboardEvent, origin: number) {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' || e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault();
    e.stopPropagation();
    const step = e.shiftKey ? 1 : SECTION_SNAP;
    const direction = e.key === 'ArrowLeft' ? -1 : 1;
    placeTempo(origin, tempoDestination(origin, direction * step, step, totalTicks), true);
  }

  function chooseTempo(tick: number, bpm: number) {
    sectionMenuOpen = true;
    selectedTempo = tick;
    tempoValue = bpm;
  }

  function tempoAtMarker() {
    const tick = clamp(snap(position), 0, totalTicks - 1);
    const previous = (project.tempoChanges ?? []).filter(change => change.tick <= tick).at(-1);

    chooseTempo(tick, previous?.bpm ?? project.bpm);
  }

  function saveTempo() {
    if (selectedTempo === null || !Number.isFinite(tempoValue))
      return;

    onTempo(selectedTempo, clamp(tempoValue, MIN_BPM, MAX_BPM));
    selectedTempo = null;
  }
</script>

<svelte:window onkeydown={keyboard} />

<div class="panel-heading arrangement-heading" class:mobile-actions-open={sectionMenuOpen}>
  <h2>Arrangement</h2>
  <small class="arrangement-statistics">{project.tracks.length + (project.audioTracks?.length ?? 0)} tracks · {project.tracks.reduce((count, track) => count + track.notes.length, 0).toLocaleString()} notes · {project.bars} bars · {duration}</small>
  <details class="section-action-menu" name="toolbar-menu" bind:open={sectionMenuOpen}>
    <summary>{selectedEntries.length ? `Actions (${selectedEntries.length})` : 'Actions'}</summary>
    <div class="section-action-options">
      {#if sectionMenuOpen}
        <TimelinePosition {project} {totalTicks} {measureTicks} {beatTicks} {position} {loop} {loopStart} {loopEnd}
          disabled={seekDisabled} {onSeek} {onLoop} />
      {/if}

      {#if compact}
      <div class="section-tools editor-tools">
        <button {disabled} onclick={reviewSelection}>Humanize</button>
      </div>
      {/if}
      <div class="section-tools editor-tools">
        <button disabled={disabled || !selectedLane} onclick={() => selectedLane && addAt(selectedLane.track, selectedLane.sections, snap(position))}>+ Section</button>
        <button class="compact-control" disabled={disabled || !selectedLane}
          onclick={() => selectedLane && placeAt(selectedLane.track, selectedLane.sections, snap(position))}>Place at marker</button>
        <button disabled={disabled || !selectedEntries.length} onclick={split} title="Split selected sections at marker (C)">Split at marker</button>
        <button disabled={disabled || !selectedEntries.length} onclick={remove} title="Remove selected placements; keep their source notes (Delete or Backspace)">Remove {selectedEntries.length > 1 ? `${selectedEntries.length} sections` : 'section'}</button>
        <button disabled={disabled} onclick={tempoAtMarker}>Tempo at marker</button>
      </div>

      {#if selectedSection}
        <div class="editor-tools section-properties">
          <label>Name <input maxlength="200" value={selectedSection.name} disabled={disabled}
            onchange={(event) => rename(event.currentTarget.value)} /></label>
          <label>Start (beats) <input type="number" min="0" step="any" value={formatNumber(selectedSection.start / PPQ)} disabled={disabled}
            onchange={(event) => editSelected('move', Math.round(readDisplayedNumber(event.currentTarget, selectedSection!.start / PPQ) * PPQ) - selectedSection!.start)} /></label>
          <label>Length (beats) <input type="number" min="0.125" step="any" value={formatNumber(selectedSection.duration / PPQ)} disabled={disabled}
            onchange={(event) => editSelected('end', Math.round(readDisplayedNumber(event.currentTarget, selectedSection!.duration / PPQ) * PPQ) - selectedSection!.duration)} /></label>
          <span class="section-source-range">Source beats {formatNumber(sectionSourceStart(selectedSection) / PPQ + 1)}–{formatNumber((sectionSourceStart(selectedSection) + selectedSection.duration) / PPQ + 1)}</span>
          <button onclick={() => selectedSection && openSection(selectedId, selectedSection)}>Edit source notes</button>
          <button disabled={disabled} onclick={() => selectedSection && onSoundboard(selectedId, selectedSection.id)}>Section Soundboard</button>
        </div>
      {/if}

      {#if selectedTempo !== null}
        <div class="editor-tools">
          <label>Tempo at beat {formatNumber(selectedTempo / PPQ + 1)}
            <input type="number" min={MIN_BPM} max={MAX_BPM} step="any" value={formatNumber(tempoValue)} disabled={disabled} onchange={event => tempoValue = readDisplayedNumber(event.currentTarget, tempoValue)} />
          </label>
          <button disabled={disabled} onclick={saveTempo}>Set</button>
          <button disabled={disabled || selectedTempo === 0} onclick={() => { if (selectedTempo !== null) onTempo(selectedTempo, null); selectedTempo = null; }}>Remove</button>
          <button onclick={() => selectedTempo = null}>Cancel</button>
        </div>
      {/if}
      {#if compact}
        <button onclick={() => onZoom(100)}>Reset zoom</button>
        <button onclick={() => sectionMenuOpen = false}>Close actions</button>
      {/if}
    </div>
  </details>
  {#if !compact}
    <button {disabled} aria-haspopup="dialog" onclick={reviewSelection}>Humanize</button>
    <button class="arrangement-soundboard" disabled={disabled} onclick={() => onSoundboard(selectedId, selectedSection?.id ?? null)}>{selectedSection ? 'Section Soundboard' : 'Soundboard'}</button>
    <div class="arrangement-zoom arrangement-navigation">
      <button onclick={fit} title="Fit occupied arrangement">Fit</button>
      <button class:engaged={following} aria-pressed={following} onclick={() => following = !following} title="Follow playback marker">Follow</button>
      <ZoomControls label="arrangement" {zoom} minimum={MIN_ARRANGEMENT_ZOOM} {onZoom} />
    </div>
  {/if}
</div>

<div class="arrangement arrangement-workspace">
  {#if compact}
    <div class="arrangement-navigation compact-arrangement-navigation">
      {@render tools?.()}
      <button onclick={fit} title="Fit occupied arrangement">Fit</button>
      <button class:engaged={following} aria-pressed={following} onclick={() => following = !following} title="Follow playback marker">Follow</button>
      <ZoomControls label="arrangement" {zoom} minimum={MIN_ARRANGEMENT_ZOOM} {onZoom} />
    </div>
  {/if}
  <div class={['arrangement-viewport', {'native-touch': nativeTouch, 'tool-pan': tool === 'pan'}]}
    bind:this={viewport} bind:clientWidth={viewportWidth}
    use:timelineViewport={{
      zoom, minimum: MIN_ARRANGEMENT_ZOOM, onZoom,
      panEnabled: tool === 'pan', followEnabled: following,
      scale: width / totalTicks, markerTick: position, resetVersion, memory
    }}>
    <div class="arrangement-content" bind:this={content} style:width={`${width}px`}>
      <TimelineRuler {nativeTouch} {project} {boundaries} meterChanges={project.meterChanges} bars={project.bars} {totalTicks} pixelWidth={width} {beatTicks}
        {position} {loop} {loopStart} {loopEnd} allowLoop={true} disabled={seekDisabled || tool === 'pan'} {onSeek} {onLoop} />

      <div class="tempo-lane" aria-label="Tempo markers">
        {#if tempoFeedback}
          <button class="tempo-feedback" onclick={() => tempoFeedback = ''}>{tempoFeedback} ×</button>
        {/if}
        <button class="tempo-marker" style:left="0%" disabled={disabled}
          onclick={() => tool !== 'pan' && chooseTempo(0, project.bpm)}>{formatNumber(project.bpm)} BPM</button>
        {#each project.tempoChanges ?? [] as change (change.tick)}
          <button class="tempo-marker movable-tempo" data-tempo={change.tick}
            style:left={`${percent(tempoPreview(change.tick))}%`} disabled={disabled} data-moving={tempoPreview(change.tick) !== change.tick}
            title="Click to edit · Drag or use arrow keys to move · Shift for fine positioning"
            aria-label={`${formatNumber(change.bpm)} BPM at beat ${formatNumber(tempoPreview(change.tick) / PPQ + 1)}`}
            onpointerdown={e => startTempo(e, change.tick)} onpointermove={previewTempo} onpointerup={endTempo}
            onpointercancel={e => { if (tempoDrag?.pointer === e.pointerId) tempoDrag = null; }}
            onlostpointercapture={e => { if (tempoDrag?.pointer === e.pointerId) tempoDrag = null; }}
            onkeydown={e => tempoKey(e, change.tick)}
            onclick={e => {
              if (tool !== 'pan' && (!ignoreTempoClick || !e.detail)) chooseTempo(change.tick, change.bpm);
              ignoreTempoClick = false;
            }}>{formatNumber(change.bpm)} BPM{tempoPreview(change.tick) !== change.tick ? ' · ' + formatNumber(tempoPreview(change.tick) / PPQ + 1) : ''}</button>
        {/each}
      </div>

      {#each project.audioTracks ?? [] as audio (audio.id)}
        <AudioLane {nativeTouch} {project} track={audio} {map} {position} {scale} {totalTicks} {viewportWidth}
          {disabled} {seekDisabled} {tool} {onSeek} {onError} onChange={onAudio}
          selected={audioSelection?.trackId === audio.id ? audioSelection.clipId : undefined}
          onSelect={clip => {
            selection = [];
            onSelectSection(null);
            audioSelection = { trackId: audio.id, clipId: clip.id };
          }} />
      {/each}
      {#if vocalRegion && vocalRegion.end > vocalRegion.start}
        <div class="arrangement-track-name">Voice · This session</div>
        <div class="section-lane vocal-lane">
          <button class="vocal-clip" onclick={onVoice} {disabled} title="Open voice take"
            style:left={`${percent(vocalRegion.start)}%`} style:width={`${percent(vocalRegion.end - vocalRegion.start)}%`}>Voice</button>
        </div>
      {/if}
      {#each lanes as lane, index (lane.track.id)}
        <div class="arrangement-track-name">{lane.track.name}</div>
        <div class="section-lane" class:active={lane.track.id === selectedId}
          class:drop-ready={!disabled && draggedTrackId === lane.track.id}
          role="group" aria-label={`${lane.track.name} arrangement lane`}
          ondragover={(event) => dragOver(event, lane.track.id)}
          ondrop={(event) => dropInstrument(event, lane.track, lane.sections)}
          style:--bar-width={`${100 / project.bars}%`}>
          <button class="lane-background" use:touchHold={(point) => {
              if (!compact || disabled) return;

              onSelectTrack(lane.track.id);
              selection = [];
              if (!seekDisabled) onSeek(tickAt(point.clientX));
              sectionMenuOpen = true;
            }} aria-label={`Select ${lane.track.name}; double-click to add section`}
            onclick={(event) => laneClick(event, lane.track)}
            oncontextmenu={event => desktopContext(event, lane.track)}
            ondblclick={(event) => { if (tool === 'edit' && !event.ctrlKey && !event.metaKey) addAt(lane.track, lane.sections, tickAt(event.clientX)); }}></button>

          {#each lane.entries as { section, members, noteCount } (section.id)}
            {@const active = gesture?.track.id === lane.track.id && gesture.section.id === section.id && draft ? draft : section}
            <button class="arrangement-section" use:touchHold={() => {
              if (!isSelected(lane.track.id, section.id)) selectSection(lane.track, section);
              sectionMenuOpen = true;
            }} class:chosen={isSelected(lane.track.id, section.id)}
              style:left={`${percent(active.start)}%`} style:width={`${percent(active.duration)}%`}
              style:--section-color={colors[index % colors.length]}
              title={nativeTouch ? `${section.name} · Tap to select, hold for actions or enable Drag to move and resize`
                : `${section.name}: drag to move, drag either edge to resize, double-click to edit notes`}
              aria-label={`${section.name}, ${noteCount} notes`}
              aria-pressed={isSelected(lane.track.id, section.id)}
              onpointerdown={(event) => begin(event, lane.track, lane.sections, section)}
              oncontextmenu={event => desktopContext(event, lane.track, section)}
              onpointermove={move} onpointerup={finish}
              onpointercancel={() => gesture = null} onlostpointercapture={() => gesture = null}
              onclick={event => {
                if (tool === 'pan' || event.ctrlKey || event.metaKey) return;
                if (event.detail === 0) selectSection(lane.track, section, event.shiftKey);
                else if (touchTap && nativeTouch) {
                  if (tool === 'seek') {
                    if (!seekDisabled) onSeek(tickAt(event.clientX));
                  } else selectSection(lane.track, section, tool === 'select');
                }
              }}
              ondblclick={(event) => { if (tool === 'edit' && !event.shiftKey && !event.ctrlKey && !event.metaKey) openSection(lane.track.id, section); }}>
              <span class="section-name">{section.name}{section.sound || section.automation ? ' · FX' : ''}</span>
              <SectionPreview notes={active === section ? members : sectionEntries(lane.track, [active], previewLimit)[0].members}
                start={active.start} duration={active.duration} width={active.duration * scale} />
              <span class="section-handle start"></span><span class="section-handle end"></span>
            </button>
          {/each}
        </div>
      {/each}
      <!-- A single moving layer serves all instrument and audio lanes. -->
      <span class="playhead" aria-hidden="true"
        style:transform={`translate3d(${Math.min(Math.max(0, width - 2), Math.max(0, position * scale))}px,0,0)`}></span>
    </div>
  </div>

</div>

{#if context}
  {#key context}
    <ContextMenu point={context} label="Arrangement actions" actions={contextActions(context.tick)} onClose={() => context = null} />
  {/key}
{/if}

{#if placement && placementLane}
  <SectionPlacementDialog name={placementLane.track.name} at={placement.tick}
    continuation={continuationSourceStart(placementLane.sections, placement.tick) ?? 0}
    canContinue={canContinueInstrument(placementLane.track, placementLane.sections, placement.tick)}
    onChoose={confirmPlacement} onClose={() => placement = null} />
{/if}
