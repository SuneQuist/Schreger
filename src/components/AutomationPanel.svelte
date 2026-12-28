<script lang="ts">
  import { soundHelp } from '../ui/sound-help';
  import { formatNumber, readDisplayedNumber, readInteger } from '../ui/numbers';
  import { onMount, untrack } from 'svelte';
  import { AUTOMATION_PARAMETERS, baseValue, isSwitchParameter, lanePoints, limitValue, moveAutomationPoints, parameters, sortedPoints, transitionValue, valueAt, type AutomationParameter, type AutomationPoint, type Curve } from '../core/automation';
  import { barBoundaries, boundaryIndex, clamp, PPQ, songTicks, type Project, type Track } from '../core/project';
  import { knobValue } from '../ui/knob';

  let { project, track, marker, playing, disabled, active, onChange }: {
    project: Project;
    track: Track;
    marker: number;
    playing: boolean;
    disabled: boolean;
    active: boolean;
    onChange: (points: AutomationPoint[]) => boolean;
  } = $props();

  let parameter = $state<AutomationParameter>('volume');
  let definition = $derived(AUTOMATION_PARAMETERS[parameter]);
  let switched = $derived(isSwitchParameter(parameter));
  let points = $derived(lanePoints(track, parameter));
  let base = $derived(baseValue(track.sound, parameter));
  let total = $derived(songTicks(project));
  let boundaries = $derived(barBoundaries(project, project.bars));
  let zoom = $state(1);
  let start = $state(0);
  let span = $derived(Math.min(total, Math.max(PPQ, total / zoom)));
  let left = $derived(clamp(start, 0, Math.max(0, total - span)));
  let right = $derived(left + span);
  let following = $state(true);
  let snap = $state(PPQ / 4);
  let curve = $state<Curve>('linear');
  let tickField = $state(0);
  let valueField = $state(80);
  let selectedTicks = $state<number[]>([]);
  let selected = $derived(new Set(selectedTicks));
  let chosen = $derived(selectedTicks.length === 1 ? points.find(point => point.tick === selectedTicks[0]) : undefined);
  let canvas = $state<HTMLCanvasElement>();
  let width = $state(0);
  let height = $state(0);

  interface Position { x: number; y: number; }
  interface Gesture {
    pointer: number;
    origin: Position;
    current: Position;
    kind: 'add' | 'move' | 'select';
    point?: AutomationPoint;
    before: number[];
    moved: boolean;
    preview: AutomationPoint[] | null;
  }

  let drag = $state<Gesture>();
  let selecting = $state(false);
  const axis = 42;
  const padding = 12;
  const footer = 22;
  let graphPoints = $derived(drag?.preview && drag.kind === 'move'
    ? sortedPoints([...points.filter(point => !selected.has(point.tick)), ...drag.preview])
    : drag?.preview && drag.kind === 'add' ? sortedPoints([...points, ...drag.preview]) : points);
  let highlighted = $derived(drag?.kind === 'move' && drag.preview
    ? new Set(drag.preview.map(point => point.tick)) : selected);

  function selectTicks(ticks: number[], lane = points) {
    selectedTicks = [...new Set(ticks)].sort((a, b) => a - b);
    const point = lane.find(item => item.tick === selectedTicks[0]);
    if (point) {
      tickField = point.tick;
      valueField = point.value;
      curve = point.curve;
    }
  }

  function selectPoint(point: AutomationPoint) {
    selectTicks([point.tick], [point]);
  }

  export function chooseParameter(next: AutomationParameter) {
    drag = undefined;
    parameter = next;
    curve = isSwitchParameter(next) ? 'step' : 'linear';
    selectedTicks = [];
    tickField = clamp(Math.round(marker), 0, total - 1);
    valueField = valueAt(lanePoints(track, next), baseValue(track.sound, next), tickField);
  }

  onMount(() => chooseParameter('volume'));

  // Project history replaces the lane. Drop stale selection/gesture state and
  // synchronize the numeric fields, without overwriting an in-progress edit.
  $effect(() => {
    const lane = points;
    untrack(() => {
      drag = undefined;
      const available = new Set(lane.map(point => point.tick));
      selectTicks(selectedTicks.filter(tick => available.has(tick)), lane);
    });
  });

  function writePoints(next: AutomationPoint[], replaced: ReadonlySet<number>) {
    if (disabled) return;
    const all = (track.automation ?? []).filter(item => item.parameter !== parameter || !replaced.has(item.tick));
    const updated = sortedPoints([...all, ...next]);
    const previous = track.automation ?? [];
    const same = updated.length === previous.length && updated.every((point, index) => {
      const old = previous[index];
      return point.parameter === old.parameter && point.tick === old.tick && point.value === old.value && point.curve === old.curve &&
        point.phase?.[0] === old.phase?.[0] && point.phase?.[1] === old.phase?.[1];
    });
    if (same || onChange(updated))
      selectTicks(next.map(point => point.tick), next);
  }

  function writePoint(point: AutomationPoint, original?: number) {
    if (disabled || !Number.isFinite(point.tick) || !Number.isFinite(point.value)) return;
    const next = { ...point, tick: clamp(Math.round(point.tick), 0, total - 1), value: limitValue(parameter, point.value) };
    if (original !== undefined && original !== next.tick && points.some(item => item.tick === next.tick)) {
      const existing = points.find(item => item.tick === original);
      if (existing) selectPoint(existing);
      return;
    }
    writePoints([next], new Set([original ?? next.tick]));
  }

  function applyFields() {
    if (selectedTicks.length > 1) {
      const next = points.filter(point => selected.has(point.tick)).map(point => point.curve === curve
        ? point : { parameter, tick: point.tick, value: point.value, curve });
      writePoints(next, selected);
      return;
    }
    const phase = chosen?.curve === curve ? chosen.phase : undefined;
    writePoint({ parameter, tick: tickField, value: valueField, curve, ...(phase ? { phase } : {}) }, chosen?.tick);
  }

  function removePoints(ticks: ReadonlySet<number>) {
    if (disabled || !ticks.size) return;
    writePoints([], ticks);
  }

  function keyboard(event: KeyboardEvent) {
    const target = event.target instanceof Element ? event.target : null;
    if (disabled || event.defaultPrevented || target?.closest('input, select, textarea, [contenteditable=true]')) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') {
      event.preventDefault();
      selectTicks(points.map(point => point.tick));
    } else if (!event.ctrlKey && !event.metaKey && !event.altKey && ['Delete', 'Backspace'].includes(event.key)) {
      if (!selectedTicks.length) return;
      event.preventDefault();
      removePoints(selected);
    }
  }

  function changeZoom(next: number) {
    const center = following ? marker : left + span / 2;
    zoom = clamp(next, 1, Math.max(1, total / PPQ));
    start = center - Math.max(PPQ, total / zoom) / 2;
  }

  function browse(tick: number) {
    following = false;
    start = clamp(tick, 0, Math.max(0, total - span));
  }

  $effect(() => {
    if (active && following && playing && (marker < left || marker >= right))
      start = clamp(marker - span * .1, 0, Math.max(0, total - span));
  });

  function xAt(tick: number) {
    return axis + (tick - left) / span * Math.max(1, width - axis - padding);
  }

  function yAt(value: number) {
    return padding + (definition.max - value) / (definition.max - definition.min) * Math.max(1, height - padding - footer);
  }

  function positionAt(event: MouseEvent): Position {
    const rect = canvas!.getBoundingClientRect();
    // Account for the canvas border: drawing and hit testing use CSS pixels.
    return { x: event.clientX - rect.left - canvas!.clientLeft, y: event.clientY - rect.top - canvas!.clientTop };
  }

  function inside(position: Position) {
    return position.x >= axis && position.x <= width - padding && position.y >= padding && position.y <= height - footer;
  }

  function pointAt(position: Position): AutomationPoint {
    const fraction = clamp((position.x - axis) / Math.max(1, width - axis - padding), 0, 1);
    const vertical = clamp((position.y - padding) / Math.max(1, height - padding - footer), 0, 1);
    const raw = left + fraction * span;
    const tick = snap ? Math.round(raw / snap) * snap : Math.round(raw);
    const value = knobValue(definition.max - vertical * (definition.max - definition.min), definition);
    return { parameter, tick: clamp(tick, 0, total - 1), value, curve };
  }

  function nearest(position: Position, radius = 16): AutomationPoint | undefined {
    let distance = radius;
    let result: AutomationPoint | undefined;
    for (const point of points) {
      if (point.tick < left || point.tick > right) continue;
      const next = Math.hypot(position.x - xAt(point.tick), position.y - yAt(point.value));
      if (next < distance) {
        result = point;
        distance = next;
      }
    }
    return result;
  }

  function down(event: PointerEvent) {
    if (disabled || event.button !== 0 || drag) return;
    const position = positionAt(event);
    const existing = nearest(position, event.pointerType === 'touch' ? 28 : event.pointerType === 'pen' ? 20 : 16);
    if (!existing && !inside(position)) return;
    event.preventDefault();
    canvas!.focus({ preventScroll: true });
    following = false;
    const before = [...selectedTicks];

    if (event.shiftKey || selecting) {
      drag = { pointer: event.pointerId, origin: position, current: position, kind: 'select', point: existing, before, moved: false, preview: null };
    } else {
      const added = pointAt(position);
      // Do not silently overwrite an existing point at the same snapped tick.
      const hit = existing ?? points.find(point => point.tick === added.tick);
      if (hit && !selected.has(hit.tick)) selectPoint(hit);
      if (!hit) selectedTicks = [];
      drag = { pointer: event.pointerId, origin: position, current: position, kind: hit ? 'move' : 'add', point: hit ?? added, before, moved: false, preview: hit ? null : [added] };
    }
    canvas!.setPointerCapture(event.pointerId);
  }

  function move(event: PointerEvent) {
    if (!drag || drag.pointer !== event.pointerId || disabled) return;
    const position = positionAt(event);
    drag.current = position;
    if (!drag.moved && Math.hypot(position.x - drag.origin.x, position.y - drag.origin.y) < 4) return;
    drag.moved = true;

    if (drag.kind === 'select') {
      const x1 = Math.min(drag.origin.x, position.x), x2 = Math.max(drag.origin.x, position.x);
      const y1 = Math.min(drag.origin.y, position.y), y2 = Math.max(drag.origin.y, position.y);
      const hits = points.filter(point => point.tick >= left && point.tick <= right && xAt(point.tick) >= x1 && xAt(point.tick) <= x2 && yAt(point.value) >= y1 && yAt(point.value) <= y2);
      selectTicks([...drag.before, ...hits.map(point => point.tick)]);
    } else if (drag.kind === 'add') {
      const point = pointAt(position);
      drag.preview = points.some(item => item.tick === point.tick) ? null : [point];
    } else {
      const raw = (position.x - drag.origin.x) * span / Math.max(1, width - axis - padding);
      const ticks = snap ? Math.round(raw / snap) * snap : Math.round(raw);
      const values = (drag.origin.y - position.y) * (definition.max - definition.min) / Math.max(1, height - padding - footer);
      const offset = Math.round(values / definition.step) * definition.step;
      drag.preview = moveAutomationPoints(points, selected, ticks, offset, total);
    }
  }

  function finish(event: PointerEvent, cancel = false) {
    if (!drag || drag.pointer !== event.pointerId) return;
    const edit = drag;
    drag = undefined;
    if (cancel || disabled) {
      selectTicks(edit.before);
      return;
    }
    if (edit.kind === 'select') {
      if (!edit.moved && edit.point) {
        const tick = edit.point.tick;
        selectTicks(selected.has(tick) ? selectedTicks.filter(value => value !== tick) : [...selectedTicks, tick]);
      }
    } else if (edit.kind === 'add' && edit.preview) {
      writePoints(edit.preview, new Set());
    } else if (edit.kind === 'move' && edit.moved && edit.preview) {
      writePoints(edit.preview, selected);
    } else if (edit.kind === 'move' && !edit.moved && edit.point) {
      selectPoint(edit.point);
    }
  }

  $effect(() => {
    const surface = canvas;
    if (!active || !surface || width < 60 || height < 40)
      return;
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    if (surface.width !== Math.round(width * ratio) || surface.height !== Math.round(height * ratio)) {
      surface.width = Math.round(width * ratio);
      surface.height = Math.round(height * ratio);
    }
    const ctx = surface.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.fillStyle = '#101010';
    ctx.fillRect(0, 0, width, height);
    ctx.font = '11px Roboto, sans-serif';
    ctx.strokeStyle = '#343434';
    ctx.fillStyle = '#bbb';
    ctx.textAlign = 'right';
    for (let index = 0; index <= 4; index++) {
      const value = definition.max - (definition.max - definition.min) * index / 4;
      const y = yAt(value);
      ctx.beginPath(); ctx.moveTo(axis, y); ctx.lineTo(width - padding, y); ctx.stroke();
      if (!switched || index === 0 || index === 4)
        ctx.fillText(switched ? value ? 'On' : 'Off' : formatNumber(value), axis - 6, y + 3);
    }
    const first = boundaryIndex(boundaries, left);
    const last = boundaryIndex(boundaries, Math.max(left, right - .001));
    const stride = Math.max(1, Math.ceil((last - first + 1) / Math.max(2, (width - axis) / 48)));
    ctx.textAlign = 'center';
    for (let bar = first; bar <= last; bar += stride) {
      const x = xAt(boundaries[bar]);
      if (x < axis) continue;
      ctx.beginPath(); ctx.moveTo(x, padding); ctx.lineTo(x, height - footer); ctx.stroke();
      ctx.fillText(String(bar + 1), x + 7, height - 6);
    }

    ctx.save();
    ctx.beginPath(); ctx.rect(axis, padding, width - axis - padding, height - padding - footer); ctx.clip();
    const lane = graphPoints;
    let previousTick = 0;
    let previousValue = base;
    ctx.strokeStyle = '#b7a5ed';
    ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(xAt(left), yAt(valueAt(lane, base, left)));
    for (const point of lane) {
      if (point.tick > left) {
        const from = Math.max(previousTick, left);
        const to = Math.min(point.tick, right);
        if (to >= from) {
          if (point.curve === 'step') {
            ctx.lineTo(xAt(to), yAt(previousValue));
            if (point.tick <= right) ctx.lineTo(xAt(point.tick), yAt(point.value));
          } else {
            // Sample the same transition used by audio scheduling. No visual
            // smoothing of imported steps or invented playback overshoots.
            const divisions = point.curve === 'smooth' ? Math.max(1, Math.ceil((xAt(to) - xAt(from)) / 3)) : 1;
            for (let index = 1; index <= divisions; index++) {
              const tick = from + (to - from) * index / divisions;
              const value = transitionValue(previousValue, point, (tick - previousTick) / (point.tick - previousTick));
              ctx.lineTo(xAt(tick), yAt(value));
            }
          }
        }
      }
      if (point.tick > right) break;
      previousTick = point.tick;
      previousValue = point.value;
    }
    ctx.lineTo(xAt(right), yAt(valueAt(lane, base, right)));
    ctx.stroke();
    for (const point of lane) {
      if (point.tick < left || point.tick > right) continue;
      const picked = highlighted.has(point.tick);
      ctx.fillStyle = picked ? '#eee5ff' : '#9586d2';
      ctx.beginPath(); ctx.arc(xAt(point.tick), yAt(point.value), picked ? 5.5 : 4, 0, 2 * Math.PI); ctx.fill();
    }
    if (drag?.kind === 'select' && drag.moved) {
      const { origin, current } = drag;
      ctx.fillStyle = '#9586d233'; ctx.strokeStyle = '#c6b7f4'; ctx.lineWidth = 1;
      const x = Math.min(origin.x, current.x), y = Math.min(origin.y, current.y);
      const w = Math.abs(current.x - origin.x), h = Math.abs(current.y - origin.y);
      ctx.fillRect(x, y, w, h); ctx.strokeRect(x, y, w, h);
    }
    if (marker >= left && marker <= right) {
      ctx.strokeStyle = '#bcbcbc';
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(xAt(marker), padding); ctx.lineTo(xAt(marker), height - footer); ctx.stroke();
    }
    ctx.restore();
  });
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions (Keyboard selection and deletion are scoped to this editor.) -->
<section class="automation-panel" aria-label="Instrument automation" onkeydown={keyboard}>
  <div class="automation-toolbar">
    <label>Parameter <select value={parameter} onchange={event => chooseParameter(event.currentTarget.value as AutomationParameter)}>
      {#each parameters as item}<option value={item}>{AUTOMATION_PARAMETERS[item].label}</option>{/each}
    </select></label>
    <label>Snap <select bind:value={snap}>
      <option value={0}>Off</option><option value={PPQ}>1/4</option><option value={PPQ/2}>1/8</option><option value={PPQ/4}>1/16</option><option value={PPQ/8}>1/32</option>
    </select></label>
    <button class={selecting ? 'primary' : ''} aria-pressed={selecting} disabled={disabled} onclick={() => selecting = !selecting}>Select</button>
  </div>
  <small>{soundHelp(definition.label)} Snap aligns edits to the chosen note division.</small>
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions a11y_no_noninteractive_tabindex (Custom graph keyboard controls; numeric editing alternatives below.) -->
  <canvas class="automation-graph" bind:this={canvas} bind:clientWidth={width} bind:clientHeight={height}
    aria-label={`${definition.label} automation timeline`} tabindex="0" aria-keyshortcuts="Control+A Meta+A Delete Backspace" onpointerdown={down} onpointermove={move}
    onpointerup={event => finish(event)} onpointercancel={event => finish(event, true)} onlostpointercapture={event => finish(event, true)}
    oncontextmenu={event => { event.preventDefault(); const hit = nearest(positionAt(event)); if (hit) removePoints(selected.has(hit.tick) ? selected : new Set([hit.tick])); }}></canvas>
  <div class="automation-nav">
    <button aria-label="Zoom out automation" disabled={zoom <= 1} onclick={() => changeZoom(zoom / 2)}>−</button>
    <button aria-label="Zoom in automation" disabled={span <= PPQ} onclick={() => changeZoom(zoom * 2)}>+</button>
    <button onclick={() => { zoom = 1; start = 0; following = false; }}>Fit</button>
    <button class={following ? 'primary' : ''} aria-pressed={following} onclick={() => { following = !following; if (following) start = marker - span * .1; }}>Follow</button>
    <input type="range" aria-label="Browse automation timeline" min="0" max={Math.max(0, total-span)} step="1" value={left} disabled={span >= total} oninput={event => browse(Number(event.currentTarget.value))} />
    <small>Bars {boundaryIndex(boundaries, left)+1}–{boundaryIndex(boundaries, Math.max(left,right-.001))+1}</small>
  </div>
  <div class="automation-edit">
    <label>Tick
      <input aria-label="Automation tick" type="number" min="0" max={total-1} step="1"
        value={tickField} disabled={disabled || selectedTicks.length > 1}
        oninput={event => tickField = event.currentTarget.valueAsNumber}
        onchange={event => {
          if (Number.isFinite(tickField)) tickField = readInteger(event.currentTarget, tickField);
        }} />
    </label>
    {#if switched}
      <label>Value <select aria-label="Automation switch value" value={valueField} disabled={disabled || selectedTicks.length > 1}
        onchange={event => valueField = Number(event.currentTarget.value)}><option value={0}>Off</option><option value={100}>On</option></select></label>
    {:else}
    <label>Value {definition.unit}<input aria-label="Automation value" type="number" min={definition.min} max={definition.max} step="any" value={formatNumber(valueField)} disabled={disabled || selectedTicks.length > 1} onchange={event => valueField = readDisplayedNumber(event.currentTarget, valueField)}/></label>
    {/if}
    <label>Transition <select bind:value={curve} disabled={disabled || switched}>
      {#if !switched}<option value="linear">Linear</option><option value="smooth">Smooth</option>{/if}<option value="step">Step</option>
    </select></label>
    <button class="primary" disabled={disabled || !Number.isFinite(tickField) || !Number.isFinite(valueField)} onclick={applyFields}>{selectedTicks.length > 1 ? 'Set transition' : 'Set point'}</button>
    <button disabled={disabled || !selectedTicks.length} onclick={() => removePoints(selected)}>Delete</button>
    <button disabled={!points.length} onclick={() => { const next = points.find(point => point.tick > (selectedTicks.at(-1) ?? -1)) ?? points[0]; selectPoint(next); browse(next.tick-span*.2); }}>Next point</button>
    <button disabled={disabled} onclick={() => { selectedTicks = []; tickField = clamp(Math.round(marker),0,total-1); valueField = valueAt(points,base,tickField); }}>At marker</button>
  </div>
  <small>Tick sets when the point happens. Value sets the target. {switched ? 'Switches jump instantly.' : 'Transition sets how the sound reaches it.'}</small>
  <small>{points.length} points · {selectedTicks.length} selected · Base {formatNumber(base)}{definition.unit} · {disabled ? 'Pause to edit.' : 'Click/drag points · Shift or Select for groups.'}</small>
  {#if parameter === 'volume'}
    <small>The Volume knob controls the overall level while this lane shapes it over time. A knob value of 0 keeps the instrument silent.</small>
  {/if}
</section>

<style>
  .automation-panel { display:flex; flex-direction:column; gap:7px; padding:10px; border:1px solid #333; background:#222; min-width:0; }
  .automation-toolbar,.automation-nav,.automation-edit { display:flex; align-items:center; flex-wrap:wrap; gap:6px; min-width:0; }
  label { display:flex; align-items:center; gap:5px; font-size:12px; color:#ccc; }
  .automation-toolbar select { min-width:100px; }
  .automation-graph { width:100%; height:clamp(112px, 20vh, 185px); display:block; touch-action:none; cursor:crosshair; border:1px solid #333; }
  .automation-graph:focus-visible { outline:2px solid #ccc; outline-offset:1px; }
  .automation-nav input { flex:1 1 80px; min-width:70px; }
  .automation-edit input { width:86px; }
  .automation-edit select { min-width:88px; }
  small { font-size:12px; color:#bbb; line-height:1.35; }
  @media(max-width:560px) {
    .automation-panel { padding:7px; }
    .automation-edit,.automation-toolbar { gap:8px; }
    .automation-graph { height:180px; }
  }
  @media(pointer:coarse), (max-width:560px) {
    .automation-panel button, .automation-panel select, .automation-panel input:not([type=range]) { min-height:44px; font-size:16px; }
    .automation-panel label { font-size:14px; }
  }
</style>
