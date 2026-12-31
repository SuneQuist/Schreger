<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { noteName } from '../core/instruments';
  import type { Note } from '../core/project';
  import { drawVelocities, shiftedVelocities, velocityBars, type VelocityBar } from '../ui/velocity-lane';

  let { trackId, notes, visible, selection, scale, scrollLeft, width, labelWidth, bars, playhead,
    disabled, compact, draft = $bindable(), onSelection, onPreview, onCommit, onAudition }: {
    trackId: string;
    notes: Note[];
    visible: Note[];
    selection: string[];
    scale: number;
    scrollLeft: number;
    width: number;
    labelWidth: number;
    bars: number[];
    playhead: number | null;
    disabled: boolean;
    compact: boolean;
    draft: Map<string, number>;
    onSelection: (ids: string[]) => void;
    onPreview: (id: string, values: Map<string, number>) => void;
    onCommit: (id: string, values: Map<string, number>) => void;
    onAudition: (key: number, velocity: number, articulation?: Note['articulation'], stringIndex?: number, actions?: Note['actions'], note?:Note) => void;
  } = $props();

  let expanded = $state(untrack(() => !compact));
  let draw = $state(false);
  let surface = $state<HTMLDivElement>()!;
  let height = $state(96);
  let plotWidth = $derived(Math.max(1, width - labelWidth));
  let handles = $derived(velocityBars(visible, scale, scrollLeft, plotWidth));
  let selected = $derived(new Set(selection));
  let hover = $state.raw<Note | undefined>();
  let region = $state.raw<[number, number] | undefined>();
  let lastSound = -Infinity;
  let lastPreview: { id: string; velocity: number } | undefined;
  let gesture: {
    mode: 'shift' | 'draw' | 'select';
    id: string;
    pointer: number;
    x: number;
    y: number;
    lastX: number;
    lastY: number;
    original: Note[];
    before: string[];
    allowed: Set<string>;
    hit?: Note;
    additive: boolean;
    moved: boolean;
  } | undefined;

  const yAt = (value: number) => height - 7 - value / 127 * (height - 14);
  let lines = $derived.by(() => {
    const paths = ['', '', '', ''];
    if (expanded) for (const { note, x } of handles) {
      const y = yAt(draft.get(note.id) ?? note.velocity);
      const group = selected.has(note.id) ? 2 : 0;
      paths[group] += 'M' + x + ' ' + (height - 7) + 'V' + y;
      paths[group + 1] += 'M' + x + ' ' + y + 'v.01';
    }
    return paths;
  });

  function position(event: PointerEvent) {
    const rect = surface.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  function nearest(x: number, y: number, touch: boolean) {
    let hit: VelocityBar | undefined;
    let best = touch ? 16 : 10;
    for (const bar of handles) {
      const distance = Math.abs(bar.x - x);
      if (distance > best) continue;
      const score = distance + Math.min(3, Math.abs(y - yAt(bar.note.velocity)) * .04);
      if (score <= best) { best = score; hit = bar; }
    }
    return hit?.note;
  }

  function feedback(note?: Note, final = false) {
    if (!note) return;
    const velocity = draft.get(note.id) ?? note.velocity;
    if (lastPreview?.id === note.id && lastPreview.velocity === velocity) return;
    if (!final && velocity && performance.now() - lastSound < 85) return;
    lastSound = performance.now();
    lastPreview = { id: note.id, velocity };
    onAudition(note.key, velocity, note.articulation, note.fingering?.string, note.actions, {...note,velocity});
  }

  function down(event: PointerEvent) {
    if (disabled || gesture || event.button !== 0) return;
    event.preventDefault();
    surface.focus({ preventScroll: true });
    surface.setPointerCapture(event.pointerId);
    const { x, y } = position(event);
    const hit = nearest(x, y, event.pointerType !== 'mouse');
    const mode = draw || event.altKey ? 'draw' : hit ? 'shift' : 'select';
    const ids = new Set(selection);
    if (mode === 'shift' && hit && !ids.has(hit.id)) {
      if (!event.shiftKey) ids.clear();
      ids.add(hit.id);
    }
    gesture = { mode, id: trackId, pointer: event.pointerId, x, y, lastX: x, lastY: y, hit,
      before: selection, original: mode === 'shift' ? notes.filter(n => ids.has(n.id)) : notes,
      allowed: ids, additive: event.shiftKey, moved: false };
    hover = hit;
    lastPreview = undefined;
    lastSound = -Infinity;
    if (mode === 'shift') {
      onSelection([...ids]);
      feedback(hit);
    } else if (mode === 'draw') move(event);
    else if (!event.shiftKey) onSelection([]);
  }

  function move(event: PointerEvent) {
    const g = gesture;
    const { x, y } = position(event);
    if (!g) {
      hover = nearest(x, y, event.pointerType !== 'mouse');
      return;
    }
    if (g.pointer !== event.pointerId) return;
    if (disabled || g.id !== trackId) return cancel();
    if (Math.abs(x - g.x) + Math.abs(y - g.y) >= 2) g.moved = true;
    if (g.mode === 'select') {
      if (!g.moved) return;
      const a = Math.min(g.x, x), b = Math.max(g.x, x);
      region = [a, b];
      const ids = new Set(g.additive ? g.before : []);
      for (const bar of handles) if (bar.x >= a && bar.x <= b) ids.add(bar.note.id);
      onSelection([...ids]);
      return;
    }
    if (g.mode === 'draw') {
      const next = new Map(draft);
      drawVelocities(handles, next, g.lastX, g.lastY, x, y, height, g.allowed);
      g.lastX = x;
      g.lastY = y;
      hover = nearest(x, y, false);
      draft = next;
    } else {
      if (!g.moved) return;
      draft = shiftedVelocities(g.original, (g.y - y) * 127 / (height - 14));
    }
    onPreview(g.id, draft);
    if (hover && draft.has(hover.id)) feedback(hover);
  }

  function cancel() {
    const g = gesture;
    if (!g) return;
    gesture = undefined;
    if (draft.size) onPreview(g.id, new Map(g.original.filter(n => draft.has(n.id)).map(n => [n.id, n.velocity])));
    if (g.id === trackId) onSelection(g.before);
    region = undefined;
    draft = new Map();
    hover = undefined;
  }

  function finish(event: PointerEvent) {
    const g = gesture;
    if (!g || g.pointer !== event.pointerId) return;
    if (disabled || g.id !== trackId) return cancel();
    gesture = undefined;
    if (g.mode === 'shift' && !g.moved && g.hit) {
      const id = g.hit.id;
      if (g.additive && g.before.includes(id)) onSelection(g.before.filter(key => key !== id));
      else if (!g.additive) onSelection([id]);
    }
    if (draft.size) {
      onCommit(g.id, draft);
      if (hover && draft.has(hover.id)) feedback(hover, true);
    }
    region = undefined;
    draft = new Map();
    hover = undefined;
  }

  function keydown(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      if (gesture) cancel();
      else onSelection([]);
      event.preventDefault();
    }
    if (gesture || disabled || !selection.length || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    const delta = (event.key === 'ArrowUp' ? 1 : -1) * (event.shiftKey ? 10 : 1);
    onCommit(trackId, shiftedVelocities(notes.filter(n => selected.has(n.id)), delta));
  }

  onDestroy(cancel);
</script>

<div class="velocity-lane" style:grid-template-columns={labelWidth + 'px minmax(0, 1fr)'}>
  <div class="tools">
    <button class="toggle" aria-expanded={expanded} aria-label="Velocity lane" onclick={() => expanded = !expanded}>
      {expanded ? '▾' : '▸'} Velocity
    </button>
    {#if expanded}
      <output>{hover ? noteName(hover.key) + ' · ' + (draft.get(hover.id) ?? hover.velocity) : selection.length ? selection.length + ' sel.' : '0 – 127'}</output>
      <button class={draw ? 'primary' : ''} {disabled} aria-pressed={draw} title="Paint velocities across notes. With a selection, only selected notes change."
        onclick={() => draw = !draw}>Draw</button>
    {/if}
  </div>
  {#if expanded}
    <!-- A custom multi-note editor uses application focus for arrow keys and Escape.
         The numeric velocity control is also available for keyboard editing. -->
    <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
    <div class="velocity-plot" bind:this={surface} bind:clientHeight={height} style:width={plotWidth + 'px'}
      role="application" aria-label="Note velocities. Drag a bar vertically, Shift-click to toggle selection, or drag empty space to select a range. Arrow keys adjust the selection."
      aria-disabled={disabled} tabindex="0" style:cursor={disabled ? 'default' : draw ? 'crosshair' : hover ? 'ns-resize' : 'default'}
      onpointerdown={down} onpointermove={move} onpointerup={finish} onpointercancel={cancel}
      onlostpointercapture={cancel} onpointerleave={() => { if (!gesture) hover = undefined; }} onkeydown={keydown}>
      <svg width="100%" height="100%" aria-hidden="true">
        {#each [0, 32, 64, 96, 127] as v}
          <line x1="0" x2="100%" y1={yAt(v)} y2={yAt(v)} stroke="var(--grid-subdivision)" />
        {/each}
        {#each bars as tick}
          <line x1={tick * scale - scrollLeft} x2={tick * scale - scrollLeft} y1="0" y2="100%" stroke="var(--grid-beat)" />
        {/each}
        {#if region}<rect x={region[0]} width={region[1] - region[0]} height="100%" fill="var(--selection-fill)" opacity=".25" />{/if}
        {#each lines as path, i}
          <path d={path} fill="none" stroke={i < 2 ? 'var(--note-fill)' : 'var(--note-selected)'}
            stroke-linecap="round" stroke-width={i % 2 ? 7 : i < 2 ? 2 : 3} opacity={i === 0 ? .7 : 1} />
        {/each}
        {#if playhead !== null}
          <line x1={playhead * scale - scrollLeft} x2={playhead * scale - scrollLeft} y1="0" y2="100%" stroke="var(--marker)" stroke-width="2" />
        {/if}
      </svg>
      {#if !notes.length}<small>Place notes above to edit velocity</small>{/if}
    </div>
  {:else}
    <small>{selection.length ? selection.length + ' selected' : 'Show note velocities'}</small>
  {/if}
</div>

<style>
  .velocity-lane { display: grid; flex: none; align-items: center; border: 1px solid var(--line); border-radius: 3px; background: var(--grid-bg); overflow: hidden; min-width: 0; }
  .tools { align-self: stretch; background: var(--grid-header); display: flex; flex-direction: column; justify-content: space-evenly; align-items: center; gap: 2px; padding: 2px; }
  button, output, small { font-size: 11px; }
  output { color: var(--note-selected); font-variant-numeric: tabular-nums; }
  button { min-height: 24px; padding: 2px 6px; touch-action: manipulation; }
  .toggle { border: 0; background: transparent; padding-inline: 2px; }
  small { color: var(--muted); padding-left: 9px; }
  .velocity-plot { height: clamp(92px, 12vh, 132px); position: relative; overflow: hidden; touch-action: none; user-select: none; }
  .velocity-plot:focus-visible { outline: 1px solid var(--focus); outline-offset: -1px; }
  .velocity-plot small { position: absolute; top: 50%; left: 0; transform: translateY(-50%); pointer-events: none; }
  svg { position: absolute; inset: 0; pointer-events: none; }
  @media (pointer: coarse) { button { min-height: 32px; } }
</style>
