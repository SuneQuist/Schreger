<script lang="ts">
  import ActionIcon from './ActionIcon.svelte';
  import { formatZoom } from '../ui/numbers';
  import { DEFAULT_ZOOM, MAX_ZOOM, stepZoom } from '../core/timeline';

  let { label, zoom, minimum, onZoom, fitPage = false }: {
    label: string;
    zoom: number;
    minimum: number;
    fitPage?: boolean;
    onZoom: (zoom: number) => void;
  } = $props();
</script>

<div class="zoom-controls" role="group" aria-label={`${label} zoom`}>
  <button
    aria-label={`Zoom out ${label}`}
    title="Zoom out (−)"
    disabled={zoom <= minimum}
    onclick={() => onZoom(stepZoom(zoom, -1, minimum))}
  ><ActionIcon name="remove" /></button>

  <button
    class="zoom-reset"
    aria-label={fitPage ? 'Fit scoresheet page to view' : `Reset ${label} zoom to 100 percent`}
    title={fitPage ? 'Fit page (0)' : 'Reset zoom (0)'}
    onclick={() => onZoom(DEFAULT_ZOOM)}
  >{formatZoom(zoom)}</button>

  <button
    aria-label={`Zoom in ${label}`}
    title="Zoom in (+)"
    disabled={zoom >= MAX_ZOOM}
    onclick={() => onZoom(stepZoom(zoom, 1, minimum))}
  ><ActionIcon name="add" /></button>
</div>
