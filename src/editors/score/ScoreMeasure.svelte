<script lang="ts">
  import { clamp } from '../../core/project';
  import { SCORE_STEP, type ScoreMeasure } from '../../core/notation/measure';
  import type { EngravingLayout } from '../../core/notation/page';
  import { bottomStep, spellingAtStep, type Clef } from '../../core/notation/pitch';
  import { renderMeasure, tickAtX, xAtTick, type ScoreGeometry, type NoteHit } from './renderer';

  let { zoom = 100, measure, lastMeasure, clef, signature, meter, engraving, selection, playhead, disabled, seekDisabled,
    onSeek, onSelect, onAdd, onMove, onDelete, onKeydown }: {
    zoom?: number;
    measure: ScoreMeasure;
    lastMeasure: boolean;
    clef: Clef;
    signature: string;
    meter: [number, number];
    engraving?: EngravingLayout;
    selection: string[];
    playhead: number | null;
    disabled: boolean;
    seekDisabled: boolean;
    onSeek: (tick: number) => void;
    onSelect: (id: string, additive: boolean) => void;
    onAdd: (start: number, step: number) => void;
    onMove: (id: string, steps: number) => void;
    onDelete: (id: string) => void;
    onKeydown: (event: KeyboardEvent) => void;
  } = $props();

  let host: HTMLDivElement;
  let surface: HTMLDivElement;
  let geometry = $state.raw<ScoreGeometry | null>(null);
  let renderError = $state('');
  let keyboardFocused = $state(false);
  let cursorTick = $state(0);
  let cursorStep = $state(0);
  let drag: { hit: NoteHit; y: number; pointer: number } | null = null;

  $effect(() => {
    const currentMeasure = measure;
    const currentClef = clef;
    const currentSignature = signature;
    const currentMeter = meter;
    const currentEngraving = engraving;
    let cancelled = false;

    // The full VexFlow npm entry registers its bundled music fonts.
    void document.fonts.ready.then(() => {
      if (cancelled)
        return;

      try {
        geometry = renderMeasure(host, currentMeasure, currentClef, currentSignature, currentMeter, currentEngraving);
        renderError = '';
      } catch (error) {
        geometry = null;

        host.replaceChildren();

        renderError = error instanceof Error ? error.message : String(error);
      }
    });

    return () => { cancelled = true; };
  });

  function focusCursor() {
    cursorTick = clamp(playhead ?? measure.start, measure.start, measure.start + measure.duration - SCORE_STEP);
    cursorTick = clamp(Math.round(cursorTick / SCORE_STEP) * SCORE_STEP, measure.start, measure.start + measure.duration - SCORE_STEP);
    cursorStep = bottomStep(clef) + 4;
    keyboardFocused = true;
  }

  function keydown(event: KeyboardEvent) {
    if (!geometry)
      return;

    const key = event.key;
    const command = event.ctrlKey || event.metaKey;

    if (key === 'Enter' && command) {
      event.preventDefault();

      if (!seekDisabled)
        onSeek(cursorTick);

      return;
    }

    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(key) && !command) {
      event.preventDefault();

      if (key === 'ArrowLeft' || key === 'ArrowRight') {
        const offset = key === 'ArrowLeft' ? -SCORE_STEP : SCORE_STEP;

        cursorTick = clamp(cursorTick + offset, measure.start, measure.start + measure.duration - SCORE_STEP);
      } else {
        const offset = key === 'ArrowUp' ? 1 : -1;
        const minStep = bottomStep(clef) - 6;
        const maxStep = bottomStep(clef) + 14;

        cursorStep = clamp(cursorStep + offset, minStep, maxStep);
      }

      return;
    }

    if (key === 'Enter' && !disabled) {
      event.preventDefault();

      const x = xAtTick(geometry.anchors, cursorTick);
      const y = geometry.bottom - (cursorStep - bottomStep(clef)) * geometry.spacing / 2;
      const hit = geometry.hits.find(candidate =>
        candidate.start === cursorTick && Math.abs(candidate.x - x) <= 12 && Math.abs(candidate.y - y) <= 4
      );

      if (hit)
        onSelect(hit.id, event.shiftKey);
      else if (!event.shiftKey)
        onAdd(cursorTick, cursorStep);

      return;
    }

    onKeydown(event);
  }

  function coordinates(event: PointerEvent) {
    const bounds = surface.getBoundingClientRect();

    const scale = geometry ? bounds.width / geometry.width : zoom / 100;

    return {
      x: (event.clientX - bounds.left) / scale,
      y: (event.clientY - bounds.top) / scale
    };
  }

  function pointerDown(event: PointerEvent) {
    if (!geometry || (event.button !== 0 && event.button !== 2))
      return;

    const { x, y } = coordinates(event);
    const rawTick = tickAtX(geometry.anchors, x);
    const snappedTick = Math.round(rawTick / SCORE_STEP) * SCORE_STEP;

    if (event.button === 0 && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      surface.focus({ preventScroll: true });

      if (!seekDisabled) {
        const tick = clamp(snappedTick, measure.start, measure.start + measure.duration);

        cursorTick = clamp(tick, measure.start, measure.start + measure.duration - SCORE_STEP);

        onSeek(tick);
      }

      return;
    }

    if (disabled)
      return;

    const candidates = geometry.hits.filter(candidate =>
      Math.abs(candidate.x - x) <= 11 && Math.abs(candidate.y - y) <= 5
    ).sort((left, right) =>
      Math.hypot(left.x - x, left.y - y) - Math.hypot(right.x - x, right.y - y)
    );

    const selectedIndex = candidates.findIndex(candidate => selection.includes(candidate.id));
    const hit = candidates.length ? candidates[(selectedIndex + 1) % candidates.length] : undefined;

    if (event.button === 2) {
      if (hit)
        onDelete(hit.id);

      return;
    }

    event.preventDefault();
    surface.focus({ preventScroll: true });

    cursorTick = clamp(snappedTick, measure.start, measure.start + measure.duration - SCORE_STEP);
    cursorStep = bottomStep(clef) + Math.round((geometry.bottom - y) / (geometry.spacing / 2));

    if (hit && event.shiftKey) {
      onSelect(hit.id, true);

      return;
    }

    if (hit) {
      onSelect(hit.id, false);

      drag = { hit, y, pointer: event.pointerId };

      surface.setPointerCapture(event.pointerId);

      return;
    }

    if (x < geometry.anchors[0].x - 12 || x > geometry.anchors.at(-1)!.x)
      return;

    onAdd(cursorTick, cursorStep);
  }

  function pointerUp(event: PointerEvent) {
    if (!drag || drag.pointer !== event.pointerId)
      return;

    const original = drag;

    drag = null;

    if (!geometry || disabled || clef === 'percussion')
      return;

    const { y } = coordinates(event);
    const steps = Math.round((original.y - y) / (geometry.spacing / 2));

    if (steps)
      onMove(original.hit.id, steps);
  }
</script>

<section class="score-measure" data-measure-index={measure.index}>
  <div
    class="score-surface"
    bind:this={surface}
    role="application"
    aria-label={`Measure ${measure.index + 1}. Arrow keys move the cursor, Enter adds or selects, Shift Enter toggles, Control Enter seeks.`}
    tabindex="0"
    style:zoom={`${zoom}%`}
    onfocus={focusCursor}
    onblur={() => keyboardFocused = false}
    onkeydown={keydown}
    onpointerdown={pointerDown}
    onpointerup={pointerUp}
    onpointercancel={() => drag = null}
    onlostpointercapture={() => drag = null}
    oncontextmenu={(event) => event.preventDefault()}
  >
    <div bind:this={host}></div>

    {#if !engraving || engraving.firstInSystem}
      <span class="measure-caption" aria-hidden="true">{measure.index + 1}</span>
    {/if}

    {#if geometry}
      {#if keyboardFocused}
        <span class="score-cursor" style:left={`${xAtTick(geometry.anchors, cursorTick) - 7}px`}
          style:top={`${geometry.bottom - (cursorStep - bottomStep(clef)) * geometry.spacing / 2 - 7}px`}></span>
      {/if}

      {#each geometry.hits.filter(hit => selection.includes(hit.id)) as hit}
        <span class="score-selected" style:left={`${hit.x - 9}px`} style:top={`${hit.y - 7}px`}></span>
      {/each}

      {#if playhead !== null && playhead >= measure.start && (playhead < measure.start + measure.duration ||
        (lastMeasure && playhead === measure.start + measure.duration))}
        <span class="score-playhead" style:left={`${xAtTick(geometry.anchors, playhead)}px`}></span>
      {/if}
    {/if}
  </div>

  {#if keyboardFocused}
    <span class="sr-only" aria-live="polite">Tick {cursorTick}, {clef === 'percussion' ? 'percussion' : spellingAtStep(cursorStep, '', signature)}</span>
  {/if}

  {#if renderError}
    <p class="score-error">Could not render measure: {renderError}</p>
  {/if}
</section>
