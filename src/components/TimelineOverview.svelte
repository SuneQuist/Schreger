<script lang="ts">
  import ActionIcon from './ActionIcon.svelte';
  import { adjacentPosition, notePositions, occupiedPassages, overviewStart, type TimelineRange } from '../core/timeline';
  import { boundaryIndex, type Note } from '../core/project';

  interface OverviewLane {
    notes: readonly Note[];
    color?: string;
  }

  let { lanes, total, measure, boundaries, start, span, precision, following, onBrowse, onJump, onFit, onFollow }: {
    lanes: readonly OverviewLane[];
    total: number;
    measure: number;
    boundaries?: readonly number[];
    start: number;
    span: number;
    precision: number;
    following: boolean;
    onBrowse: (start: number) => void;
    onJump: (tick: number, note?: Note) => void;
    onFit: (range: TimelineRange) => void;
    onFollow: () => void;
  } = $props();

  let canvas = $state<HTMLCanvasElement>();
  let control!: HTMLInputElement;
  let canvasWidth = $state(0);
  let canvasHeight = $state(0);
  let notes = $derived(lanes.flatMap(lane => lane.notes));
  let passages = $derived(occupiedPassages(notes, measure, total, boundaries));
  let positions = $derived(notePositions(notes));
  let sectionPositions = $derived(passages.map(range => range.start));
  let visible = $derived(Math.min(total, Math.max(0, span)));
  let maximum = $derived(Math.max(0, total - visible));
  let totalBars = $derived(boundaries ? boundaries.length - 1 : Math.ceil(total / measure));
  let left = $derived(overviewStart(start, visible, total));
  let firstBar = $derived((boundaries ? boundaryIndex(boundaries, left) : Math.floor(left / measure)) + 1);
  let lastBar = $derived(Math.max(1, Math.min(totalBars, boundaries ? boundaryIndex(boundaries, Math.max(left, left + visible - .000001)) + 1 : Math.ceil((left + visible) / measure))));
  let cursor = $state<number | undefined>(undefined);
  let lastJumpScroll = $state<number | undefined>(undefined);
  let anchor = $derived(cursor !== undefined && lastJumpScroll !== undefined && Math.abs(left - lastJumpScroll) < Math.max(1, precision * 1.1) ? cursor : left);
  let previous = $derived(adjacentPosition(sectionPositions, anchor, -1));
  let next = $derived(adjacentPosition(sectionPositions, anchor, 1));
  let drag: { pointer: number; offset: number } | undefined;

  // The note bitmap redraws only for note/size changes. The viewport box is
  // separate HTML so normal scrolling does not repaint thousands of notes.
  $effect(() => {
    const surface = canvas;
    const width = canvasWidth;
    const height = canvasHeight;
    const tracks = lanes;
    const length = total;

    if (!surface || !width || !height || !length)
      return;

    const ratio = Math.min(2, window.devicePixelRatio || 1);
    surface.width = Math.round(width * ratio);
    surface.height = Math.round(height * ratio);
    const context = surface.getContext('2d');

    if (!context)
      return;

    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    const laneHeight = height / Math.max(1, tracks.length);

    tracks.forEach((lane, index) => {
      context.fillStyle = lane.color ?? '#a8a7a4';
      const single = tracks.length === 1;

      for (const note of lane.notes) {
        if (note.start >= length || note.start + note.duration <= 0)
          continue;

        const x = Math.max(0, note.start / length * width);
        const end = Math.min(width, (note.start + note.duration) / length * width);
        const y = single ? (127 - note.key) / 127 * (height - 2) : index * laneHeight;

        context.fillRect(x, y, Math.max(1, end - x), single ? 2 : Math.max(1, laneHeight - 1));
      }
    });
  });

  function browse(tick: number) {
    cursor = undefined;
    lastJumpScroll = undefined;
    onBrowse(overviewStart(tick, visible, total));
  }

  function jump(direction: -1 | 1, section: boolean) {
    const target = adjacentPosition(section ? sectionPositions : positions, anchor, direction);

    if (target === undefined)
      return;

    cursor = target;
    lastJumpScroll = overviewStart(target, visible, total);
    const note = notes.find(note => section
      ? note.start < (boundaries ? boundaries[boundaryIndex(boundaries, target) + 1] : target + measure) && note.start + note.duration > target
      : note.start === target);
    onJump(target, note);
  }

  function fit() {
    if (!passages.length)
      return;

    cursor = undefined;
    lastJumpScroll = undefined;
    onFit({ start: passages[0].start, end: passages[passages.length - 1].end });
  }

  function tickAt(x: number) {
    const bounds = control.getBoundingClientRect();

    return Math.max(0, Math.min(total, (x - bounds.left) / Math.max(1, bounds.width) * total));
  }

  function down(event: PointerEvent) {
    if (event.button !== 0 || drag || maximum <= 0)
      return;

    event.preventDefault();
    control.focus({ preventScroll: true });
    const at = tickAt(event.clientX);
    const offset = at >= left && at <= left + visible ? at - left : visible / 2;
    drag = { pointer: event.pointerId, offset };
    control.setPointerCapture(event.pointerId);
    browse(at - offset);
  }

  function move(event: PointerEvent) {
    if (drag?.pointer === event.pointerId)
      browse(tickAt(event.clientX) - drag.offset);
  }

  function end(event: PointerEvent) {
    if (drag?.pointer === event.pointerId)
      drag = undefined;
  }

  function sliderKeys(event: KeyboardEvent) {
    const offset = event.key === 'ArrowLeft' || event.key === 'ArrowDown' ? -measure
      : event.key === 'ArrowRight' || event.key === 'ArrowUp' ? measure
      : event.key === 'PageDown' ? -Math.max(measure, visible)
      : event.key === 'PageUp' ? Math.max(measure, visible) : 0;

    if (!offset)
      return;

    event.preventDefault();
    browse(left + offset);
  }

  function shortcuts(event: KeyboardEvent) {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || document.querySelector('dialog[open]'))
      return;

    const target = event.target instanceof Element ? event.target : null;

    if (target?.closest('input, textarea, select, [contenteditable=true], details[name="toolbar-menu"]'))
      return;

    const previousKey = event.key === 'PageUp' || event.key === '[' || event.key === '{';
    const nextKey = event.key === 'PageDown' || event.key === ']' || event.key === '}';

    if (!previousKey && !nextKey)
      return;

    event.preventDefault();
    jump(previousKey ? -1 : 1, event.shiftKey);
  }
</script>

<svelte:window onkeydown={shortcuts} />

<div class="timeline-overview" role="group" aria-label="Timeline navigation">
  <button class="overview-skip" aria-label="Previous populated section" title="Previous section (Shift+Page Up)" disabled={previous === undefined} onclick={() => jump(-1, true)}><ActionIcon name="previous" /></button>
  <div class="overview-map" bind:clientWidth={canvasWidth} bind:clientHeight={canvasHeight}>
    <canvas bind:this={canvas} aria-hidden="true"></canvas>
    <span class="overview-window" style:left={`${left / total * 100}%`} style:width={`${visible / total * 100}%`}></span>
    <input type="range" bind:this={control} min="0" max={Math.max(1, maximum)} step="1" value={left}
      aria-label="Browse timeline" aria-valuetext={`Bars ${firstBar}–${lastBar}`}
      disabled={maximum <= 0} title="Drag to browse without seeking"
      onpointerdown={down} onpointermove={move} onpointerup={end} onpointercancel={end} onlostpointercapture={end}
      onkeydown={sliderKeys} oninput={(event) => browse(Number(event.currentTarget.value))} />
  </div>
  <button class="overview-skip" aria-label="Next populated section" title="Next section (Shift+Page Down)" disabled={next === undefined} onclick={() => jump(1, true)}><ActionIcon name="next" /></button>
  <button disabled={!passages.length} onclick={fit} title="Fit occupied bars">Fit</button>
  <button class:engaged={following} aria-pressed={following} onclick={onFollow} title="Follow the playback marker">Follow</button>
  <span class="overview-bars" title="Visible bars / total bars">{firstBar}–{lastBar} / {totalBars}</span>
</div>

<style>
  .timeline-overview { display: flex; align-items: center; gap: 4px; flex: 0 0 auto; min-width: 0; padding: 3px 0; }
  .overview-map { position: relative; flex: 1 1 0; min-width: 24px; height: 34px; background: var(--grid-header); border: 1px solid var(--control-line); border-radius: 2px; overflow: hidden; }
  canvas { display: block; width: 100%; height: 100%; }
  .overview-window { position: absolute; top: 0; bottom: 0; min-width: 2px; background: #26738f33; border: 1px solid #4895b0; pointer-events: none; }
  .overview-map input { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; margin: 0; cursor: grab; touch-action: none; }
  .overview-map:focus-within { outline: 2px solid var(--primary); outline-offset: 1px; }
  .timeline-overview button { flex: 0 0 auto; min-height: 34px; padding: 3px 7px; }
  .timeline-overview button[aria-pressed=true] { background: var(--primary); border-color: var(--primary); color: var(--primary-text); }
  .overview-bars { font-size: 11px; color: var(--muted); font-variant-numeric: tabular-nums; white-space: nowrap; }
  @media (max-width: 650px) { .overview-bars { display: none; } .timeline-overview button { min-height: 40px; padding: 3px 6px; } .overview-map { height: 40px; } }
</style>
