<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { PPQ, clamp, makeNote, patchId, type Note, type Track } from '../core/project';
  import { layoutFor, noteName, noteOnRow, rowForNote, rowsFor } from '../core/instruments';
  import {
    notesInRectangle, resizeSelectedNotes, resolveNoteEdits,
    resolveSelectedNoteEdits, toggleNote
  } from '../core/composition';
  import { findNoteHit, noteGrips, type NoteHit, type NoteTarget } from '../core/note-geometry';
  import { gridRegion, MIN_EDITOR_ZOOM, revealRangeScroll, visibleGridTicks, type EditorTool } from '../core/timeline';
  import { timelineViewport } from '../ui/timeline-viewport';
  import { touchHold, type TouchPoint } from '../ui/touch-gestures';

  let {
    compact = false,
    step = $bindable(PPQ / 4),
    length = $bindable(PPQ),
    velocity = $bindable(100),
    fret = $bindable(0),
    zoom = 100,
    tool = 'edit',
    onZoom,
    resetVersion,
    track,
    totalTicks,
    measureTicks,
    playhead,
    disabled,
    seekDisabled,
    selection,
    onSeek,
    onSelection,
    onChange,
    onEditSelection,
    onPreview,
    onContext
  }: {
    compact?: boolean;
    step?: number;
    length?: number;
    velocity?: number;
    fret?: number;
    zoom?: number;
    tool?: EditorTool;
    onZoom: (zoom: number) => void;
    resetVersion: number;
    track: Track;
    totalTicks: number;
    measureTicks: number;
    playhead: number | null;
    disabled: boolean;
    seekDisabled: boolean;
    selection: string[];
    onSeek: (tick: number) => void;
    onSelection: (ids: string[]) => void;
    onChange: (notes: Note[]) => void;
    onEditSelection: (notes: Note[]) => void;
    onPreview: (key: number, velocity: number) => void;
    onContext: () => void;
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
  let LABEL_WIDTH = $derived(compact ? 78 : coarsePointer ? 86 : 130);
  const HEADER_HEIGHT = 28;
  const BASE_PIXELS_PER_TICK = 60 / PPQ;

  let pixelsPerTick = $derived(BASE_PIXELS_PER_TICK * zoom / 100);

  const BOX_DRAG_THRESHOLD = 4;

  let rows = $derived(rowsFor(track.instrument, track.notes));
  let layout = $derived(layoutFor(track.instrument));
  let width = $derived(LABEL_WIDTH + totalTicks * pixelsPerTick);
  let height = $derived(HEADER_HEIGHT + rows.length * rowHeight);

  let compactToolsOpen = $state(false);

  let touchSelection: string[] | null = null;
  let touchSeek: { pointer: number; tick: number } | null = null;

  let scroll: HTMLDivElement;
  let grid: SVGSVGElement;
  let scrollLeft = $state(0);
  let viewportWidth = $state(0);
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
  }

  let drafts = $state.raw<Note[]>([]);
  let gesture = $state.raw<NoteGesture | null>(null);
  let hovered = $state.raw<NoteHit | null>(null);

  interface Point {
    x: number;
    y: number;
  }

  interface BoxGesture {
    pointer: number;
    first: Point;
    last: Point;
    initialSelection: string[];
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
  let stringGrid = $derived(rows[0]?.string !== undefined);
  let gridLines = $derived(visibleGridTicks(
    totalTicks, step, pixelsPerTick, LABEL_WIDTH, scrollLeft, viewportWidth || 1200
  ));
  let barLines = $derived(visibleGridTicks(
    totalTicks, measureTicks, pixelsPerTick, LABEL_WIDTH, scrollLeft, viewportWidth || 1200
  ).filter(tick => tick < totalTicks));

  $effect(() => {
    const id = track.id + patchId(track.instrument) + layout + (track.instrument.tuning?.join(',') ?? '') + ':' + rowHeight;

    if (id === lastView)
      return;

    lastView = id;
    cancel();

    void tick().then(() => {
      if (!scroll)
        return;

      const middleRow = rows.findIndex(row => row.key === 72);
      const startAtTop = rows[0]?.string !== undefined || track.instrument.isDrum;

      keyboardRow = startAtTop ? 0 : Math.max(0, middleRow);
      keyboardTick = clamp(playhead ?? 0, 0, Math.max(0, totalTicks - step));

      scroll.scrollTop = startAtTop ? 0 : Math.max(0, HEADER_HEIGHT + middleRow * rowHeight - 48);

      // Keep the transport marker reachable when switching instrument layouts.
      const markerX = LABEL_WIDTH + (playhead ?? 0) * pixelsPerTick;

      const visibleWidth = Math.max(0, scroll.clientWidth - LABEL_WIDTH);

      scroll.scrollLeft = Math.max(0, markerX - LABEL_WIDTH - visibleWidth / 2);
    });
  });

  $effect(() => {
    const lastTick = Math.max(0, totalTicks - step);
    const lastRow = Math.max(0, rows.length - 1);

    const snappedTick = Math.min(lastTick, Math.floor(keyboardTick / step) * step);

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
  }

  const snap = (ticks: number) => Math.floor(ticks / step + 1e-8) * step;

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

  function hitTarget(x: number, y: number): NoteHit | null {
    if (visibleRegion(x, y) !== 'notes' || y >= height)
      return null;

    const rowIndex = Math.floor((y - HEADER_HEIGHT) / rowHeight);

    return findNoteHit(hitRows.get(rowIndex) ?? [], x, coarsePointer);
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

  function finishTouchSeek(event: PointerEvent) {
    if (touchSeek?.pointer !== event.pointerId)
      return;

    const tick = touchSeek.tick;
    touchSeek = null;

    if (!seekDisabled)
      onSeek(tick);
  }

  function down(event: PointerEvent) {
    if (tool === 'pan' || !event.isPrimary || gesture || boxGesture || (event.button !== 0 && event.button !== 2))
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

        keyboardTick = clamp(tick, 0, Math.max(0, totalTicks - step));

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
        onPreview(note.key, velocity);
      }

      return;
    }

    keyboardRow = rowIndex;
    keyboardTick = clamp(snap((x - LABEL_WIDTH) / pixelsPerTick), 0, Math.max(0, totalTicks - step));

    const target = event.button === 0 && !additive && tool === 'edit' ? hitTarget(x, y) : null;
    const existing = target
      ? track.notes.find(note => note.id === target.id)
      : hitBody(x, y);

    if (event.button === 2 || tool === 'erase') {
      event.preventDefault();

      if (existing) {
        onChange(track.notes.filter(note => note.id !== existing.id));
        onSelection(selection.filter(id => id !== existing.id));
      }

      return;
    }

    event.preventDefault();
    grid.focus({ preventScroll: true });

    if (additive) {
      const first = boxPoint({ x, y });

      boxGesture = {
        pointer: event.pointerId,
        first,
        last: first,
        initialSelection: [...selection],
        hitId: existing?.id
      };

      grid.setPointerCapture(event.pointerId);

      return;
    }

    if (event.pointerType === 'touch')
      touchSelection = [...selection];

    grid.setPointerCapture(event.pointerId);

    if (existing) {
      const members = selection.includes(existing.id)
        ? track.notes.filter(note => selection.includes(note.id))
        : [existing];

      if (!selection.includes(existing.id))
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
        row: rowIndex
      };

      onPreview(existing.key, existing.velocity);
    } else {
      const mapped = noteOnRow(rows[rowIndex], fret);

      if (!mapped) {
        grid.releasePointerCapture(event.pointerId);

        return;
      }

      const start = clamp(snap((x - LABEL_WIDTH) / pixelsPerTick), 0, totalTicks - 1);
      const duration = Math.min(length, totalTicks - start);

      const note = {
        ...makeNote(mapped.key, start, duration, velocity),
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
        row: rowIndex
      };

      onPreview(note.key, note.velocity);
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

    // Snap the displacement rather than the absolute endpoint. Off-grid
    // imported notes retain their timing when the gesture starts or ends.
    const delta = Math.round((pointerTick - activeGesture.pointerTick) / step) * step;

    if (activeGesture.mode === 'resize-start' || activeGesture.mode === 'resize-end') {
      const edge = activeGesture.mode === 'resize-start' ? 'start' : 'end';

      drafts = resizeSelectedNotes(
        activeGesture.members, edge, delta, step, totalTicks, track.instrument
      );

      return;
    }

    if (activeGesture.mode === 'create') {
      const target = Math.round(pointerTick / step) * step;
      const remaining = totalTicks - note.start;
      const duration = target <= note.start + step
        ? note.duration
        : clamp(target - note.start, Math.min(step, remaining), remaining);

      drafts = [{ ...note, duration }];

      return;
    }

    if (activeGesture.members.length > 1) {
      const members = activeGesture.members;
      const earliest = Math.min(...members.map(member => member.start));
      const latest = Math.max(...members.map(member => member.start + member.duration));
      const offset = clamp(delta, -earliest, totalTicks - latest);

      // Horizontal group movement preserves each note's pitch and string.
      drafts = offset ? members.map(member => ({ ...member, start: member.start + offset })) : [...members];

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

      return;
    }

    if (!gesture || gesture.pointer !== event.pointerId)
      return;

    // Pointer-up may arrive at a new position without a final move event.
    move(event);

    const created = gesture.mode === 'create';
    const edited = drafts;

    cancel();

    if (disabled || !edited.length)
      return;

    if (created)
      onChange([...track.notes, ...edited]);
    else
      onEditSelection(edited);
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
      onPreview(existing.key, existing.velocity);

      return;
    }

    if (additive)
      return;

    const mapped = noteOnRow(row, fret);
    const duration = Math.min(length, totalTicks - keyboardTick);

    if (!mapped || duration <= 0)
      return;

    const note = {
      ...makeNote(mapped.key, keyboardTick, duration, velocity),
      fingering: mapped.fingering
    };

    onSelection([note.id]);
    onChange([...track.notes, note]);
    onPreview(note.key, note.velocity);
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
        const offset = key === 'ArrowLeft' ? -step : step;

        keyboardTick = clamp(keyboardTick + offset, 0, Math.max(0, totalTicks - step));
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

  function tileText(note: Note, rowIndex: number) {
    const row = rows[rowIndex];

    if (row?.string === undefined)
      return '';

    return layout === 'tablature' ? String(note.key - row.key) : noteName(note.key);
  }
</script>

{#if !compact}
<div class="editor-tools grid-tools" class:compact-open={compactToolsOpen}>
  <button class="compact-note-settings" class:engaged={compactToolsOpen} aria-expanded={compactToolsOpen}
    aria-label="Note settings" title="Note settings" onclick={() => compactToolsOpen = !compactToolsOpen}>•••</button>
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
      <option value={PPQ}>1/4</option><option value={PPQ / 2}>1/8</option><option value={PPQ / 4}>1/16</option><option value={PPQ / 8}>1/32</option>
    </select>
  </label>

  <label class="note-length">
    Length

    <select bind:value={length} disabled={disabled}>
      <option value={PPQ * 4}>1</option><option value={PPQ * 2}>1/2</option><option value={PPQ}>1/4</option><option value={PPQ / 2}>1/8</option><option value={PPQ / 4}>1/16</option><option value={PPQ / 8}>1/32</option>
    </select>
  </label>

  <label class="note-default">
    Velocity

    <input
      type="number"
      min="1"
      max="127"
      value={velocity}
      disabled={disabled}
      onchange={(event) => velocity = clamp(Math.round(Number(event.currentTarget.value) || 100), 1, 127)}
    />
  </label>

  {#if stringGrid}
    <label>
      {layout === 'tablature' ? 'Fret' : 'Semitones above open string'}

      <input
        type="number"
        min="0"
        max="24"
        value={fret}
        disabled={disabled}
        onchange={(event) => fret = clamp(Math.round(Number(event.currentTarget.value) || 0), 0, 24)}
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
    scale: pixelsPerTick,
    origin: LABEL_WIDTH,
    pinnedLeft: LABEL_WIDTH,
    markerTick: playhead,
    resetVersion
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
        aria-label="Bar ruler. Click to seek."
        role="application"
        onpointerdown={down}
        onpointerup={finishTouchSeek}
        onpointercancel={cancel}
        onlostpointercapture={cancel}
        oncontextmenu={(event) => event.preventDefault()}
      >
        <rect x={LABEL_WIDTH} width={width - LABEL_WIDTH} height={HEADER_HEIGHT} fill="var(--grid-header)"></rect>

        {#each barLines as barStart (barStart)}
          <text
            x={LABEL_WIDTH + barStart * pixelsPerTick + 7}
            y="18"
            fill="var(--grid-header-text)"
            font-size={compact ? 13 : 11}
          >
            {Math.floor(barStart / measureTicks) + 1}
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

    <div class="grid-labels">
      <svg
        width={LABEL_WIDTH}
        height={height - HEADER_HEIGHT}
        viewBox={`0 ${HEADER_HEIGHT} ${LABEL_WIDTH} ${height - HEADER_HEIGHT}`}
        aria-label="Instrument labels. Click to preview a sound."
        role="application"
        onpointerdown={down}
        oncontextmenu={(event) => event.preventDefault()}
      >
        <rect y={HEADER_HEIGHT} width={LABEL_WIDTH} height={height - HEADER_HEIGHT} fill="var(--grid-bg)"></rect>

        {#each rows as row, index}
          {@const sharp = row.label.includes('♯') && !track.instrument.isDrum && !stringGrid}

          <rect
            x="0"
            y={HEADER_HEIGHT + index * rowHeight}
            width={LABEL_WIDTH}
            height={rowHeight}
            fill={layout === 'keyboard'
              ? sharp ? 'var(--key-dark)' : 'var(--key-light)'
              : layout === 'mallet' ? 'var(--mallet-key)' : 'var(--row-label)'}
          ></rect>

          <text
            x="8"
            y={HEADER_HEIGHT + index * rowHeight + rowHeight / 2 + 4}
            fill={layout === 'keyboard'
              ? sharp ? 'var(--key-dark-text)' : 'var(--key-text)'
              : 'var(--row-text)'}
            font-size={compact ? 13 : 11}
          >
            {row.label}
          </text>

          <line x1="0" x2={LABEL_WIDTH}
            y1={HEADER_HEIGHT + (index + 1) * rowHeight}
            y2={HEADER_HEIGHT + (index + 1) * rowHeight}
            stroke="var(--grid-divider)"></line>
        {/each}

        <line x1={LABEL_WIDTH} x2={LABEL_WIDTH} y1={HEADER_HEIGHT} y2={height}
          stroke="var(--grid-divider)"></line>
      </svg>
    </div>

    <svg
      bind:this={grid}
      class="grid-notes"
      use:touchHold={openNoteContext}
      width={width - LABEL_WIDTH}
      height={height - HEADER_HEIGHT}
      viewBox={`${LABEL_WIDTH} ${HEADER_HEIGHT} ${width - LABEL_WIDTH} ${height - HEADER_HEIGHT}`}
      role="application"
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
      oncontextmenu={(event) => event.preventDefault()}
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
          stroke={tickPosition % measureTicks === 0 ? 'var(--grid-measure)' : tickPosition % PPQ === 0 ? 'var(--grid-beat)' : 'var(--grid-subdivision)'}
        ></line>
      {/each}

      {#each displayed as note (note.id)}
        {@const rowIndex = rowForNote(rows, note)}

        {#if rowIndex >= 0}
          <rect
            x={noteLeft(note)}
            y={HEADER_HEIGHT + rowIndex * rowHeight + 3}
            width={noteWidth(note)}
            height={rowHeight - 6}
            rx="3"
            fill={selectedIds.has(note.id) ? 'var(--note-selected)' : 'var(--note-fill)'}
            opacity={.5 + note.velocity / 254}
            stroke={selectedIds.has(note.id) ? 'var(--note-outline)' : 'none'}
          ></rect>

          {#if note.duration * pixelsPerTick > 19}
            <text
              x={LABEL_WIDTH + note.start * pixelsPerTick + 5}
              y={HEADER_HEIGHT + rowIndex * rowHeight + rowHeight / 2 + 4}
              fill="var(--note-text)"
              font-size={compact ? 12 : 10}
            >
              {tileText(note, rowIndex)}
            </text>
          {/if}
        {/if}
      {/each}

      <!-- Grips are drawn above every note body, matching the hit-test order. -->
      {#each displayed as note (note.id)}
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
