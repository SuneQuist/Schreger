<script lang="ts">
  import { formatNumber } from '../ui/numbers';
  import { draggedKnob, knobFraction, knobValue } from '../ui/knob';

  let { label, value, min, max, step = 1, unit = '', bipolar = false, automated = false,
    disabled = false, onPreview, onChange }: {
    label: string;
    value: number;
    min: number;
    max: number;
    step?: number;
    unit?: string;
    bipolar?: boolean;
    automated?: boolean;
    disabled?: boolean;
    onPreview?: (value: number) => void;
    onChange: (value: number) => void;
  } = $props();

  interface Drag {
    pointer: number;
    startY: number;
    original: number;
    value: number;
    fine: boolean;
  }

  let drag = $state<Drag | null>(null);
  let range = $derived({ min, max, step });
  let display = $derived(drag?.value ?? value);
  let fraction = $derived(knobFraction(display, range));
  let angle = $derived(135 + fraction * 270);
  let formatted = $derived(bipolar
    ? formatNumber(display) === '0' ? 'Center' : `${formatNumber(Math.abs(display))} ${display < 0 ? 'L' : 'R'}`
    : `${formatNumber(display)}${unit}`);

  function down(event: PointerEvent) {
    if (disabled || event.button !== 0 || drag)
      return;

    const control = event.currentTarget as HTMLInputElement;
    event.preventDefault();
    control.focus({ preventScroll: true });
    control.setPointerCapture(event.pointerId);

    drag = {
      pointer: event.pointerId,
      startY: event.clientY,
      original: value,
      value,
      fine: event.shiftKey
    };
  }

  function move(event: PointerEvent) {
    if (!drag || drag.pointer !== event.pointerId || disabled)
      return;

    const next = draggedKnob(drag.original, drag.startY - event.clientY, range, drag.fine);

    if (next === drag.value)
      return;

    drag.value = next;
    onPreview?.(next);
  }

  function finish(event: PointerEvent, cancel = false) {
    if (!drag || drag.pointer !== event.pointerId)
      return;

    const previous = drag;
    drag = null;

    if (cancel || disabled) {
      onPreview?.(previous.original);
    } else if (previous.value !== previous.original) {
      onChange(previous.value);
    }
  }

  function keydown(event: KeyboardEvent) {
    if (disabled || drag || event.ctrlKey || event.metaKey || event.altKey)
      return;

    let next = value;

    switch (event.key) {
      case 'ArrowUp': case 'ArrowRight': next += step; break;
      case 'ArrowDown': case 'ArrowLeft': next -= step; break;
      case 'PageUp': next += step * 10; break;
      case 'PageDown': next -= step * 10; break;
      case 'Home': next = min; break;
      case 'End': next = max; break;
      default: return;
    }

    event.preventDefault();
    next = knobValue(next, range);

    if (next !== value)
      onChange(next);
  }
</script>

<label class="hardware-knob" title={automated ? `${label}: automation controls this parameter during playback. This knob edits its base value.` : undefined}>
  <span class="knob-label">{label}{#if automated}<span class="automation-indicator" aria-hidden="true"> A</span>{/if}</span>
  <span class="knob-face">
    <svg viewBox="0 0 100 100" aria-hidden="true">
      {#each Array.from({ length: 25 }, (_, index) => index) as index}
        {@const radians = (135 + index * 270 / 24) * Math.PI / 180}
        <circle cx={50 + 43 * Math.cos(radians)} cy={50 + 43 * Math.sin(radians)} r="1.3"
          fill={index / 24 <= fraction ? '#bcbcbc' : '#505050'} />
      {/each}
      <circle class="knob-shadow" cx="50" cy="53" r="34" />
      <circle class="knob-body" cx="50" cy="50" r="33" />
      <circle cx="50" cy="50" r="30" fill="none" stroke="#2c2c2c" />
      <path d="M50 50H75" stroke="#e8e8e8" stroke-width="1.6" stroke-linecap="round"
        transform={`rotate(${angle} 50 50)`} />
    </svg>
    <!-- Native slider semantics, with hardware-style vertical dragging. -->
    <input class="knob-input" type="range" aria-label={label} aria-valuetext={formatted} title={automated ? 'Automation overrides the base value during playback.' : undefined}
      {min} {max} {step} value={display} {disabled} data-dragging={Boolean(drag)}
      onpointerdown={down} onpointermove={move} onpointerup={(event) => finish(event)}
      onpointercancel={(event) => finish(event, true)} onlostpointercapture={(event) => finish(event, true)}
      onkeydown={keydown} oninput={(event) => { if (!drag) onChange(Number(event.currentTarget.value)); }} />
  </span>
  <output>{formatted}</output>
</label>

<style>
  .hardware-knob {
    display: flex;
    min-width: 0;
    flex: 1;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    color: #f9f9f9;
    text-align: center;
  }

  .knob-label { font-size: 13px; }
  .automation-indicator { color: #b7a5ed; font-size: 10px; }
  .knob-face { position: relative; display: block; width: min(100%, 112px); aspect-ratio: 1; }
  svg { display: block; width: 100%; height: 100%; overflow: visible; }
  .knob-shadow { fill: #101010; filter: drop-shadow(0 3px 4px #0009); }
  .knob-body { fill: #292929; stroke: #494949; stroke-width: 1; }
  .knob-input {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    opacity: 0;
    margin: 0;
    cursor: ns-resize;
    touch-action: none;
  }
  .knob-face:focus-within { outline: 2px solid #ccc; outline-offset: 3px; border-radius: 50%; }
  .knob-face:has(input:disabled) { opacity: .48; }
  output { font-size: 12px; color: #d3d3d3; font-variant-numeric: tabular-nums; min-height: 1.3em; }
</style>
