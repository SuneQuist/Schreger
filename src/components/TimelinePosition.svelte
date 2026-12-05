<script lang="ts">
  import { measureAt, PPQ, type Project } from '../core/project';
  let { project, totalTicks, measureTicks, beatTicks, position, loop, loopStart, loopEnd,
    disabled, onSeek, onLoop }: {
    project?: Project;
    totalTicks: number;
    measureTicks: number;
    beatTicks: number;
    position: number;
    loop: boolean;
    loopStart: number;
    loopEnd: number;
    disabled: boolean;
    onSeek: (tick: number) => void;
    onLoop: (start: number, end: number) => void;
  } = $props();

  let seekDraft = $state<number | null>(null);

  function positionLabel(tick: number): string {
    const measure = project ? measureAt(project, tick) : undefined;
    const bar = measure ? measure.bar + 1 : Math.floor(tick / measureTicks) + 1;
    const beat = measure ? Math.floor((tick - measure.start) / (PPQ * 4 / measure.meter[1])) + 1 : Math.floor(tick % measureTicks / beatTicks) + 1;

    return tick === totalTicks ? 'End' : `${bar}:${beat}`;
  }
</script>

<div class="seek-row">
  <label for="seek-position">Position {positionLabel(position)}</label>
  <input id="seek-position" type="range" min="0" max={totalTicks} step="1"
    value={seekDraft ?? Math.round(position)} {disabled}
    oninput={(event) => seekDraft = Number(event.currentTarget.value)}
    onblur={() => seekDraft = null}
    onchange={(event) => {
      const tick = Number(event.currentTarget.value);

      seekDraft = null;
      onSeek(tick);
    }} />
  {#if loop}
    <small>Loop {positionLabel(loopStart)}–{positionLabel(loopEnd)}</small>
    <button class="quiet" {disabled} onclick={() => onLoop(0, totalTicks)}>Whole song</button>
  {/if}
</div>
