<script lang="ts">
  import type { Track } from '../core/project';
  import { directKit } from '../core/space';

  let { track, roomEnabled, disabled, onDrumRoom }: {
    track: Track;
    roomEnabled: boolean;
    disabled: boolean;
    onDrumRoom: (id:string, inRoom:boolean) => void;
  } = $props();
</script>

<label>
  Drum mic
  <select value={directKit(track) ? 'direct' : 'room'} {disabled}
    onchange={e=>onDrumRoom(track.id, e.currentTarget.value==='room')}>
    <option value="direct">Direct</option>
    <option value="room">Room</option>
  </select>
  <small>
    {#if directKit(track)}
      The kit bypasses stage distance and direction. Use Pan to place it in the mix.
    {:else if roomEnabled}
      The kit follows its position and microphones in Recording Space.
    {:else}
      Enable Recording Space to hear the kit’s stage position.
    {/if}
  </small>
</label>

<style>
  label { display:grid; gap:5px; font-size:13px; color:#eee; min-width:0; }
  select { min-width:0; width:100%; min-height:32px; font-size:13px; }
  small { font-size:12px; color:#c7c7c7; line-height:1.45; }
</style>
