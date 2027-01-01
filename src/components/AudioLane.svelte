<script lang="ts">
  import { MEDIA, clamp, type AudioTrack, type AudioClip, type Project } from '../core/project';
  import { SECTION_SNAP } from '../core/arrangement';
  import { editAudio, clipEnd, splitAudio, type AudioEdit } from '../core/audio-clips';
  import { formatDuration } from '../core/duration';
  import type { EditorTool } from '../core/timeline';
  import type { TempoMap } from '../core/tempo';
  import type { TimelineContext } from '../ui/context-menu';
  import { formatNumber, readPreciseNumber } from '../ui/numbers';
  import ContextMenu from './ContextMenu.svelte';
  import AudioWaveform from './AudioWaveform.svelte';

  let { project, nativeTouch = false, track, selected, position, totalTicks, map, scale, viewportWidth, disabled, seekDisabled, tool,
    onSelect, onChange, onSeek, onError }: {
    project: Project; nativeTouch?: boolean; track: AudioTrack; selected?: string; position: number; totalTicks: number;
    map: TempoMap; scale: number; viewportWidth: number; disabled: boolean; seekDisabled: boolean; tool: EditorTool;
    onSelect: (clip: AudioClip) => void; onChange: (id: string, value: AudioTrack | null) => boolean;
    onSeek: (at: number) => void; onError: (message: string) => void;
  } = $props();
  let lane: HTMLDivElement;
  let active = $derived(track.clips.find(c => c.id === selected));
  let media = $derived(track[MEDIA]);
  let context = $state.raw<TimelineContext | null>(null);
  let drag = $state.raw<{ pointer: number; x: number; source: AudioClip; side: AudioEdit;
    preview?: AudioClip; startScale: number } | null>(null);

  function width(clip: AudioClip) { return Math.max(2, (clipEnd(map, clip) - clip.tick) * scale); }
  function display(clip: AudioClip) {
    return drag?.source.id === clip.id && drag.preview ? drag.preview : clip;
  }
  function at(x: number) {
    return clamp((x - lane.getBoundingClientRect().left) / scale, 0, totalTicks - 1);
  }
  function change(patch: Partial<AudioTrack>) { return onChange(track.id, { ...track, ...patch }); }
  function remove(clip: AudioClip) {
    if (!disabled) change({clips:track.clips.filter(c => c.id !== clip.id)});
  }
  function inside(clip: AudioClip, tick: number) {
    const seconds = map.secondsAt(tick) - map.secondsAt(clip.tick);
    return seconds >= .01 && seconds <= clip.length - .01;
  }
  function split(clip: AudioClip, tick: number) {
    try {
      const next = splitAudio(project, track, clip, tick);
      if (next !== track && onChange(track.id, next)) onSelect(next.clips[track.clips.indexOf(clip) + 1] ?? next.clips[0]);
    } catch (error) { onError(String(error)); }
  }
  function apply(clip: AudioClip) {
    const clips = track.clips.map(c => c.id === clip.id ? clip : c);
    change({ clips });
  }
  let touchTap = false;
  function down(e: PointerEvent, clip: AudioClip) {
    touchTap = nativeTouch && e.pointerType === 'touch';
    if (touchTap) return;
    if (e.button !== 0 || drag || tool === 'pan') return;
    onSelect(clip);
    if (tool === 'seek' || e.ctrlKey || e.metaKey || disabled) {
      if (!seekDisabled) onSeek(at(e.clientX));
      return;
    }
    if (tool === 'erase') { remove(clip); return; }
    const edge = (e.target as HTMLElement).dataset.edge;
    const side = edge === 'left' || edge === 'right' ? edge : 'move';
    drag = { pointer:e.pointerId, x:e.clientX, source:clip, side, startScale:scale };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }
  function move(e: PointerEvent) {
    if (!drag || drag.pointer !== e.pointerId || disabled) return;
    const delta = e.clientX - drag.x;
    if (!drag.preview && Math.abs(delta) < 3) return;
    const { source, side } = drag;
    const origin = side === 'right' ? clipEnd(map,source) : source.tick;
    const raw = origin + delta / drag.startScale;
    const tick = e.shiftKey ? raw : Math.round(raw / SECTION_SNAP) * SECTION_SNAP;
    drag = { ...drag, preview: editAudio(map,track,source,side,tick) };
  }
  function finish(e: PointerEvent) {
    if (drag?.pointer !== e.pointerId) return;
    move(e);
    const { preview, source } = drag;
    drag = null;
    if (disabled || !track.clips.includes(source)) return;
    if (!preview) { onSeek(at(e.clientX)); return; }
    if (Math.abs(preview.tick - source.tick) > 1e-6 || Math.abs(preview.length - source.length) > 1e-8) apply(preview);
  }
  function menuActions(point: TimelineContext, active: AudioClip) {
    return [
      { label:'Set indicator here', run:() => onSeek(point.tick) },
      { label:'Split here', disabled:!inside(active,point.tick), run:() => split(active,point.tick) },
      { label:'Trim start here', disabled:!inside(active,point.tick), run:() => apply(editAudio(map,track,active,'left',point.tick)) },
      { label:'Trim end here', disabled:!inside(active,point.tick), run:() => apply(editAudio(map,track,active,'right',point.tick)) },
      { label:'Delete clip', destructive:true, run:() => remove(active) }
    ];
  }
  function showMenu(e: MouseEvent, clip: AudioClip) {
    e.preventDefault();
    if (disabled || tool === 'pan') return;
    drag = null;
    onSelect(clip);
    context = { clientX:e.clientX, clientY:e.clientY, tick:at(e.clientX) };
  }
</script>

<svelte:window onkeydown={e => { if (e.key === 'Escape') drag = null; }} />
<div class="audio-row" data-audio-row={track.id}>
  <div class="strip" style:width={`${viewportWidth}px`}>
    <input class="name" aria-label="Audio track name" maxlength="200" value={track.name} {disabled}
      onchange={e => {
        const name = e.currentTarget.value.trim() || track.name;
        e.currentTarget.value = name;
        if (name !== track.name) change({name});
      }} />
    <button class="mini" aria-label={`Mute audio ${track.name}`} aria-pressed={track.muted} {disabled} onclick={() => change({ muted:!track.muted })}>M</button>
    <button class="mini" aria-label={`Solo audio ${track.name}`} aria-pressed={track.solo} {disabled} onclick={() => change({ solo:!track.solo })}>S</button>
    <label>Vol <input aria-label={`Volume for ${track.name}`} type="number" min="0" max="200" step="any"
      value={formatNumber(track.volume)} {disabled}
      onchange={e => {
        const volume = readPreciseNumber(e.currentTarget, track.volume);
        if (volume !== track.volume) change({ volume });
      }} />%</label>
    <button disabled={disabled || !active || !inside(active,position)} onclick={() => active && split(active,position)} title="Split selected clip at marker (C)">Split</button>
    <button disabled={disabled || !active} onclick={() => active && remove(active)} title="Remove selected clip">Delete clip</button>
    <button class="mini" aria-label={`Remove audio track ${track.name}`} title="Remove entire audio track" {disabled}
      onclick={() => onChange(track.id,null)}>×</button>
  </div>
  <div bind:this={lane} class={track.muted ? "section-lane audio-lane quiet" : "section-lane audio-lane"}>
    <button class="lane-background" aria-label={`Seek in ${track.name}`} disabled={seekDisabled || tool === 'pan'}
      onclick={e => onSeek(at(e.clientX))}></button>
    {#each track.clips as clip (clip.id)}
      <button class={`audio-clip${clip.id === selected ? ' chosen' : ''}`} aria-pressed={clip.id === selected}
        style:left={`${display(clip).tick * scale}px`} style:width={`${width(display(clip))}px`}
        aria-label={`${track.name} clip at ${formatDuration(map.secondsAt(clip.tick))}`}
        title={nativeTouch ? 'Tap to select and seek · Enable Drag to move or trim'
          : 'Drag to move · Pull either edge to trim · Shift for fine positioning · Right-click for actions'}
        onpointerdown={e => down(e,clip)} onpointermove={move} onpointerup={finish}
        onpointercancel={e => { touchTap = false; if (e.pointerId === drag?.pointer) drag = null; }}
        onlostpointercapture={e => { if (e.pointerId === drag?.pointer) drag = null; }}
        onclick={e => {
          if (!e.detail) onSelect(clip);
          else if (nativeTouch && touchTap) {
            onSelect(clip);
            if (tool === 'erase' && !disabled) remove(clip);
            else if (!seekDisabled) onSeek(at(e.clientX));
          }
        }}
        oncontextmenu={e => showMenu(e,clip)}>
        {#if media}
          <AudioWaveform buffer={media.buffer} clip={display(clip)} {map} pixels={width(display(clip))} />
        {/if}
        <span data-edge="left"></span><span data-edge="right"></span>
        {#if drag?.preview && drag.source.id === clip.id}
          <span class="time">{formatDuration(map.secondsAt(display(clip).tick))} · {formatDuration(display(clip).length)}</span>
        {/if}
      </button>
    {/each}
  </div>
</div>
{#if context && active}
  {#key context}
    <ContextMenu point={context} label="Audio clip" actions={menuActions(context, active)} onClose={() => context = null}/>
  {/key}
{/if}
<style>
  .strip { display:flex; gap:4px; align-items:center; min-height:34px; padding:5px 2px; position:sticky; left:0; z-index:3; background:var(--panel); max-width:100%; flex-wrap:wrap; }
  .strip label { display:flex; align-items:center; gap:3px; font-size:11px; }
  .strip button, .strip input { font-size:11px; padding:4px 6px; height:25px; }
  .name { width:clamp(95px,17vw,195px); min-width:0; }
  .strip input[type=number] { width:58px; }
  .audio-lane { height:64px; }
  .audio-clip { position:absolute; display:block; top:2px; height:58px; min-width:2px; background:#24665f;
    border:1px solid #62a99a; border-radius:4px; padding:0; overflow:hidden; touch-action:none; cursor:grab; user-select:none; }
  .audio-clip.chosen { background:#327d70; border-color:#c4f1d8; box-shadow:inset 0 0 0 1px #b1e6d3; z-index:1; }
  .audio-clip:active { cursor:grabbing; }
  .quiet .audio-clip { opacity:.45; }
  [data-edge] { position:absolute; top:0; bottom:0; width:min(24%,11px); cursor:ew-resize; background:#0b241e5c; }
  [data-edge]::after { content:''; position:absolute; top:33%; left:44%; width:2px; height:34%; background:#dbf5e7; border-radius:2px; }
  [data-edge=left] { left:0; }
  [data-edge=right] { right:0; }
  .time { position:absolute; top:4px; left:8px; padding:2px 6px; background:#0c1e1ccc; color:white; font-size:11px; pointer-events:none; }
</style>
