<script lang="ts">
  import { PANEL_MIN_WIDTH, PANEL_MAX_WIDTH } from '../core/preferences';
  import { clamp } from '../core/project';

  let { label, width, reverse = false, onResize }: {
    label: string;
    width: number;
    reverse?: boolean;
    onResize: (width: number) => void;
  } = $props();

  let drag: { pointer: number; x: number; width: number } | null = null;

  function resize(value: number) {
    onResize(clamp(Math.round(value), PANEL_MIN_WIDTH, PANEL_MAX_WIDTH));
  }

  function start(event: PointerEvent) {
    if (event.button !== 0)
      return;

    const handle = event.currentTarget as HTMLButtonElement;

    drag = { pointer: event.pointerId, x: event.clientX, width };
    handle.setPointerCapture(event.pointerId);
  }

  function move(event: PointerEvent) {
    if (!drag || drag.pointer !== event.pointerId)
      return;

    const direction = reverse ? -1 : 1;
    const offset = (event.clientX - drag.x) * direction;

    resize(drag.width + offset);
  }

  function stop(event: PointerEvent) {
    if (drag?.pointer === event.pointerId)
      drag = null;
  }

  function keydown(event: KeyboardEvent) {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')
      return;

    event.preventDefault();

    const direction = event.key === 'ArrowRight' ? 1 : -1;
    const offset = direction * (reverse ? -1 : 1) * 16;

    resize(width + offset);
  }
</script>

<button
  class="panel-resize"
  aria-label={`${label} width: ${width} pixels. Use left and right arrow keys to resize.`}
  title={`Drag to resize ${label.toLowerCase()}`}
  onpointerdown={start}
  onpointermove={move}
  onpointerup={stop}
  onpointercancel={stop}
  onlostpointercapture={stop}
  onkeydown={keydown}
></button>
