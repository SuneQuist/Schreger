<script lang="ts">
  import { ARTICULATIONS, type Articulation } from '../core/articulation';
  import { gestureTone, withGesture } from '../core/gesture-tone';
  import { isFretted } from '../core/families';
  import { familyOf } from '../core/modelling';
  import { gestureProfile, useGesture, toneProfile, playingProfile, useTone, usePlaying } from '../ui/track-profiles';
  import type { Track } from '../core/project';
  import type { AutoPerformance } from '../core/auto-performance';
  let { track, config, disabled, onUse }:{
    track:Track; config?:AutoPerformance; disabled:boolean; onUse:(next:Track)=>void;
  }=$props();
  const key=$derived(config?'schreger.bass-style.1':'schreger.tone-shaping.1.'+toneProfile(track).patch);
  const title=$derived(config?'bass style':'tone');
  let status=$state('');
  let kind=$state<Articulation>('pop');
  const current=$derived(gestureTone(track,kind));
  const gestureKey=$derived('schreger.gesture-tone.1.'+toneProfile(track).patch+'.'+kind);
  const gestures=ARTICULATIONS.filter(a=>a.id!=='normal');
  function copyGesture(save:boolean){
    if(disabled)return;
    try{
      if(save){
        const value=gestureProfile(track,kind);
        if(!value)return;
        localStorage.setItem(gestureKey,JSON.stringify(value));
        status='Saved this correction in this browser.';
      }else{
        const data=localStorage.getItem(gestureKey);
        if(!data){status='Save a correction for this gesture and preset first.';return;}
        onUse(useGesture(track,kind,data));
        status='Correction applied. Undo restores the previous settings.';
      }
    }catch{status='Could not access a valid saved correction.';}
  }
  function save(){
    try{
      localStorage.setItem(key,JSON.stringify(config?playingProfile(config):toneProfile(track)));
      status='Saved in this browser.';
    }catch{status='Storage is unavailable.';}
  }
  function apply(){
    if(disabled)return;
    try{
      const data=localStorage.getItem(key);
      if(!data){status=config?'Save a bass style first.':'Save a tone for this preset first.';return;}
      const next=config?{...track,autoPerformance:usePlaying(config,data)}:useTone(track,data);
      onUse(next);
      status='Applied. Undo restores the previous settings.';
    }catch{status='Could not read the saved settings.';}
  }
</script>

<details>
  <summary>Reuse {title}</summary>
  <small>{config?'Save the playing style, rhythm setting and variation. Auto bass stays on or off as set here.':'Save Tone and harmonic shaping for this SoundFont preset. Note edits stay in place.'} Saving replaces the previous copy in this browser.</small>
  <div>
    <button {disabled} onclick={save}>Save {title}</button>
    <button {disabled} onclick={apply}>Use saved {title}</button>
  </div>
  {#if !config && (isFretted(familyOf(track)) || track.gestureTones)}
    <small>Gesture corrections follow the shared tone and save separately for this preset. Deep can propose one for a selected gesture after a whole-instrument match.</small>
    <div>
      <label>Gesture
        <select bind:value={kind} onchange={()=>status=''} {disabled}>
          {#each gestures as g}
            <option value={g.id}>{g.label}{gestureTone(track,g.id)?' · adjusted':track.gestureTones?.[g.id]?' · other preset':''}</option>
          {/each}
        </select>
      </label>
      <button disabled={disabled||!current} onclick={()=>copyGesture(true)}>Save correction</button>
      <button {disabled} onclick={()=>copyGesture(false)}>Use saved correction</button>
      <button disabled={disabled||!track.gestureTones?.[kind]} onclick={()=>{
        onUse(withGesture(track,kind)); status='Cleared from this track. Saved copies stay available.';
      }}>Clear correction</button>
    </div>
    {#if current}
      <small>{Object.keys(current.contour??{}).length} Shaping offsets · Tone {current.tone&&current.tone>0?'+':''}{current.tone??0}</small>
    {/if}
  {/if}
  <small role="status">{status}</small>
</details>

<style>
  details{margin:.5rem 0;min-width:0}
  summary{cursor:pointer;font-size:.85rem}
  small{display:block;line-height:1.4;margin:.35rem 0}
  div{display:flex;flex-wrap:wrap;gap:.4rem}
</style>
