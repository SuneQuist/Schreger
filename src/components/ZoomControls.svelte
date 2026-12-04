<script lang="ts">
  import { DEFAULT_ZOOM, MAX_ZOOM, stepZoom } from '../core/timeline';

  let { label, zoom, minimum, onZoom }: {
    label: string;
    zoom: number;
    minimum: number;
    onZoom: (zoom: number) => void;
  } = $props();
</script>

<div class="zoom-controls" role="group" aria-label={`${label} zoom`}>
  <button
    aria-label={`Zoom out ${label}`}
    title="Zoom out (−)"
    disabled={zoom <= minimum}
    onclick={() => onZoom(stepZoom(zoom, -1, minimum))}
  >−</button>

  <button
    class="zoom-reset"
    aria-label={`Reset ${label} zoom to 100 percent`}
    title="Reset zoom (0)"
    onclick={() => onZoom(DEFAULT_ZOOM)}
  >{zoom}%</button>

  <button
    aria-label={`Zoom in ${label}`}
    title="Zoom in (+)"
    disabled={zoom >= MAX_ZOOM}
    onclick={() => onZoom(stepZoom(zoom, 1, minimum))}
  >+</button>
</div>
