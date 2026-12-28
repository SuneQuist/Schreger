<script module lang="ts">
  const ticks = Array.from({ length: 25 }, (_, index) => {
    const radians = (135 + index * 270 / 24) * Math.PI / 180;
    return { x: 50 + 43 * Math.cos(radians), y: 50 + 43 * Math.sin(radians) };
  });
</script>

<script lang="ts">
  import { soundHelp } from '../ui/sound-help';
  import { formatNumber, gainLabel } from '../ui/numbers';
  import { draggedKnob, knobFraction, knobValue } from '../ui/knob';

  let { label, help, value, defaultValue, min, max, step = 1, unit = '', bipolar = false, automated = false, relativeAutomation = false, decibels = false,
    disabled = false, onPreview, onChange }: {
    label: string;
    help?: string;
    value: number;
    defaultValue: number;
    min: number;
    max: number;
    step?: number;
    unit?: string;
    bipolar?: boolean;
    automated?: boolean;
    relativeAutomation?: boolean;
    decibels?: boolean;
    disabled?: boolean;
    onPreview?: (value: number) => void;
    onChange: (value: number) => void;
  } = $props();

  const descriptionId = $props.id();
  let description = $derived(help ?? soundHelp(label));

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
  let automationHelp = $derived(automated ? relativeAutomation
    ? 'This knob sets the overall volume, including automated changes. Zero keeps the instrument silent.'
    : `${label}: automation controls this parameter during playback. This knob edits its base value.`
    : undefined);
  let fraction = $derived(knobFraction(display, range));
  let angle = $derived(135 + fraction * 270);
  let formatted = $derived(formatValue(display));
  let resetValue = $derived(knobValue(defaultValue, range));
  let resetLabel = $derived(`Reset ${label} to ${formatValue(resetValue)}`);

  function formatValue(next: number) {
    return bipolar
      ? formatNumber(next) === '0' ? 'Center' : `${formatNumber(Math.abs(next))} ${next < 0 ? 'L' : 'R'}`
      : `${formatNumber(next)}${unit}`;
  }

  function reset() {
    if (!disabled && !drag && value !== resetValue)
      onChange(resetValue);
  }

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

<div class="hardware-knob" role="group" aria-label={label} title={automationHelp}>
  <span class="knob-label">{label}{#if automated}<span class="automation-indicator" aria-hidden="true"> A</span>{/if}</span>
  <span class="knob-face">
    <svg viewBox="0 0 100 100" aria-hidden="true">
      {#each ticks as tick, index}
        <circle cx={tick.x} cy={tick.y} r="1.3"
          fill={index / 24 <= fraction ? '#bcbcbc' : '#505050'} />
      {/each}
      <circle class="knob-shadow" cx="50" cy="53" r="34" />
      <circle class="knob-body" cx="50" cy="50" r="33" />
      <circle cx="50" cy="50" r="30" fill="none" stroke="#2c2c2c" />
      <path d="M50 50H75" stroke="#e8e8e8" stroke-width="1.6" stroke-linecap="round"
        transform={`rotate(${angle} 50 50)`} />
    </svg>
    <!-- Native slider semantics, with hardware-style vertical dragging. -->
    <input class="knob-input" type="range" aria-label={label} aria-describedby={description ? descriptionId : undefined} aria-valuetext={decibels ? formatted + ', ' + gainLabel(display) : formatted} title={automationHelp}
      {min} {max} {step} value={display} {disabled} data-dragging={Boolean(drag)}
      onpointerdown={down} onpointermove={move} onpointerup={(event) => finish(event)}
      onpointercancel={(event) => finish(event, true)} onlostpointercapture={(event) => finish(event, true)}
      onkeydown={keydown} oninput={(event) => { if (!drag) onChange(Number(event.currentTarget.value)); }} />
  </span>
  <button class="knob-value" type="button" {disabled} aria-label={resetLabel}
    title={`${resetLabel}. Double-click, or press Enter when focused.`}
    ondblclick={reset} onclick={(event) => { if (event.detail === 0) reset(); }}>{formatted}
    {#if decibels}<span class={display > 100 ? 'boost' : ''}>{gainLabel(display)}</span>{/if}
  </button>
  {#if description}<small class="knob-help" id={descriptionId}>{description}</small>{/if}
</div>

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

  .knob-help {
    font-size: 12px;
    color: #bdbdbd;
    font-weight: 400;
    line-height: 1.4;
    max-width: 22ch;
    text-wrap: pretty;
    overflow-wrap: anywhere;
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
  .knob-value {
    border: 0;
    border-radius: 3px;
    background: transparent;
    box-shadow: none;
    padding: 2px 6px;
    font: inherit;
    font-size: 12px;
    color: #d3d3d3;
    font-variant-numeric: tabular-nums;
    min-height: 1.3em;
    cursor: pointer;
    user-select: none;
    touch-action: manipulation;
  }
  .knob-value span { display: block; white-space: nowrap; font-size: 11px; margin-top: 3px; }
  .boost { color: #edbd82; }
  .knob-value:hover:not(:disabled) { color: #fff; background: #ffffff0d; }
  .knob-value:focus-visible { outline: 2px solid #ccc; outline-offset: 2px; }
  .knob-value:disabled { cursor: default; opacity: .48; }
</style>
