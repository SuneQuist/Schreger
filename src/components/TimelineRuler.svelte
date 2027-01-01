<script lang="ts">
  import { clamp, measureAt, PPQ, type Project, type MeterChange } from '../core/project';
  import { rulerMarks } from '../core/timeline';

  let { project, bars, boundaries, meterChanges = [], totalTicks, beatTicks, position, loop, loopStart, loopEnd, pixelWidth,
    disabled, onSeek, onLoop, nativeTouch = false, allowLoop = true }: {
    project?: Project;
    bars: number;
    boundaries?: readonly number[];
    meterChanges?: readonly MeterChange[];
    totalTicks: number;
    pixelWidth: number;
    beatTicks: number;
    position: number;
    loop: boolean;
    loopStart: number;
    loopEnd: number;
    disabled: boolean;
    nativeTouch?: boolean;
    allowLoop?: boolean;
    onSeek: (tick: number) => void;
    onLoop: (start: number, end: number) => void;
  } = $props();

  let marks = $derived(rulerMarks(bars, Math.max(1, Math.floor(pixelWidth / 44))));

  let ruler: HTMLButtonElement;
  let drag = $state<{ pointer: number; x: number; start: number; end: number } | null>(null);

  function percent(tick: number): number {
    return clamp(tick / totalTicks * 100, 0, 100);
  }

  function tickAt(x: number): number {
    const bounds = ruler.getBoundingClientRect();
    const fraction = clamp((x - bounds.left) / Math.max(1, bounds.width), 0, 1);

    return Math.round(totalTicks * fraction);
  }

  // In scroll mode wait for the browser to recognize a tap. A native pan
  // cancels the pointer and never starts a loop or captures a finger.
  let touchTap = false;
  function down(event: PointerEvent) {
    touchTap = nativeTouch && event.pointerType === 'touch';
    if (touchTap) return;
    if (disabled || event.button !== 0)
      return;

    const tick = tickAt(event.clientX);

    drag = { pointer: event.pointerId, x: event.clientX, start: tick, end: tick };
    ruler.setPointerCapture(event.pointerId);
  }

  function move(event: PointerEvent) {
    if (!drag || drag.pointer !== event.pointerId)
      return;

    drag = { ...drag, end: tickAt(event.clientX) };
  }

  function snapRegion(first: number, last: number): [number, number] {
    const low = clamp(Math.min(first, last), 0, totalTicks - 1);
    const high = clamp(Math.max(first, last), 0, totalTicks);
    const left = project ? measureAt(project, low) : { start: 0, meter: undefined, end: totalTicks };
    const right = project ? measureAt(project, Math.min(high, totalTicks - 1)) : { start: 0, meter: undefined, end: totalTicks };
    const leftBeat = left.meter ? PPQ * 4 / left.meter[1] : beatTicks;
    const rightBeat = right.meter ? PPQ * 4 / right.meter[1] : beatTicks;
    const start = left.start + Math.floor((low - left.start) / leftBeat) * leftBeat;
    const end = Math.min(right.end, right.start + Math.ceil((high - right.start) / rightBeat) * rightBeat);
    return [start, clamp(Math.max(start + leftBeat, end), start + 1, totalTicks)];
  }

  let previewRegion = $derived(allowLoop && drag && Math.abs(drag.end - drag.start) >= beatTicks / 4
    ? snapRegion(drag.start, drag.end)
    : null);

  function up(event: PointerEvent) {
    const gesture = drag;

    if (!gesture || gesture.pointer !== event.pointerId)
      return;

    drag = null;

    if (ruler.hasPointerCapture(event.pointerId))
      ruler.releasePointerCapture(event.pointerId);

    const tick = tickAt(event.clientX);

    if (!allowLoop || Math.abs(event.clientX - gesture.x) < 5) {
      onSeek(tick);

      return;
    }

    const [start, end] = snapRegion(gesture.start, tick);

    onLoop(start, end);
  }

</script>

<button class="timeline-ruler" bind:this={ruler} {disabled}
  title={nativeTouch ? "Tap to seek. Enable Drag to draw a loop." : allowLoop ? "Click to seek; drag to select a loop region" : "Set playback position"}
  aria-label={nativeTouch ? "Timeline ruler: tap to seek, swipe to scroll" : allowLoop ? "Timeline ruler: click to seek, drag to select a loop region" : "Timeline ruler: set playback position"}
  onpointerdown={down} onpointermove={move} onpointerup={up}
  onpointercancel={() => { drag = null; touchTap = false; }} onlostpointercapture={() => drag = null}
  onclick={(event) => {
    if (event.detail === 0) onSeek(0);
    else if (nativeTouch && touchTap) onSeek(tickAt(event.clientX));
    touchTap = false;
  }}>
  <span class="bar-ruler">
    {#each marks as mark (mark.bar)}
      {@const width = boundaries ? (boundaries[mark.bar + mark.length] - boundaries[mark.bar]) / totalTicks : mark.length / bars}
      <span style:flex={`0 0 ${width * 100}%`}>{mark.bar + 1}</span>
    {/each}
  </span>

  {#each meterChanges as change (change.bar)}
    {#if boundaries && change.bar < bars}
      <span class="meter-marker" style:left={`${percent(boundaries[change.bar])}%`} title={`Bar ${change.bar + 1}: ${change.timeSignature.join('/')}`}>{change.timeSignature.join('/')}</span>
    {/if}
  {/each}

  {#if allowLoop && (loop || previewRegion)}
    {@const start = previewRegion?.[0] ?? loopStart}
    {@const end = previewRegion?.[1] ?? loopEnd}

    <span class="loop-region" style:left={`${percent(start)}%`}
      style:width={`${percent(end) - percent(start)}%`}></span>
  {/if}

  <span class="ruler-position" style:left="0"
    style:transform={`translateX(${Math.max(0, Math.min(pixelWidth - 2, position / totalTicks * pixelWidth))}px)`}></span>
</button>

<style>
  .meter-marker { position: absolute; z-index: 1; top: 0; height: 100%; padding: 2px 3px; border-left: 1px solid currentColor; background: var(--control); color: var(--text); font-size: 10px; pointer-events: none; overflow: hidden; max-width: 36px; }
</style>
