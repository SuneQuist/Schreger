<script lang="ts">
  import type { Note } from '../core/project';

  let {notes, start, duration, width}: {
    notes: readonly Note[];
    start: number;
    duration: number;
    width: number;
  } = $props();

  // Keep the full set of bounded note previews, including clipped notes.
  // One path avoids a positioned element and style updates per note.
  const pixels = $derived(Math.max(1, width - 2));
  const drawing = $derived.by(() => {
    let path = '', count = 0;
    for (const note of notes) {
      const offset = note.start - start;
      const from = Math.max(0, offset);
      const to = Math.min(duration, offset + note.duration);
      if (to <= from) continue;
      const x = from / duration * pixels;
      const y = 4.5 + (127 - note.key) / 127 * 20;
      const length = Math.max(1, (to - from) / duration * pixels);
      path += 'M' + x.toFixed(2) + ' ' + y.toFixed(2) + 'h' + length.toFixed(2);
      count++;
    }
    return {path, count};
  });
</script>

<span class="section-preview" aria-hidden="true">
  {#if drawing.count}
    <svg viewBox={`0 0 ${pixels} 28`} preserveAspectRatio="none" focusable="false">
      <path d={drawing.path} data-notes={drawing.count} fill="none" stroke="var(--section-color)" stroke-width="3"/>
    </svg>
  {/if}
</span>

<style>
  svg { display: block; width: 100%; height: 100%; }
</style>
