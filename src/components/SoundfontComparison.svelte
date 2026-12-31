<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { type Project, type Track } from '../core/project';
  import type { AudioEngine } from '../audio/engine';
  import { phrase, phraseLength } from '../audio/audition-phrase';
  import { startComparison, renderSoundFontPair, type Comparison } from '../audio/phrase-comparison';
  import { phraseWindows, slapSource } from '../audio/slap-audition';

  let { score,track,selection,engine,disabled,testing=$bindable(false) }:{
    score:Project;track:Track;selection:readonly string[];engine?:AudioEngine;disabled:boolean;testing:boolean;
  }=$props();
  import {playbackChoices,type PlaybackSound} from '../audio/soundfont-comparison';
  const channel={normal:0,tuned:1,bare:2};
  let sound=$state<PlaybackSound>('tuned'),repeat=$state(true),part=$state(0),phase=$state(0),message=$state('');
  const passage=$derived.by(()=>{
    if(!track.notes.some(n=>n.velocity))
      return {song:phrase(track,true),windows:[{seek:0,seconds:phraseLength}],name:'Five-note example'};
    const source={...score,tracks:score.tracks.map(t=>t.id===track.id?track:t)};
    const keys=selection.length?selection:track.notes.map(n=>n.id);
    return {song:slapSource(source,track.id),windows:phraseWindows(source,track.id,keys),
      name:selection.length?'Selection with context':'Source track'};
  });
  const excerpt=$derived(passage.windows[part]);
  let pending:AbortController|undefined;
  let playing:ReturnType<typeof startComparison>|undefined;
  let cache:{pair:Comparison;engine:AudioEngine;excerpt:typeof excerpt;source:Project;bankFiles:Blob[];digest:string}|undefined;

  export function stop(){
    pending?.abort();
    pending=undefined;
    playing?.close();
    playing=undefined;
    phase=0;
    testing=false;
  }
  $effect(()=>{
    void passage;void disabled;void engine;
    untrack(()=>{stop();part=0;message='';cache=undefined;});
  });
  onDestroy(stop);
  async function audition(){
    if(testing){stop();return;}
    const source=passage.song,active=engine,range=excerpt;
    if(!range||disabled||!active)return;
    const job=pending=new AbortController();
    try {
      testing=true;phase=1;message='';
      active.stopPreview();
      await active.voiceContext.resume();
      job.signal.throwIfAborted();
      const banks=active.profileBanks;
      if(cache?.engine!==active||cache.excerpt!==range||cache.source!==source||cache.digest!==active.generalDigest||
          banks.length!==cache.bankFiles.length||banks.some((b,i)=>b.data!==cache!.bankFiles[i])){
        cache=undefined;
        const pair=await renderSoundFontPair(source,active,range,job.signal,i=>phase=i,true);
        job.signal.throwIfAborted();
        if(source!==passage.song||active!==engine||disabled||range!==excerpt)return;
        cache={pair,engine:active,source,excerpt:range,bankFiles:banks.map(b=>b.data),digest:active.generalDigest};
      }
      const {pair}=cache;
      message=pair.identical?'These takes sound identical.':'Switch while playing to hear the difference.';
      phase=4;
      playing=startComparison(active.voiceContext,pair,channel[sound],()=>{testing=false;phase=0;playing=undefined;},
        repeat?{from:0,to:pair.takes[0].left.length}:undefined);
    }catch(error){
      if(!job.signal.aborted)message=error instanceof Error?error.message:'Could not prepare the comparison.';
    }finally{
      if(pending===job){pending=undefined;if(!playing){testing=false;phase=0;}}
    }
  }
</script>

<section class="listen" aria-label="Compare SoundFont">
  <div>
    <label>Listen to
      <select aria-label="Listen to" value={sound}
        onchange={e=>{sound=e.currentTarget.value as PlaybackSound;playing?.select(channel[sound]);}}>
        {#each playbackChoices as choice}
          <option value={choice.value} title={choice.detail}>{choice.label}</option>
        {/each}
      </select>
    </label>
    {#if passage.windows.length>1}
      <label>Excerpt
        <select aria-label="SoundFont excerpt" value={part} disabled={testing}
          onchange={e=>{part=Number(e.currentTarget.value);cache=undefined;message='';}}>
          {#each passage.windows as w,i}
            <option value={i}>{w.seek.toFixed(1)}–{(w.seek+w.seconds).toFixed(1)} s</option>
          {/each}
        </select>
      </label>
    {/if}
    <label><input type="checkbox" bind:checked={repeat} disabled={testing}/>Loop</label>
    <button disabled={!engine||disabled||!excerpt} onclick={audition}>
      {phase===4?'Stop comparison':phase?'Cancel comparison':'Compare sound'}
    </button>
  </div>
  <small role="status">{passage.name} · {#if !excerpt}Choose audible notes.
    {:else if !engine}Enable audio to compare.
    {:else if phase===1}Rendering the normal SoundFont…
    {:else if phase===2}Rendering the studio sound…
    {:else if phase===3}Rendering the written notes…
    {:else}{playbackChoices.find(c=>c.value===sound)?.detail} {message||'This excerpt uses matched levels.'}{/if}</small>
</section>
<style>
  .listen{padding:10px 12px;background:#222;border:1px solid #333;box-shadow:inset 0 1px 0 #ffffff06;min-width:0}
  .listen div,.listen label{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
  .listen div{gap:9px 16px}.listen label{font-size:13px;min-width:0}
  .listen button{margin-left:auto}.listen select,.listen button{min-height:34px;max-width:100%}
  .listen small{display:block;color:#ccc;margin-top:6px;line-height:1.35}
  @media(max-width:500px){.listen div{gap:8px}.listen button{flex:auto}}
</style>
