<script lang="ts">
  import { clamp } from '../core/project';
  import { rulerMarks } from '../core/timeline';

  let { bars, totalTicks, beatTicks, position, loop, loopStart, loopEnd, pixelWidth,
    disabled, onSeek, onLoop, allowLoop = true }: {
    bars: number;
    totalTicks: number;
    pixelWidth: number;
    beatTicks: number;
    position: number;
    loop: boolean;
    loopStart: number;
    loopEnd: number;
    disabled: boolean;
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

  function down(event: PointerEvent) {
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
    const start = Math.floor(Math.min(first, last) / beatTicks) * beatTicks;
    const end = Math.ceil(Math.max(first, last) / beatTicks) * beatTicks;

    return [clamp(start, 0, totalTicks - beatTicks), clamp(end, start + beatTicks, totalTicks)];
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
  title={allowLoop ? "Click to seek; drag to select a loop region" : "Set playback position"}
  aria-label={allowLoop ? "Timeline ruler: click to seek, drag to select a loop region" : "Timeline ruler: set playback position"}
  onpointerdown={down} onpointermove={move} onpointerup={up}
  onpointercancel={() => drag = null} onlostpointercapture={() => drag = null}
  onclick={(event) => { if (event.detail === 0) onSeek(0); }}>
  <span class="bar-ruler">
    {#each marks as mark (mark.bar)}
      <span style:flex={`0 0 ${mark.length / bars * 100}%`}>{mark.bar + 1}</span>
    {/each}
  </span>

  {#if allowLoop && (loop || previewRegion)}
    {@const start = previewRegion?.[0] ?? loopStart}
    {@const end = previewRegion?.[1] ?? loopEnd}

    <span class="loop-region" style:left={`${percent(start)}%`}
      style:width={`${percent(end) - percent(start)}%`}></span>
  {/if}

  <span class="ruler-position" style:left={`min(${percent(position)}%, calc(100% - 2px))`}></span>
</button>
