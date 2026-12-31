<script lang="ts">
  import {playbackChoices,type PlaybackSound} from '../audio/soundfont-comparison';
  let { sound, disabled, onChange, compact = false }:{
    sound:PlaybackSound; disabled:boolean; onChange:(value:PlaybackSound)=>void; compact?:boolean;
  }=$props();
  const descriptionId=$props.id();
  const hint = playbackChoices.map(c=>c.label+' · '+c.detail).join('\n')+
    '\nPlayback and grid previews only. Exports keep the studio sound.';
</script>

<label class={{compact}} title={hint}>
  <span>{compact?'Song':'Playback'}</span>
  <select aria-label={compact?'Song sound':'Playback sound'} aria-describedby={descriptionId} {disabled} value={sound}
    onchange={event=>onChange(event.currentTarget.value as PlaybackSound)}>
    {#each playbackChoices as choice}
      <option value={choice.value} title={choice.detail}>{choice.label}</option>
    {/each}
  </select>
  <span hidden id={descriptionId}>{hint}</span>
</label>
<style>
  label {display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:4px 6px;min-width:0;font-size:12px}
  select {min-width:0;max-width:100%;flex:1 1 124px;font-size:12px;min-height:30px}
  :global(.tracks) > label {flex:none;margin:0 0 8px}
  :global(.mobile-listening) label {align-items:stretch}
  :global(.mobile-listening) span {display:none}
  :global(.mobile-listening) select {width:100%;padding-left:5px;padding-right:18px}
  :global(.mobile-studio .tracks) select {min-height:40px}
  .compact {flex:0 1 auto}
  .compact select {flex:auto}
</style>
