<script lang="ts">
  import { fingeringPatch } from '../core/modelling';
  import { readInteger } from '../ui/numbers';
  import { onMount, tick, untrack } from 'svelte';
  import { ARTICULATIONS, actionLabel } from '../core/articulation';
  import { PPQ, clamp, editorNote, DEFAULT_NOTE_VELOCITY, patchId, boundaryIndex, meterForBar, type MeterChange, type Note, type Track } from '../core/project';
  import { layoutFor, retainedBassFingering, noteName, noteOnRow, rowForNote, rowsFor, visibleGhostNotes, type GhostReference } from '../core/instruments';
  import {
    moveSelectedNotes, notesInRectangle, resizeSelectedNotes, resolveNoteEdits,
    resolveSelectedNoteEdits, toggleNote
  } from '../core/composition';
  import { findNoteHit, noteGrips, type NoteHit, type NoteTarget } from '../core/note-geometry';
  import { displaySpacing, measureSnap, gridLabelWidth, gridRegion, notesInView, MIN_EDITOR_ZOOM, revealRangeScroll, visibleGridTicks, zoomForRange, type EditorTool, type TimelineRange } from '../core/timeline';
  import { browseTimeline, timelineViewport } from '../ui/timeline-viewport';
  import { isPitchViewport, pitchAtViewportCenter, scrollToCenterPitch } from '../ui/pitch-viewport';
  import VelocityLane from '../components/VelocityLane.svelte';
  import GridDivisions from '../components/GridDivisions.svelte';
  import SelectionArticulation from '../components/SelectionArticulation.svelte';
  import SelectionVelocity from '../components/SelectionVelocity.svelte';
  import { dragTickDelta } from '../ui/note-gesture';
  import type { WorkspaceView } from '../ui/workspace-views';
  import TimelineOverview from '../components/TimelineOverview.svelte';
  import { touchHold, type TouchPoint } from '../ui/touch-gestures';
  import { isTouchContext, type TimelineContext } from '../ui/context-menu';

  let {
    compact = false,
    step = $bindable(PPQ / 4),
    length = $bindable(PPQ),
    fret = $bindable(0),
    zoom = 100,
    tool = 'edit',
    onZoom,
    resetVersion,
    memory,
    initialPitch,
    onPitchViewChange = () => {},
    track,
    ghosts = [],
    totalTicks,
    measureTicks,
    boundaries,
    meterChanges = [],
    meter = [4, 4],
    playhead,
    disabled,
    seekDisabled,
    velocityLocked,
    onVelocityPreview,
    onVelocityCommit,
    selection,
    onSeek,
    onSelection,
    onChange,
    onEditSelection, onNoteProperties, noteReview,
    loop = false,
    loopRegions = [],
    onLoop = () => {},
    autoDecisions,
    onPreview,
    onContext
  }: {
    compact?: boolean;
    step?: number;
    length?: number;
    fret?: number;
    zoom?: number;
    tool?: EditorTool;
    onZoom: (zoom: number) => void;
    resetVersion: number;
    memory?: WorkspaceView;
    initialPitch?: number;
    onPitchViewChange?: (key: number) => void;
    track: Track;
    ghosts?: GhostReference[];
    totalTicks: number;
    measureTicks: number;
    boundaries?: readonly number[];
    meter?: [number, number];
    meterChanges?: readonly MeterChange[];
    playhead: number | null;
    disabled: boolean;
    seekDisabled: boolean;
    velocityLocked: boolean;
    onVelocityPreview: (id: string, values: Map<string, number>) => void;
    onVelocityCommit: (id: string, values: Map<string, number>) => void;
    selection: string[];
    onSeek: (tick: number) => void;
    onSelection: (ids: string[]) => void;
    onChange: (notes: Note[]) => void;
    onEditSelection: (notes: Note[]) => void;
    onNoteProperties: (changes: Note[]) => void;
    noteReview: import('../ui/note-review').NoteReview;
    loop?: boolean;
    loopRegions?: readonly { start: number; end: number }[];
    onLoop?: (start: number, end: number) => void;
    autoDecisions?: ReadonlyMap<string, import('../core/auto-performance').AutoDecision>;
    onPreview: (key: number, velocity: number, articulation?: Note['articulation'], stringIndex?: number, actions?: Note['actions'], note?:Note) => void;
    onContext: (context?: TimelineContext) => void;
  } = $props();

  let coarsePointer = $state(false);
  let rowHeight = $derived((coarsePointer || compact) ? 34 : 24);

  onMount(() => {
    const query = window.matchMedia('(pointer: coarse)');
    const update = () => coarsePointer = query.matches;

    update();
    query.addEventListener('change', update);

    return () => query.removeEventListener('change', update);
  });
  const HEADER_HEIGHT = 28;
  const BASE_PIXELS_PER_TICK = 60 / PPQ;

  let pixelsPerTick = $derived(BASE_PIXELS_PER_TICK * zoom / 100);

  const BOX_DRAG_THRESHOLD = 4;

  let rows = $derived(rowsFor(track.instrument, track.instrument.isDrum
    ? [...track.notes, ...ghosts.flatMap(reference => reference.track.notes)]
    : track.notes));
  let layout = $derived(layoutFor(track.instrument));
  let LABEL_WIDTH = $derived(gridLabelWidth(layout, compact, coarsePointer));
  let width = $derived(LABEL_WIDTH + totalTicks * pixelsPerTick);
  let height = $derived(HEADER_HEIGHT + rows.length * rowHeight);

  let touchSelection: string[] | null = null;
  let touchSeek: { pointer: number; tick: number } | null = null;

  let scroll!: HTMLDivElement;
  let grid!: SVGSVGElement;
  let velocityDraft = $state.raw(new Map<string, number>());
  let scrollLeft = $state(0);
  let viewportWidth = $state(0);
  let following = $state(untrack(() => memory?.following ?? true));
  let observedResetVersion = untrack(() => resetVersion);
  let overviewLanes = $derived([{ notes: track.notes }]);
  let visibleTicks = $derived(Math.max(0, viewportWidth - LABEL_WIDTH) / pixelsPerTick);
  let visibleStart = $derived(scrollLeft / pixelsPerTick);

  $effect(() => {
    if (resetVersion !== observedResetVersion) {
      observedResetVersion = resetVersion;
      following = true;
    }
  });

  function browse(tickPosition: number) {
    following = false;
    browseTimeline(scroll, tickPosition * pixelsPerTick);
    scrollLeft = scroll.scrollLeft;
  }

  function jump(tickPosition: number, note?: Note) {
    browse(tickPosition);

    if (!note)
      return;

    const row = rowForNote(rows, note);
    if (row >= 0)
      scroll.scrollTop = revealRangeScroll(HEADER_HEIGHT + row * rowHeight, rowHeight,
        scroll.scrollTop, scroll.clientHeight, HEADER_HEIGHT, scroll.scrollHeight - scroll.clientHeight);
  }

  async function fit(range: TimelineRange) {
    following = false;
    onZoom(zoomForRange(BASE_PIXELS_PER_TICK, viewportWidth - LABEL_WIDTH, range, MIN_EDITOR_ZOOM));
    await tick();
    browse(range.start);
  }
  let lastView = '';
  let keyboardFocused = $state(false);
  let keyboardTick = $state(0);
  let keyboardRow = $state(0);

  interface NoteGesture {
    mode: 'move' | 'resize-start' | 'resize-end' | 'create';
    original: Note;
    members: Note[];
    pointer: number;
    pointerTick: number;
    row: number;
    pointerX: number;
    pointerY: number;
    shiftSelecting: boolean;
    dragged: boolean;
  }

  let drafts = $state.raw<Note[]>([]);
  // Allow consecutive one-click note entry after creating a note. Selecting
  // an existing note switches the next blank click to deselection instead.
  let lastCreatedNoteId: string | null = null;
  let gesture = $state.raw<NoteGesture | null>(null);
  let hovered = $state.raw<NoteHit | null>(null);
  let rulerGesture = $state.raw<{ pointer: number; x: number; first: number; last: number } | null>(null);

  interface Point {
    x: number;
    y: number;
  }

  interface BoxGesture {
    pointer: number;
    first: Point;
    last: Point;
    initialSelection: string[];
    keepSelectionOnEmpty?: boolean;
    hitId?: string;
  }

  let boxGesture = $state.raw<BoxGesture | null>(null);

  let displayed = $derived.by(() => {
    if (!gesture || !drafts.length)
      return track.notes;

    if (gesture.mode === 'create')
      return resolveNoteEdits(track.notes, [...track.notes, ...drafts], track.instrument);

    return resolveSelectedNoteEdits(track.notes, drafts, track.instrument);
  });

  // Keep the full note array for gestures, collision detection and selection.
  // Only the rendered tiles are windowed. Include a pixel margin for grips.
  let visibleNotes = $derived(notesInView(displayed,
    Math.max(0, (scrollLeft - 512) / pixelsPerTick),
    (scrollLeft + (viewportWidth || 1200) + 512) / pixelsPerTick));

  let referenceNotes = $derived(visibleGhostNotes(ghosts, rows,
    Math.max(0, scrollLeft / pixelsPerTick - PPQ),
    Math.min(totalTicks, (scrollLeft + (viewportWidth || 1200)) / pixelsPerTick + PPQ)));

  let cursor = $derived.by(() => {
    if (tool === 'pan')
      return 'grab';

    if (tool === 'seek' || tool === 'select' || tool === 'erase')
      return 'crosshair';

    if (disabled)
      return 'default';

    if (boxGesture)
      return 'crosshair';

    if (gesture) {
      if (gesture.mode === 'move')
        return 'grabbing';

      return 'ew-resize';
    }

    if (hovered)
      return hovered.region === 'move' ? 'grab' : 'ew-resize';

    return 'crosshair';
  });

  let selectionBox = $derived.by(() => {
    if (!boxGesture || !isBoxDrag(boxGesture))
      return null;

    const left = Math.min(boxGesture.first.x, boxGesture.last.x);
    const top = Math.min(boxGesture.first.y, boxGesture.last.y);

    return {
      x: left,
      y: top,
      width: Math.max(1, Math.abs(boxGesture.last.x - boxGesture.first.x)),
      height: Math.max(1, Math.abs(boxGesture.last.y - boxGesture.first.y))
    };
  });

  let selectedIds = $derived(new Set(
    boxGesture && selectionBox ? boxSelection(boxGesture) : selection
  ));

  let fieldNotes = $derived(velocityDraft.size
    ? track.notes.filter(n => selectedIds.has(n.id)).map(n => ({ ...n, velocity: velocityDraft.get(n.id) ?? n.velocity }))
    : track.notes);
  let stringGrid = $derived(rows[0]?.string !== undefined);

  let visibleBars = $derived.by(() => {
    if (!boundaries)
      return visibleGridTicks(totalTicks, displaySpacing(measureTicks, pixelsPerTick, 1), pixelsPerTick, LABEL_WIDTH, scrollLeft, viewportWidth || 1200).filter(tick => tick < totalTicks);

    const first = Math.max(0, boundaryIndex(boundaries, Math.max(0, (scrollLeft - LABEL_WIDTH) / pixelsPerTick)) - 1);
    const last = Math.min(boundaries.length - 1, boundaryIndex(boundaries, (scrollLeft + (viewportWidth || 1200)) / pixelsPerTick) + 2);
    return boundaries.slice(first, last);
  });
  let gridLines = $derived.by(() => {
    const spacing = displaySpacing(step, pixelsPerTick, 4);
    if (!boundaries)
      return visibleGridTicks(totalTicks, spacing, pixelsPerTick, LABEL_WIDTH, scrollLeft, viewportWidth || 1200);

    const result: number[] = [];
    for (const start of visibleBars) {
      const finish = boundaries[boundaryIndex(boundaries, start) + 1];
      // Avoid drawing dense subdivision lines in an overview-sized view.
      if ((finish - start) * pixelsPerTick < 4)
        continue;

      const local = visibleGridTicks(finish - start, spacing, pixelsPerTick, LABEL_WIDTH,
        scrollLeft - start * pixelsPerTick, viewportWidth || 1200);
      result.push(...local.filter(tick => tick > 0 && tick < finish - start).map(tick => start + tick));
    }
    return result;
  });
  let barLines = $derived.by(() => {
    let last = -Infinity;
    return visibleBars.filter(start => {
      if ((start - last) * pixelsPerTick < 44)
        return false;
      last = start;
      return true;
    });
  });

  $effect(() => {
    const id = track.id + patchId(track.instrument) + layout + (track.instrument.tuning?.join(',') ?? '') + ':' + rowHeight;

    if (id === lastView)
      return;

    const remembered = untrack(() => Boolean(memory?.position));
    lastView = id;
    cancel();

    void tick().then(() => {
      if (!scroll)
        return;

      const middleRow = rows.findIndex(row => row.key === 72);
      const startAtTop = rows[0]?.string !== undefined || track.instrument.isDrum;

      keyboardRow = startAtTop ? 0 : Math.max(0, middleRow);
      keyboardTick = clamp(playhead ?? 0, 0, measureSnap(Math.max(0, totalTicks - 1), step, boundaries));

      if (remembered)
        return;

      scroll.scrollTop = startAtTop ? 0 : initialPitch === undefined
        ? Math.max(0, HEADER_HEIGHT + middleRow * rowHeight - 48)
        : scrollToCenterPitch(rows, initialPitch, scroll.clientHeight, rowHeight, HEADER_HEIGHT);

      // Keep the transport marker reachable when switching instrument layouts.
      const markerX = LABEL_WIDTH + (playhead ?? 0) * pixelsPerTick;

      const visibleWidth = Math.max(0, scroll.clientWidth - LABEL_WIDTH);

      scroll.scrollLeft = Math.max(0, markerX - LABEL_WIDTH - visibleWidth / 2);
    });
  });

  $effect(() => {
    const lastTick = measureSnap(Math.max(0, totalTicks - 1), step, boundaries);
    const lastRow = Math.max(0, rows.length - 1);

    const snappedTick = Math.min(lastTick, measureSnap(keyboardTick, step, boundaries));

    if (keyboardTick !== snappedTick)
      keyboardTick = snappedTick;

    if (keyboardRow > lastRow)
      keyboardRow = lastRow;
  });

  function coords(event: TouchPoint) {
    const bounds = scroll.getBoundingClientRect();

    // All four panes share one content coordinate system. The fixed chrome
    // stays in viewport space, but clicks still resolve to musical positions.
    return {
      x: event.clientX - bounds.left - scroll.clientLeft + scroll.scrollLeft,
      y: event.clientY - bounds.top - scroll.clientTop + scroll.scrollTop
    };
  }

  function visibleRegion(x: number, y: number) {
    return gridRegion(x, y, scroll.scrollLeft, scroll.scrollTop, LABEL_WIDTH, HEADER_HEIGHT);
  }

  function syncScroll(event: Event & { currentTarget: HTMLDivElement }) {
    scrollLeft = event.currentTarget.scrollLeft;
    if (isPitchViewport(rows, track.instrument.isDrum))
      onPitchViewChange(pitchAtViewportCenter(rows, event.currentTarget.scrollTop,
        event.currentTarget.clientHeight, rowHeight, HEADER_HEIGHT));
  }

  const snap = (ticks: number) => measureSnap(ticks, step, boundaries);

  function boxPoint(point: Point): Point {
    const bottom = Math.max(HEADER_HEIGHT, height - 0.001);
    const visibleLeft = Math.min(width, scroll.scrollLeft + LABEL_WIDTH);
    const visibleTop = Math.min(bottom, scroll.scrollTop + HEADER_HEIGHT);

    return {
      x: clamp(point.x, visibleLeft, width),
      y: clamp(point.y, visibleTop, bottom)
    };
  }

  function isBoxDrag(activeBox: BoxGesture): boolean {
    const distance = Math.hypot(
      activeBox.last.x - activeBox.first.x,
      activeBox.last.y - activeBox.first.y
    );

    return distance >= BOX_DRAG_THRESHOLD;
  }

  function boxSelection(activeBox: BoxGesture): string[] {
    const first = activeBox.first;
    const last = activeBox.last;

    const left = Math.min(first.x, last.x);
    const right = Math.max(left + 1, first.x, last.x);

    const hits = notesInRectangle(
      track.notes,
      track.instrument,
      {
        tick: (left - LABEL_WIDTH) / pixelsPerTick,
        row: (first.y - HEADER_HEIGHT) / rowHeight
      },
      {
        tick: (right - LABEL_WIDTH) / pixelsPerTick,
        row: (last.y - HEADER_HEIGHT) / rowHeight
      }
    );

    return [...new Set([...activeBox.initialSelection, ...hits])];
  }

  function noteLeft(note: Note): number {
    return LABEL_WIDTH + note.start * pixelsPerTick;
  }

  function noteWidth(note: Note): number {
    return Math.max(2, note.duration * pixelsPerTick);
  }

  function hitBody(x: number, y: number): Note | undefined {
    const rowIndex = Math.floor((y - HEADER_HEIGHT) / rowHeight);

    return [...track.notes].reverse().find(note => {
      const left = noteLeft(note);
      const right = left + noteWidth(note);

      return rowForNote(rows, note) === rowIndex && x >= left && x <= right;
    });
  }

  // Pointer movement only searches the current row. Rebuild the targets when
  // the notes, selection or scale changes, not for every mouse movement.
  let hitRows = $derived.by(() => {
    const targets = new Map<number, NoteTarget[]>();

    for (const note of track.notes) {
      const rowIndex = rowForNote(rows, note);
      const row = targets.get(rowIndex) ?? [];

      row.push({
        id: note.id,
        left: noteLeft(note),
        width: noteWidth(note),
        selected: selectedIds.has(note.id)
      });

      targets.set(rowIndex, row);
    }

    return targets;
  });

  function hitTarget(x: number, y: number, touch = coarsePointer): NoteHit | null {
    if (visibleRegion(x, y) !== 'notes' || y >= height)
      return null;

    const rowIndex = Math.floor((y - HEADER_HEIGHT) / rowHeight);

    return findNoteHit(hitRows.get(rowIndex) ?? [], x, touch);
  }

  function openNoteContext(point: TouchPoint) {
    if (disabled)
      return;

    const { x, y } = coords(point);

    if (visibleRegion(x, y) !== 'notes')
      return;

    const existing = hitBody(x, y);

    if (existing) {
      if (!selection.includes(existing.id))
        onSelection([existing.id]);
    } else {
      onSelection([]);

      if (!seekDisabled)
        onSeek(clamp(snap((x - LABEL_WIDTH) / pixelsPerTick), 0, totalTicks));
    }

    onContext();
  }

  function desktopContext(event: MouseEvent) {
    event.preventDefault();
    if (isTouchContext(event) || disabled || gesture || boxGesture || tool === 'pan')
      return;

    const { x, y } = coords(event);
    const region = visibleRegion(x, y);
    if (region !== 'notes' && region !== 'ruler')
      return;

    grid.focus({ preventScroll: true });
    // Delete only the note under the pointer. Other selected notes remain
    // selected, and a click just outside a note must not erase it.
    const existing = region === 'notes' ? hitBody(x, y) : undefined;

    if (existing) {
      // Preserve direct right-click deletion for unselected notes. On a
      // multi-selection, offer the group commands rather than deleting one
      // note before the musician can choose Close gaps.
      if (!selection.includes(existing.id) || selection.length < 2) {
        deleteNote(existing.id);
        return;
      }
    }

    onContext({ clientX: event.clientX, clientY: event.clientY,
      tick: clamp(snap((x - LABEL_WIDTH) / pixelsPerTick), 0, totalTicks) });
  }

  function rulerTick(event: PointerEvent): number {
    const { x } = coords(event);
    return clamp(Math.round((x - LABEL_WIDTH) / pixelsPerTick), 0, totalTicks);
  }

  function rulerDown(event: PointerEvent) {
    if (event.button !== 0 || seekDisabled || rulerGesture) return;
    event.preventDefault();
    const at = rulerTick(event);
    rulerGesture = { pointer: event.pointerId, x: event.clientX, first: at, last: at };
    (event.currentTarget as SVGSVGElement).setPointerCapture(event.pointerId);
  }

  function rulerMove(event: PointerEvent) {
    if (rulerGesture?.pointer === event.pointerId)
      rulerGesture = { ...rulerGesture, last: rulerTick(event) };
  }

  function rulerUp(event: PointerEvent) {
    const active = rulerGesture;
    if (!active || active.pointer !== event.pointerId) return;
    rulerGesture = null;
    const element = event.currentTarget as SVGSVGElement;
    if (element.hasPointerCapture(event.pointerId)) element.releasePointerCapture(event.pointerId);
    const end = rulerTick(event);
    if (Math.abs(event.clientX - active.x) < 5) {
      onSeek(end);
      return;
    }
    const low = Math.min(active.first, end);
    const high = Math.max(active.first, end);
    const beatStart = snapBeat(low, false);
    const beatEnd = snapBeat(high, true);
    if (beatEnd > beatStart) onLoop(beatStart, beatEnd);
  }

  function rulerCancel(event: PointerEvent) {
    if (rulerGesture?.pointer === event.pointerId) rulerGesture = null;
  }

  function snapBeat(position: number, upper: boolean): number {
    const bar = boundaries ? boundaryIndex(boundaries, Math.min(position, totalTicks - 1))
      : Math.floor(position / measureTicks);
    const start = boundaries?.[bar] ?? bar * measureTicks;
    const [_, denominator] = meterForBar({ timeSignature: meter, meterChanges }, bar);
    const beat = PPQ * 4 / denominator;
    const raw = (position - start) / beat;
    const result = start + (upper ? Math.ceil(raw) : Math.floor(raw)) * beat;
    return clamp(Math.round(result), 0, totalTicks);
  }

  function finishTouchSeek(event: PointerEvent) {
    if (touchSeek?.pointer !== event.pointerId)
      return;

    const tick = touchSeek.tick;
    touchSeek = null;

    if (!seekDisabled)
      onSeek(tick);
  }

  function down(event: PointerEvent) {
    if (tool === 'pan' || !event.isPrimary || gesture || boxGesture || event.button !== 0)
      return;

    const { x, y } = coords(event);
    const region = visibleRegion(x, y);
    const wantsSeek = event.ctrlKey || event.metaKey || tool === 'seek' || region === 'ruler';
    const additive = event.shiftKey || tool === 'select';

    // Seeking is a transport operation, even when note editing is locked.
    if (event.button === 0 && (region === 'notes' || region === 'ruler') && wantsSeek) {
      event.preventDefault();
      grid.focus({ preventScroll: true });

      if (!seekDisabled) {
        const tick = snap((x - LABEL_WIDTH) / pixelsPerTick);

        keyboardTick = clamp(tick, 0, measureSnap(Math.max(0, totalTicks - 1), step, boundaries));

        const position = clamp(tick, 0, totalTicks);

        if (event.pointerType === 'touch') {
          touchSeek = { pointer: event.pointerId, tick: position };
          (event.currentTarget as SVGSVGElement).setPointerCapture(event.pointerId);
        } else {
          onSeek(position);
        }
      }

      return;
    }

    if (disabled || region === 'corner' || region === 'ruler')
      return;

    const rowIndex = Math.floor((y - HEADER_HEIGHT) / rowHeight);

    if (rowIndex < 0 || rowIndex >= rows.length)
      return;

    if (region === 'label') {
      const note = noteOnRow(rows[rowIndex], fret);

      if (note && event.button === 0) {
        event.preventDefault();
        grid.focus({ preventScroll: true });
        onPreview(note.key, DEFAULT_NOTE_VELOCITY);
      }

      return;
    }

    keyboardRow = rowIndex;
    keyboardTick = clamp(snap((x - LABEL_WIDTH) / pixelsPerTick), 0, measureSnap(Math.max(0, totalTicks - 1), step, boundaries));

    const target = event.button === 0 && tool === 'edit' ? hitTarget(x, y, event.pointerType === 'touch' || event.pointerType === 'pen' || coarsePointer) : null;
    const existing = target
      ? track.notes.find(note => note.id === target.id)
      : hitBody(x, y);

    if (tool === 'erase') {
      event.preventDefault();

      if (existing)
        deleteNote(existing.id);

      return;
    }

    event.preventDefault();
    grid.focus({ preventScroll: true });

    // A blank left-click clears an existing selection rather than creating a
    // throwaway note. The next click in the same position can add normally.
    if (!existing && selection.length && !additive && tool === 'edit' &&
      !(selection.length === 1 && selection[0] === lastCreatedNoteId)) {
      event.preventDefault();
      grid.focus({ preventScroll: true });
      onSelection([]);
      return;
    }

    // Shift-click still toggles selection, but Shift-drag directly on a note
    // is a freehand move/resize. Defer the click decision until pointer-up.
    const shiftDrag = event.shiftKey && tool === 'edit' && Boolean(existing);
    if (additive && !shiftDrag) {
      const first = boxPoint({ x, y });

      boxGesture = {
        pointer: event.pointerId,
        first,
        last: first,
        initialSelection: [...selection],
        keepSelectionOnEmpty: event.shiftKey,
        hitId: existing?.id
      };

      grid.setPointerCapture(event.pointerId);

      return;
    }

    if (event.pointerType === 'touch')
      touchSelection = [...selection];

    grid.setPointerCapture(event.pointerId);

    if (existing) {
      lastCreatedNoteId = null;
      const members = selection.includes(existing.id)
        ? track.notes.filter(note => selection.includes(note.id))
        : [existing];

      if (!selection.includes(existing.id) && !shiftDrag)
        onSelection([existing.id]);

      const region = target?.region ?? 'move';
      const mode = region === 'start' ? 'resize-start' :
        region === 'end' ? 'resize-end' : 'move';

      drafts = [...members];
      gesture = {
        mode,
        original: existing,
        members,
        pointer: event.pointerId,
        pointerTick: (x - LABEL_WIDTH) / pixelsPerTick,
        row: rowIndex,
        pointerX: x,
        pointerY: y,
        shiftSelecting: shiftDrag,
        dragged: false
      };

      onPreview(existing.key, existing.velocity, existing.articulation, existing.fingering?.string, existing.actions, existing);
    } else {
      const mapped = noteOnRow(rows[rowIndex], fret);

      if (!mapped) {
        grid.releasePointerCapture(event.pointerId);

        return;
      }

      const start = clamp(snap((x - LABEL_WIDTH) / pixelsPerTick), 0, totalTicks - 1);
      const duration = Math.min(length, totalTicks - start);

      const note = {
        ...editorNote(mapped.key, start, duration),
        ...(duration < length && {entryDuration:'authored' as const}),
        ...mapped
      };

      drafts = [note];
      onSelection([note.id]);

      gesture = {
        mode: 'create',
        original: note,
        members: [note],
        pointer: event.pointerId,
        pointerTick: (x - LABEL_WIDTH) / pixelsPerTick,
        row: rowIndex,
        pointerX: x,
        pointerY: y,
        shiftSelecting: false,
        dragged: false
      };

      onPreview(note.key, note.velocity, undefined, note.fingering?.string, undefined, note);
    }
  }

  function move(event: PointerEvent) {
    if (boxGesture && boxGesture.pointer === event.pointerId) {
      if (!disabled)
        boxGesture = { ...boxGesture, last: boxPoint(coords(event)) };

      return;
    }

    if (disabled)
      return;

    const point = coords(event);

    if (!gesture) {
      const { x, y } = point;
      const target = hitTarget(x, y);

      if (target?.id !== hovered?.id || target?.region !== hovered?.region)
        hovered = target;

      return;
    }

    if (gesture.pointer !== event.pointerId)
      return;

    const activeGesture = gesture;
    const note = activeGesture.original;

    // Do not drag a note into the invisible area behind a pinned label.
    const { x, y } = boxPoint(point);
    const pointerTick = (x - LABEL_WIDTH) / pixelsPerTick;
    if (activeGesture.shiftSelecting && !activeGesture.dragged) {
      if (Math.hypot(x - activeGesture.pointerX, y - activeGesture.pointerY) < BOX_DRAG_THRESHOLD)
        return;
      gesture = { ...activeGesture, dragged: true };
    }

    // Shift bypasses snapping for moving and resizing, including when pressed
    // partway through a drag. A tick remains an integer, never a float.
    const delta = dragTickDelta(activeGesture.pointerTick, pointerTick, step, event.shiftKey);

    if (activeGesture.mode === 'resize-start' || activeGesture.mode === 'resize-end') {
      const edge = activeGesture.mode === 'resize-start' ? 'start' : 'end';

      drafts = resizeSelectedNotes(
        activeGesture.members, edge, delta, event.shiftKey ? 1 : step, totalTicks, track.instrument
      );

      return;
    }

    if (activeGesture.mode === 'create') {
      const activeStep = event.shiftKey ? 1 : step;
      const target = event.shiftKey ? Math.round(pointerTick) : measureSnap(pointerTick, step, boundaries, true);
      const remaining = totalTicks - note.start;
      const duration = target <= note.start + activeStep
        ? note.duration
        : clamp(target - note.start, Math.min(activeStep, remaining), remaining);

      drafts = [{ ...note, duration, ...(duration !== note.duration && {entryDuration:'authored' as const}) }];

      return;
    }

    if (activeGesture.members.length > 1) {
      const rowIndex = clamp(Math.floor((y - HEADER_HEIGHT) / rowHeight), 0, rows.length - 1);
      const rowDelta = rowIndex - activeGesture.row;

      drafts = moveSelectedNotes(activeGesture.members, rows, delta, rowDelta, totalTicks, fingeringPatch(track));

      return;
    }

    const rowIndex = clamp(Math.floor((y - HEADER_HEIGHT) / rowHeight), 0, rows.length - 1);
    const originalRow = rows[activeGesture.row];
    const stringOffset = stringGrid && originalRow.key >= 0
      ? clamp(note.key - originalRow.key, 0, 24)
      : fret;
    const mapped = rowIndex === activeGesture.row
      ? { key: note.key, fingering: note.fingering }
      : noteOnRow(rows[rowIndex], stringOffset);

    if (!mapped)
      return;

    if (!stringGrid && mapped.key !== note.key)
      mapped.fingering = retainedBassFingering(note, fingeringPatch(track), mapped.key);

    const start = clamp(note.start + delta, 0, totalTicks - note.duration);
    const unchanged = start === note.start && mapped.key === note.key &&
      mapped.fingering?.string === note.fingering?.string;

    drafts = unchanged ? [note] : [{
      ...note,
      ...mapped,
      start,
      // A spelling from the old pitch must not be reused after transposition.
      notation: mapped.key !== note.key && note.notation
        ? { ...note.notation, spelling: undefined }
        : note.notation
    }];
  }

  function up(event: PointerEvent) {
    if (touchSeek?.pointer === event.pointerId) {
      finishTouchSeek(event);
      return;
    }

    touchSelection = null;

    if (boxGesture && boxGesture.pointer === event.pointerId) {
      const completed = { ...boxGesture, last: boxPoint(coords(event)) };

      boxGesture = null;

      if (grid.hasPointerCapture(event.pointerId))
        grid.releasePointerCapture(event.pointerId);

      if (disabled)
        return;

      if (isBoxDrag(completed))
        onSelection(boxSelection(completed));
      else if (completed.hitId)
        onSelection(toggleNote(completed.initialSelection, completed.hitId));
      else if (!completed.keepSelectionOnEmpty)
        onSelection([]);

      return;
    }

    if (!gesture || gesture.pointer !== event.pointerId)
      return;

    // Pointer-up may arrive at a new position without a final move event.
    move(event);

    const completed = gesture;
    const created = completed.mode === 'create';
    const edited = drafts;

    cancel();

    if (completed.shiftSelecting && !completed.dragged) {
      onSelection(toggleNote(selection, completed.original.id));
      return;
    }
    if (completed.shiftSelecting && !selection.includes(completed.original.id))
      onSelection([completed.original.id]);

    if (disabled || !edited.length)
      return;

    if (created) {
      lastCreatedNoteId = edited[0]?.id ?? null;
      onChange([...track.notes, ...edited]);
    } else {
      lastCreatedNoteId = null;
      onEditSelection(edited);
    }
  }

  function cancel(event?: PointerEvent) {
    if (touchSeek && (!event || touchSeek.pointer === event.pointerId))
      touchSeek = null;

    const pointer = gesture?.pointer ?? boxGesture?.pointer;

    if (event && pointer !== event.pointerId)
      return;

    if (touchSelection) {
      onSelection(touchSelection);
      touchSelection = null;
    }

    boxGesture = null;
    gesture = null;
    drafts = [];
    hovered = null;

    if (pointer !== undefined && grid?.hasPointerCapture(pointer))
      grid.releasePointerCapture(pointer);
  }

  function deleteNote(id: string) {
    if (disabled)
      return;

    onChange(track.notes.filter(note => note.id !== id));
    onSelection(selection.filter(selectedId => selectedId !== id));
  }

  function remove() {
    if (disabled || !selection.length)
      return;

    const selectedIds = new Set(selection);

    onChange(track.notes.filter(note => !selectedIds.has(note.id)));
    onSelection([]);
  }

  function revealKeyboardCursor() {
    const cursorLeft = LABEL_WIDTH + keyboardTick * pixelsPerTick;
    const cursorTop = HEADER_HEIGHT + keyboardRow * rowHeight;
    const cursorWidth = step * pixelsPerTick;

    scroll.scrollLeft = revealRangeScroll(
      cursorLeft, cursorWidth, scroll.scrollLeft, scroll.clientWidth,
      LABEL_WIDTH, scroll.scrollWidth - scroll.clientWidth
    );
    scroll.scrollTop = revealRangeScroll(
      cursorTop, rowHeight, scroll.scrollTop, scroll.clientHeight,
      HEADER_HEIGHT, scroll.scrollHeight - scroll.clientHeight
    );
  }

  function activateCursor(additive: boolean) {
    if (disabled)
      return;

    const row = rows[keyboardRow];

    if (!row)
      return;

    const existing = track.notes.find(note =>
      rowForNote(rows, note) === keyboardRow &&
      keyboardTick >= note.start && keyboardTick < note.start + note.duration
    );

    if (existing) {
      onSelection(additive ? toggleNote(selection, existing.id) : [existing.id]);
      onPreview(existing.key, existing.velocity, existing.articulation, existing.fingering?.string, existing.actions, existing);

      return;
    }

    if (additive)
      return;

    const mapped = noteOnRow(row, fret);
    const duration = Math.min(length, totalTicks - keyboardTick);

    if (!mapped || duration <= 0)
      return;

    const note = {
      ...editorNote(mapped.key, keyboardTick, duration),
      ...(duration < length && {entryDuration:'authored' as const}),
      fingering: mapped.fingering
    };

    onSelection([note.id]);
    onChange([...track.notes, note]);
    onPreview(note.key, note.velocity, undefined, note.fingering?.string, undefined, note);
  }

  function keydown(event: KeyboardEvent) {
    const key = event.key;
    const command = event.ctrlKey || event.metaKey;

    if (key === 'Enter') {
      event.preventDefault();

      if (command) {
        if (!seekDisabled)
          onSeek(keyboardTick);
      } else {
        activateCursor(event.shiftKey);
      }

      return;
    }

    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(key) && !command) {
      event.preventDefault();

      if (key === 'ArrowLeft' || key === 'ArrowRight') {
        const target = key === 'ArrowLeft' ? snap(keyboardTick - 1)
          : boundaries ? Math.min(keyboardTick + step, boundaries[boundaryIndex(boundaries, keyboardTick) + 1]) : keyboardTick + step;

        keyboardTick = clamp(target, 0, measureSnap(Math.max(0, totalTicks - 1), step, boundaries));
      } else {
        const offset = key === 'ArrowUp' ? -1 : 1;

        keyboardRow = clamp(keyboardRow + offset, 0, Math.max(0, rows.length - 1));
      }

      revealKeyboardCursor();

      return;
    }

    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      remove();
    }

    if (event.key === 'Escape') {
      cancel();

      onSelection([]);
    }
  }

  const techniqueLabels = new Map(ARTICULATIONS.map(item => [item.id, item]));

  function tileText(note: Note, rowIndex: number) {
    const row = rows[rowIndex];

    const pitch = row?.string === undefined ? '' : layout === 'tablature' ? String(note.key - row.key) : noteName(note.key);
    const technique = note.actions ? actionLabel(note.actions, true) : note.articulation && techniqueLabels.get(note.articulation)?.short;
    const suggestion=autoDecisions?.get(note.id);
    if (suggestion && !technique) {
      const label=techniqueLabels.get(suggestion.articulation)?.short ?? '';
      if(!pitch)return label;
      return noteWidth(note) >= 12+(pitch.length+label.length)*8 ? pitch+' '+label : pitch;
    }
    if (!technique) return pitch;
    if (!pitch) {
      // A compound label must fit the note, even in a dense piano roll.
      const available=noteWidth(note)-(noteWidth(note)<20?2:8);
      const capacity=Math.max(1,Math.floor(available/(compact?8:6)));
      if(technique.length<=capacity)return technique;
      const first=technique.split('·')[0];
      return first.slice(0,capacity);
    }
    return noteWidth(note) >= 12 + (pitch.length + technique.length) * (compact ? 8 : 7)
      ? pitch + ' ' + technique : pitch;
  }
</script>

{#if !compact}
<div class="editor-tools grid-tools">
  <span class="layout-name">
    {layout === 'strings'
      ? 'Bowed strings'
      : layout === 'tablature'
        ? 'Tablature'
        : layout === 'percussion'
          ? 'Percussion'
          : layout === 'mallet'
            ? 'Mallet grid'
            : layout === 'keyboard' ? 'Piano roll' : 'Melodic grid'}
  </span>

  <label class="snap-control">
    Snap

    <select bind:value={step} disabled={disabled}>
      <GridDivisions />
    </select>
  </label>

  <label class="note-length">
    Length

    <select bind:value={length} disabled={disabled}>
      <GridDivisions includeLong />
    </select>
  </label>

  <label class="note-default">
    <SelectionVelocity notes={fieldNotes} {selection} disabled={velocityLocked}
      onEditSelection={changes => onVelocityCommit(track.id, new Map(changes.map(n => [n.id, n.velocity])))} />
  </label>

  <SelectionArticulation {track} {selection} {disabled} {noteReview} {onNoteProperties} />

  {#if stringGrid}
    <label>
      {layout === 'tablature' ? 'Fret' : 'Semitones above open string'}

      <input
        type="number"
        min="0"
        max="24"
        value={fret}
        disabled={disabled}
        onchange={(event) => fret = readInteger(event.currentTarget, 0)}
      />
    </label>
  {/if}

</div>
{/if}

<div
  class="grid-scroll"
  class:tool-pan={tool === 'pan'}
  bind:this={scroll}
  bind:clientWidth={viewportWidth}
  use:timelineViewport={{
    zoom,
    minimum: MIN_EDITOR_ZOOM,
    onZoom,
    panEnabled: tool === 'pan',
    followEnabled: following,
    scale: pixelsPerTick,
    origin: LABEL_WIDTH,
    pinnedLeft: LABEL_WIDTH,
    markerTick: playhead,
    resetVersion, memory,
    verticalRestoreTop: initialPitch !== undefined && isPitchViewport(rows, track.instrument.isDrum)
      ? (viewportHeight: number) => scrollToCenterPitch(rows, initialPitch, viewportHeight, rowHeight, HEADER_HEIGHT)
      : undefined
  }}
  onscroll={syncScroll}
>
  <div
    class="grid-panes"
    style:grid-template-columns={`${LABEL_WIDTH}px ${width - LABEL_WIDTH}px`}
    style:grid-template-rows={`${HEADER_HEIGHT}px ${height - HEADER_HEIGHT}px`}
    style:width={`${width}px`}
    style:height={`${height}px`}
  >
    <!-- Native sticky HTML panes keep their own axes fixed during browser scrolling.
         No scroll-driven translations or animation frames are needed for the chrome. -->
    <div class="grid-corner" aria-hidden="true"></div>

    <div class="grid-ruler">
      <svg
        width={width - LABEL_WIDTH}
        height={HEADER_HEIGHT}
        viewBox={`${LABEL_WIDTH} 0 ${width - LABEL_WIDTH} ${HEADER_HEIGHT}`}
        aria-label="Bar ruler. Click to seek; drag to choose a loop region."
        role="application"
        onpointerdown={rulerDown}
        onpointermove={rulerMove}
        onpointerup={rulerUp}
        onpointercancel={rulerCancel}
        onlostpointercapture={rulerCancel}
        oncontextmenu={desktopContext}
      >
        <rect x={LABEL_WIDTH} width={width - LABEL_WIDTH} height={HEADER_HEIGHT} fill="var(--grid-header)"></rect>

        <!-- Loop shading belongs exclusively to the bar ruler, not the notes. -->
        {#if loop}
          {#each loopRegions as region, index (index)}
            {@const start = clamp(region.start, 0, totalTicks)}
            {@const end = clamp(region.end, start, totalTicks)}
            <rect x={LABEL_WIDTH + start * pixelsPerTick} y="0"
              width={(end - start) * pixelsPerTick} height={HEADER_HEIGHT}
              fill="var(--loop-fill)" stroke="var(--loop-border)" stroke-width="1" pointer-events="none"></rect>
          {/each}
        {/if}

        {#if rulerGesture && Math.abs(rulerGesture.last - rulerGesture.first) > 1}
          {@const start = snapBeat(Math.min(rulerGesture.first, rulerGesture.last), false)}
          {@const end = snapBeat(Math.max(rulerGesture.first, rulerGesture.last), true)}
          <rect x={LABEL_WIDTH + start * pixelsPerTick} y="0" width={(end - start) * pixelsPerTick}
            height={HEADER_HEIGHT} fill="var(--loop-fill)" stroke="var(--loop-border)" stroke-width="1" pointer-events="none"></rect>
        {/if}

        {#each barLines as barStart (barStart)}
          <text
            x={LABEL_WIDTH + barStart * pixelsPerTick + 7}
            y="18"
            fill="var(--grid-header-text)"
            font-size={compact ? 13 : 11}
          >
            {(boundaries ? boundaryIndex(boundaries, barStart) : Math.floor(barStart / measureTicks)) + 1}
          </text>
        {/each}

        {#if playhead !== null}
          <line
            x1={LABEL_WIDTH + clamp(playhead, 0, totalTicks) * pixelsPerTick}
            x2={LABEL_WIDTH + clamp(playhead, 0, totalTicks) * pixelsPerTick}
            y1="0"
            y2={HEADER_HEIGHT}
            stroke="var(--marker)"
            stroke-width="2"
          ></line>
        {/if}
      </svg>
    </div>

    <div
      class="grid-labels"
      class:compact-labels={compact || coarsePointer}
      aria-label="Instrument labels. Click to preview a sound."
      role="application"
      onpointerdown={down}
      oncontextmenu={(event) => event.preventDefault()}
    >
      {#each rows as row}
        {@const sharp = row.label.includes('♯') && !track.instrument.isDrum && !stringGrid}
        <div
          class="grid-label-row"
          style:height={`${rowHeight}px`}
          style:background={layout === 'keyboard'
            ? sharp ? 'var(--key-dark)' : 'var(--key-light)'
            : layout === 'mallet' ? 'var(--mallet-key)' : 'var(--row-label)'}
          style:color={layout === 'keyboard'
            ? sharp ? 'var(--key-dark-text)' : 'var(--key-text)'
            : 'var(--row-text)'}
          title={row.label}
        >
          <span>{row.label}</span>
        </div>
      {/each}
    </div>

    <!-- Custom application surface implements keyboard navigation and note editing. -->
    <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
    <svg
      bind:this={grid}
      class="grid-notes"
      use:touchHold={openNoteContext}
      width={width - LABEL_WIDTH}
      height={height - HEADER_HEIGHT}
      viewBox={`${LABEL_WIDTH} ${HEADER_HEIGHT} ${width - LABEL_WIDTH} ${height - HEADER_HEIGHT}`}
      role="application"
      aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown Enter Shift+Enter Control+Enter Delete Backspace Escape"
      aria-label="Note editor. Drag either edge to resize; selected edits trim intersecting notes. Arrow keys move the cursor, Enter adds or selects, Shift Enter toggles selection, Control Enter seeks, Delete removes selected notes."
      onfocus={() => keyboardFocused = true}
      onblur={() => keyboardFocused = false}
      tabindex="0"
      style:cursor={cursor}
      onpointerdown={down}
      onpointermove={move}
      onpointerleave={() => hovered = null}
      onpointerup={up}
      onpointercancel={cancel}
      onlostpointercapture={cancel}
      oncontextmenu={desktopContext}
      onkeydown={keydown}
    >
      <rect x={LABEL_WIDTH} y={HEADER_HEIGHT} width={width - LABEL_WIDTH} height={height - HEADER_HEIGHT} fill="var(--grid-bg)"></rect>

      {#each rows as row, index}
        {@const sharp = row.label.includes('♯') && !track.instrument.isDrum && !stringGrid}

        <rect
          x={LABEL_WIDTH}
          y={HEADER_HEIGHT + index * rowHeight}
          width={width - LABEL_WIDTH}
          height={rowHeight}
          fill={sharp ? 'var(--grid-sharp)' : index % 2 ? 'var(--grid-alternate)' : 'var(--grid-row)'}
        ></rect>

        <line
          x1={LABEL_WIDTH}
          x2={width}
          y1={HEADER_HEIGHT + (index + 1) * rowHeight}
          y2={HEADER_HEIGHT + (index + 1) * rowHeight}
          stroke="var(--grid-divider)"
        ></line>
      {/each}

      {#each gridLines as tickPosition (tickPosition)}
        <line
          x1={LABEL_WIDTH + tickPosition * pixelsPerTick}
          x2={LABEL_WIDTH + tickPosition * pixelsPerTick}
          y1={HEADER_HEIGHT}
          y2={height}
          stroke={(boundaries ? (tickPosition - boundaries[boundaryIndex(boundaries, tickPosition)]) % (PPQ * 4 / meterForBar({ timeSignature: meter, meterChanges }, boundaryIndex(boundaries, tickPosition))[1]) === 0 : tickPosition % PPQ === 0) ? 'var(--grid-beat)' : 'var(--grid-subdivision)'}
        ></line>
      {/each}

      {#each (visibleBars.length > 1 && (visibleBars[1] - visibleBars[0]) * pixelsPerTick < 4 ? barLines : visibleBars) as barStart (barStart)}
        <line x1={LABEL_WIDTH + barStart * pixelsPerTick} x2={LABEL_WIDTH + barStart * pixelsPerTick}
          y1={HEADER_HEIGHT} y2={height} stroke="var(--grid-measure)" pointer-events="none" />
      {/each}

      <g aria-hidden="true" pointer-events="none" class="ghost-notes">
        {#each referenceNotes as reference (reference.id)}
          <rect x={noteLeft(reference.note)} y={HEADER_HEIGHT + reference.row * rowHeight + 3}
            width={noteWidth(reference.note)} height={rowHeight - 6} rx="3"
            fill={reference.color} fill-opacity="0.13" stroke={reference.color} stroke-opacity="0.45" />
          {#if stringGrid && reference.note.duration * pixelsPerTick > 25}
            <text x={noteLeft(reference.note) + 4} y={HEADER_HEIGHT + reference.row * rowHeight + rowHeight / 2 + 4}
              fill={reference.color} opacity="0.65" font-size="10">{noteName(reference.note.key)}</text>
          {/if}
        {/each}
      </g>

      {#each visibleNotes as note (note.id)}
        {@const rowIndex = rowForNote(rows, note)}

        {#if rowIndex >= 0}
          <rect
            x={noteLeft(note)}
            y={HEADER_HEIGHT + rowIndex * rowHeight + 3}
            width={noteWidth(note)}
            height={rowHeight - 6}
            rx="3"
            fill={selectedIds.has(note.id) ? 'var(--note-selected)' : 'var(--note-fill)'}
            opacity={.5 + (velocityDraft.get(note.id) ?? note.velocity) / 254}
            stroke={selectedIds.has(note.id) ? 'var(--note-outline)' : 'none'}
          >
            {#if autoDecisions?.has(note.id)}
              {@const d=autoDecisions.get(note.id)!}
              <title>{noteName(note.key)} · Auto · {techniqueLabels.get(d.articulation)?.label} · {d.reason}</title>
            {:else if note.actions || note.articulation || note.rebuilt}
              <title>{noteName(note.key)}{note.rebuilt?' · '+note.velocity:''}{note.actions ? ' · '+actionLabel(note.actions) : note.articulation?' · '+techniqueLabels.get(note.articulation)?.label:''}{note.inferredAction||note.rebuilt?' · '+(note.inferredAction??note.rebuilt?.reason):''}</title>
            {/if}
          </rect>

          {#if note.rebuilt && noteWidth(note)>7}
            <line x1={noteLeft(note)+3} y1={HEADER_HEIGHT + rowIndex*rowHeight + rowHeight - 5}
              x2={noteLeft(note)+noteWidth(note)-3} y2={HEADER_HEIGHT + rowIndex*rowHeight + rowHeight - 5}
              stroke-width="2" stroke="var(--note-text)" opacity=".8" pointer-events="none" aria-hidden="true"/>
          {/if}
          {#if note.duration * pixelsPerTick > 19 || ((note.articulation || note.actions || autoDecisions?.has(note.id)) && !stringGrid && noteWidth(note) >= 10)}
            <text
              x={noteLeft(note) + (noteWidth(note) < 20 ? 1 : 5)}
              y={HEADER_HEIGHT + rowIndex * rowHeight + rowHeight / 2 + 4}
              fill="var(--note-text)"
              font-size={noteWidth(note) < 20 ? 8 : compact ? 12 : 10}
              textLength={noteWidth(note) < 14 && tileText(note, rowIndex).length > 1 ? noteWidth(note) - 2 : undefined}
              lengthAdjust="spacingAndGlyphs"
              pointer-events="none"
            >
              {tileText(note, rowIndex)}
            </text>
          {/if}
        {/if}
      {/each}

      <!-- Grips are drawn above every note body, matching the hit-test order. -->
      {#each visibleNotes as note (note.id)}
        {@const rowIndex = rowForNote(rows, note)}
        {@const selected = selectedIds.has(note.id)}

        {#if rowIndex >= 0 && (selected || hovered?.id === note.id)}
          {@const grips = noteGrips(noteLeft(note), noteWidth(note), selected, coarsePointer)}

          {#each [grips.start, grips.end] as grip, index}
            {@const left = Math.max(LABEL_WIDTH, grip.left)}
            {@const right = Math.min(width, grip.left + grip.width)}

            {#if right > left}
              <rect
                x={left}
                y={HEADER_HEIGHT + rowIndex * rowHeight + 5}
                width={right - left}
                height={rowHeight - 10}
                rx="2"
                fill="var(--note-outline)"
                fill-opacity={hovered?.id === note.id && hovered.region === (index === 0 ? 'start' : 'end') ? 0.9 : 0.42}
                pointer-events="none"
              ></rect>
            {/if}
          {/each}
        {/if}
      {/each}

      {#if selectionBox}
        <rect
          x={selectionBox.x}
          y={selectionBox.y}
          width={selectionBox.width}
          height={selectionBox.height}
          fill="var(--selection-fill)"
          fill-opacity="0.16"
          stroke="var(--selection-stroke)"
          stroke-dasharray="4 3"
          pointer-events="none"
        ></rect>
      {/if}

      {#if keyboardFocused}
        <rect
          x={LABEL_WIDTH + keyboardTick * pixelsPerTick}
          y={HEADER_HEIGHT + keyboardRow * rowHeight + 1}
          width={Math.max(3, step * pixelsPerTick)}
          height={rowHeight - 2}
          fill="none"
          stroke="var(--cursor)"
          stroke-width="2"
          stroke-dasharray="3 3"
          pointer-events="none"
        ></rect>
      {/if}

      {#if playhead !== null}
        <line
          x1={LABEL_WIDTH + clamp(playhead, 0, totalTicks) * pixelsPerTick}
          x2={LABEL_WIDTH + clamp(playhead, 0, totalTicks) * pixelsPerTick}
          y1={HEADER_HEIGHT}
          y2={height}
          stroke="var(--marker)"
          stroke-width="2"
        ></line>
      {/if}
    </svg>
  </div>
</div>

{#if keyboardFocused}
  <span class="sr-only" aria-live="polite">{rows[keyboardRow]?.label ?? 'Note'}, tick {Math.round(keyboardTick)}</span>
{/if}

<VelocityLane trackId={track.id} notes={track.notes} visible={visibleNotes} {selection}
  scale={pixelsPerTick} {scrollLeft} width={viewportWidth} labelWidth={LABEL_WIDTH} bars={barLines}
  {playhead} disabled={velocityLocked} {compact} bind:draft={velocityDraft} {onSelection}
  onPreview={onVelocityPreview} onCommit={onVelocityCommit} onAudition={onPreview} />

<TimelineOverview {boundaries} lanes={overviewLanes} total={totalTicks} measure={measureTicks} start={visibleStart} span={visibleTicks} precision={1 / pixelsPerTick}
  {following} onBrowse={browse} onJump={jump} onFit={fit} onFollow={() => following = !following} />
