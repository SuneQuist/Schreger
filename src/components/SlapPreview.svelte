<script lang="ts">
  import { tick, untrack, onDestroy } from 'svelte';
  import { noteName } from '../core/instruments';
  import type { Project, Track } from '../core/project';
  import { returnLoops, supportTurn, turnReference } from '../core/return-links';
  import type { LinkLength } from '../core/finish-links';
  import { finishDraft, createPhraseDraft, retainPhraseDraft, applyPhraseDraft,
    type PhraseMode, type PhraseDraft, type QuickTouch } from '../core/ring-preview';
  import type { AudioEngine } from '../audio/engine';
  import { phraseWindows, slapComparisons, changeWindows } from '../audio/slap-audition';
  import { reviewEndings, followingAttack, supportImproves } from '../audio/link-endings';
  import { startComparison } from '../audio/phrase-comparison';

  let { project, track, selection, engine, ready, disabled, initialize, onApprove, pending=$bindable(false) }:{
    project:Project; track:Track; selection:readonly string[]; engine?:AudioEngine;
    ready:boolean; disabled:boolean; initialize:()=>Promise<void>;
    onApprove:(before:Project,after:Project)=>boolean; pending?:boolean;
  }=$props();
  const modes=[
    {id:'follow',name:'Follow',hint:'Answer a pair of muted notes and a high pop with low thumb strokes. Stop at a break or after four beats.'},
    {id:'thumb',name:'Thumb',hint:'Favor thumb strokes on selected low notes. Use this only where you want slap.'},
    {id:'connect',name:'Connect',hint:'Try thumb strokes and short hammer-ons or pull-offs. Approving a link also extends the first note.'},
    {id:'open',name:'Open',hint:'Adjust note lengths while keeping the current technique. To use Connect first, keep those changes and reopen this selection.'}
  ] as const;
  const name=(kind:string)=>({hammer:'Hammer-on',pull:'Pull-off',slap:'Slap',pop:'Pop',finger:'Finger',dead:'Muted',normal:'Normal'}[kind]??kind);
  let dialog:HTMLDialogElement;
  let draft=$state.raw<PhraseDraft>();
  let snapshot:Project|undefined;
  let chosen=$state.raw(new Set<string>());
  let touches=$state.raw(new Map<string,QuickTouch>());
  let approvedTake=$state<0|1|2>(1);
  let reference=$state.raw<Project>();
  let support=$state.raw<ReturnType<typeof supportTurn>>();
  const original=$derived(reference??project);
  let page=$state(0);
  let status=$state(''),failure=$state(''),playing=$state(false);
  let controller:AbortController|undefined;
  let starting=false;
  let player:ReturnType<typeof startComparison>|undefined;
  const cache=slapComparisons();
  let activeDevice:AudioEngine|undefined;
  let focused=$state(false),identical=$state(false);
  let focusIndex=$state(0),focusCount=$state(0);
  let reviewId=$state<string>();
  let turnCue=$state<{id:string;db:number}>();
  const suggestions=$derived(draft?.suggestions??[]);
  const quick=$derived(draft?.mode==='open' && draft.quick);
  const finish=$derived(draft?.mode==='open'?draft.finish:undefined);
  const turns=$derived(draft?.mode==='return'?draft:undefined);
  const turnById=$derived(new Map(turns?.suggestions.map(x=>[x.id,x])));
  const hasTurns=$derived(!!turns||track.notes.some(n=>n.autoKept?.heldLink&&n.articulation==='hammer'));
  const automatic=$derived(suggestions.filter(s=>!('ambiguous' in s && s.ambiguous)));
  const notes=$derived.by(()=>new Map([...track.notes].sort((a,b)=>a.start-b.start||a.key-b.key)
    .map((n,i)=>[n.id,{...n,ordinal:i+1}])));
  const rows=$derived(suggestions.flatMap(s=>{
    const n=notes.get(s.id);
    return n?[{s,n,turn:turnById.get(s.id),launch:s.sourceId?notes.get(s.sourceId):undefined}]:[];
  }));
  const selectedIds=$derived(new Set(selection));
  const otherSelection=$derived(!!draft && selection.length>1 && (draft.selection.length!==selection.length||
    draft.selection.some(id=>!selectedIds.has(id))));
  const windows=$derived(draft?phraseWindows(project,track.id,draft.selection):[]);
  const links=$derived(suggestions.filter(s=>s.sourceId&&chosen.has(s.id)).length);
  const proposed=$derived(draft&&chosen.size ? applyPhraseDraft(original,draft,chosen,touches) : original);
  // A re-planned subset may lose an interacting edit. Show exactly what
  // would be withheld and never commit a different set behind the dialog.
  const withheld=$derived.by(()=>{
    if(!chosen.size)return [];
    const updated=proposed.tracks.find(t=>t.id===track.id);
    return track.notes.flatMap((n,i)=>chosen.has(n.id)&&n===updated?.notes[i]?[notes.get(n.id)?.ordinal]:[]);
  });

  function stop(){
    controller?.abort();
    controller=undefined;
    player?.close();
    player=undefined; playing=false; status='';
  }
  function invalidate(keepSource=false){
    stop();failure='';focused=false;identical=false;focusIndex=0;focusCount=0;reviewId=undefined;
    turnCue=undefined;support=undefined;
    if(approvedTake===2)approvedTake=0;
    if(keepSource)cache.dropPreview();
    else {cache.clear();activeDevice=undefined;}
  }
  function reset(){
    invalidate();snapshot=undefined;draft=undefined;pending=false;
    chosen=new Set();touches=new Map();page=0;approvedTake=1;reference=undefined;
  }
  onDestroy(reset);
  function stage(mode:PhraseMode, ids:readonly string[],runs=false,length?:LinkLength,retain=false){
    invalidate(true);
    const source=mode==='return'?turnReference(project,track.id,new Set(ids)):project;
    reference=source!==project?source:undefined;
    draft=length?finishDraft(project,track.id,new Set(ids),length)
      :createPhraseDraft(source,track.id,new Set(ids),mode,runs);
    touches=new Map();
    snapshot=project; page=0;
    chosen=new Set(automatic.filter(s=>!retain||chosen.has(s.id)).map(s=>s.id));
    if(mode==='return')chosen=new Set(draft.suggestions.slice(0,1).map(s=>s.id));
    approvedTake=mode==='return'?0:1;
  }
  export function open(){
    if(disabled)return;
    if(!draft)stage('follow',selection);
    if(!dialog.open)dialog.showModal();
  }
  // An edit can remove evidence. It must not silently add an approval.
  $effect(()=>{
    const next=project;
    const locked=disabled;
    const device=engine;
    untrack(()=>{
      if(locked && !starting || activeDevice && activeDevice!==device)invalidate();
      if(!draft || snapshot===next)return;
      invalidate();snapshot=next;reference=undefined;
      draft=retainPhraseDraft(draft,next);
      chosen=new Set(draft.suggestions.filter(s=>chosen.has(s.id)).map(s=>s.id));
      page=0;
    });
  });
  function toggle(ids: Set<string>){
    invalidate(true);chosen=ids;
  }
  function check(id:string,include:boolean){
    const checked=new Set(chosen);
    if(include)checked.add(id);else checked.delete(id);
    toggle(checked);
  }
  function changeTouch(id:string,touch:QuickTouch){
    const updated=new Map(touches);
    if(touch==='short')updated.delete(id);else updated.set(id,touch);
    touches=updated;
    check(id,touch!=='short');
  }
  function toggleAll(){
    // Bulk selection never opts into a change of technique.
    if(chosen.size){touches=new Map();toggle(new Set());}
    else toggle(new Set(automatic.map(s=>s.id)));
  }
  function switchTake(b:0|1|2){approvedTake=b;player?.select(b);}
  async function hear(changes=false,index=0){
    if(controller)return;
    if(playing)stop();
    focused=changes;
    const before=original,after=proposed,part=windows[page];
    if(!draft || before===after || disabled || !part)return;
    const job=controller=new AbortController();
    try{
      status='Starting audio…';failure='';
      if(!ready){
        starting=true;
        try{await initialize();await tick();}finally{starting=false;}
      }
      job.signal.throwIfAborted();
      const active=engine;
      if(!active||!ready)throw Error('Enable audio and load this SoundFont first.');
      activeDevice=active;
      active.stopPreview();
      await active.voiceContext.resume();
      job.signal.throwIfAborted();
      let pair=await cache.compare(active,before,after,track.id,part,job.signal,
        i=>status=i===1?'Rendering original…':'Rendering preview…');
      job.signal.throwIfAborted();
      if(before!==original||after!==proposed||active!==engine||disabled||!dialog.open)return;
      identical=pair.identical;
      let loops=changes?changeWindows(pair):[];
      reviewId=undefined;turnCue=undefined;
      if(turns&&!pair.identical){
        const regions=returnLoops(turns,chosen,part.seek,pair.takes[0].rate,pair.takes[0].left.length);
        const area=regions[index]??regions[0];
        if(area){
          const db=followingAttack(pair.takes,pair.gains,area.at,area.until);
          if(db!==undefined)turnCue={id:area.following,db};
          const trial=db!==undefined&&db<=-3&&supportTurn(before,turns,chosen,-db,active.generalDigest);
          if(trial){
            status='Checking the following hammer…';
            const set=await cache.trial(active,before,track.id,part,pair,trial.score,job.signal);
            job.signal.throwIfAborted();
            if(before!==original||after!==proposed||active!==engine||disabled||!dialog.open)return;
            if(set&&supportImproves(set.takes,set.gains,area.at,trial.next-part.seek,trial.db)){
              support=trial;pair=set;
            }
          }
        }
        if(changes){
          loops=regions;
          if(!loops.length)failure='This excerpt does not contain a complete checked turn. Try another excerpt.';
        }
      }
      if(pair.takes.length<3){support=undefined;if(approvedTake===2)approvedTake=0;}
      if(finish&&loops.length) {
        const review=reviewEndings(pair.takes[0],part.seek,finish.choices,chosen,loops);
        reviewId=review.id;
        loops=review.windows;
      }
      focusCount=loops.length;
      focusIndex=index<loops.length?index:0;
      const focus=loops[focusIndex];
      if(changes&&!focus){focused=false;return;}
      player=startComparison(active.voiceContext,pair,approvedTake,()=>{playing=false;player=undefined;},focus);
      playing=true;
    }catch(error){
      if(!job.signal.aborted)failure=error instanceof Error?error.message:'Cannot play this selection.';
    }finally{
      if(controller===job){controller=undefined;status='';}
    }
  }
  function keep(){
    if(disabled||!draft||snapshot!==project||!chosen.size||withheld.length||proposed===original||status||
        (turns&&approvedTake===0))return;
    const target=approvedTake===2?support?.score:proposed;
    if(!target||turns&&turns.context!==JSON.stringify(original))return;
    if(approvedTake===2&&(!engine||!windows[page]||!cache.currentTrial(engine,original,track.id,windows[page],target))){
      invalidate();failure='The comparison changed. Listen to the turn again.';return;
    }
    invalidate();
    if(onApprove(project,target)){reset();dialog.close();}
    else failure='The part changed. Review your selection again.';
  }
  function park(){
    invalidate();pending=true;dialog.close();
  }
  export function clear(){discard();}
  function discard(){reset();dialog.close();}
</script>

<dialog bind:this={dialog} aria-labelledby="slap-title" class="slap-preview"
  oncancel={e=>{e.preventDefault();discard();}} onkeydowncapture={e=>{if(e.key==='Escape')e.stopPropagation();}}>
  {#if draft}
    <header>
      <div><small>{track.instrument.name} · {draft.selection.length} selected</small><h2 id="slap-title">Play as slap</h2></div>
      <button aria-label="Discard preview" onclick={discard}>×</button>
    </header>
    <div class="content">
      <div class="modes" role="group" aria-label="Slap phrasing">
        {#each modes as mode}
          <button aria-pressed={draft.mode===mode.id||(mode.id==='open'&&!!turns)} onclick={()=>stage(mode.id,draft!.selection)}>{mode.name}</button>
        {/each}
      </div>
      <p>{turns?'Try moving the fresh attack from the low return to the high note. The note lengths stay the same.':modes.find(m=>m.id===draft?.mode)?.hint}</p>
      {#if draft.mode==='open'||turns}
        <div class="modes" role="group" aria-label="Note spacing">
          <button aria-pressed={!quick&&!finish&&!turns} onclick={()=>stage('open',draft!.selection)}>Long gaps</button>
          <button aria-pressed={quick} onclick={()=>stage('open',draft!.selection,true)}>Quick runs</button>
          <button aria-pressed={!!finish} onclick={()=>stage('open',draft!.selection,false,'full')}>Finish links</button>
          {#if hasTurns}
            <button aria-pressed={!!turns} onclick={()=>stage('return',draft!.selection)}>Linked turns</button>
          {/if}
        </div>
        {#if turns}
          {#if turns.suggestions.length}
            <small>{reference?'Recheck the saved turn at the current tempo. Finish reconstructs its earlier phrasing. Preview removes the support.':'Hear changes loops the rise, return and next link. Choose Preview to keep the new turn.'} If one checked turn leaves a weak hammer, try Supported. Discard keeps your score.</small>
          {/if}
          {#each turns.blocked as group}
            <small class="blocked-turn">Skipped #{notes.get(group.first)?.ordinal}–#{notes.get(group.following)?.ordinal}. Moving the attack to #{notes.get(group.upper)?.ordinal} would change the string for #{notes.get(group.lower)?.ordinal} and risk its link to #{notes.get(group.following)?.ordinal}.</small>
          {/each}
        {:else if finish}
          <label class="length">Linked note ending
            <select value={finish.length} onchange={e=>stage('open',draft!.selection,false,e.currentTarget.value as LinkLength,true)}>
              <option value="full">Ring to next attack</option>
              <option value="breath">Leave about 10 ms</option>
              <option value="threeQuarters">Ring for 75% of gap</option>
            </select>
          </label>
          <small>Hold the second pitch of a kept hammer-on or pull-off. Uncheck any you want to keep short. Check the technique first. Hear changes starts with the strongest original ending it can measure.</small>
        {:else if quick}
          <small>Carry short slaps and pops through sixteenth-note runs. Low strokes beside an octave leap stay short unless you choose a different touch.</small>
        {:else}
          <small>Keep long gaps first. Reopen this selection and choose Quick runs for the faster notes.</small>
        {/if}
      {/if}
      {#if otherSelection}
        <button onclick={()=>stage(draft!.mode,selection,quick,finish?.length)}>Use current selection ({selection.length})</button>
      {/if}
      {#if suggestions.length}
        <div class="audition">
          <div class="row">
            <div class="modes" role="group" aria-label="Level-matched comparison">
              <button aria-pressed={approvedTake===0} onclick={()=>switchTake(0)}>{reference?'Finish':'Original'}</button>
              <button aria-pressed={approvedTake===1} onclick={()=>switchTake(1)}>Preview</button>
              {#if support}
                <button aria-pressed={approvedTake===2} onclick={()=>switchTake(2)}>Supported</button>
              {/if}
            </div>
            <button class="play" disabled={disabled||proposed===original||!windows[page]} onclick={()=>playing||status?stop():hear()}>
              {status?'Cancel audio':playing?'Stop':'Play comparison'}
            </button>
          </div>
          {#if windows.length>1}
            <div class="row">
              <button disabled={page===0} onclick={()=>{invalidate();page--;}}>Previous</button>
              <span>Excerpt {page+1} of {windows.length}</span>
              <button disabled={page>=windows.length-1} onclick={()=>{invalidate();page++;}}>Next</button>
            </div>
          {/if}
          <div class="row">
            <button disabled={disabled||!!status||identical||proposed===original||!windows[page]}
              onclick={()=>hear(!(focused&&playing))}>{focused&&playing?'Whole phrase':'Hear changes'}</button>
            {#if focused&&playing&&focusCount>1}
              <button onclick={()=>hear(true,(focusIndex+1)%focusCount)}>Next change</button>
            {/if}
            <small role="status">{status||(identical?'These takes sound identical in this excerpt.':
              focused&&playing?`Looping change area ${focusIndex+1} of ${focusCount} · Matched levels`:'Matched levels · Switch during playback')}</small>
          </div>
          {#if focused&&playing&&turns&&turnCue}
            <small class="turn-cue">Listen to <b>#{notes.get(turnCue.id)?.ordinal}</b> too. Its link stays the same, but the first 40 ms sound {Math.abs(turnCue.db).toFixed(1)} dB {turnCue.db<0?'quieter':'louder'} in Preview, including any ringing from the turn.</small>
          {/if}
          {#if support}
            <small class="support-cue">Supported lifts the hammer on <b>#{notes.get(support.id)?.ordinal}</b> by {support.db.toFixed(1)} dB for 40 ms and fades back by 80 ms. Tempo or phrase edits switch it off. Reopen Linked turns to recheck.</small>
          {/if}
          {#if focused&&playing&&reviewId&&focusIndex===0}
            <small class="ending-cue">Listen to <b>#{notes.get(reviewId)?.ordinal}</b> and the next attack.
              This ending already rings most strongly relative to its attack among the checked links measured here.
              Switch to Original to compare. Uncheck it to keep it short.</small>
          {/if}
        </div>
        {#if failure}<p role="alert">{failure}</p>{/if}
        <div class="row">
          <strong>{chosen.size} of {suggestions.length} changes{links?' · '+links+(links===1?' link':' links'):''}</strong>
          {#if !turns&&(automatic.length||chosen.size)}
            <button onclick={toggleAll}>
              {chosen.size?'Clear all':quick?'Select suggested':'Select all'}
            </button>
          {/if}
        </div>
        {#if withheld.length}
          <small role="alert">Cannot keep {withheld.map(i=>'#'+i).join(', ')} in this combination without changing another attack. Check the linked choices together or clear them.</small>
        {/if}
        <div class="changes"  role="group" aria-label="Changes to keep">
          {#each rows as {s,n,launch,turn} (s.id)}
            {#if 'ambiguous' in s && s.ambiguous}
              <label class="touch" title={s.reason}>
                <span><b>#{n.ordinal} · {noteName(n.key)}</b><small>{name(s.from)} · Octave leap</small></span>
                <select aria-label={'Touch for note '+n.ordinal} value={touches.get(n.id)??'short'}
                  onchange={e=>changeTouch(n.id,e.currentTarget.value as QuickTouch)}>
                  <option value="short">Short · original</option>
                  <option value="ring">Ring to next</option>
                  <option value="muted">Muted · short</option>
                  <option value="ghost">Muted · to next</option>
                </select>
              </label>
            {:else}
              <label title={s.reason}>
                <input type="checkbox" checked={chosen.has(s.id)} onchange={e=>check(s.id,e.currentTarget.checked)}/>
                <span><b>#{n.ordinal} · {noteName(n.key)}</b><small>Tick {n.start} · velocity {n.velocity}</small></span>
                <span>
                  {#if turn}
                    <b>#{launch?.ordinal} Slap → #{n.ordinal} Pull-off</b>
                    <small>Keep #{notes.get(turn.firstId)?.ordinal} and the link to #{notes.get(turn.followingId)?.ordinal}</small>
                  {:else if draft.mode==='open'}
                    <b>{name(s.from)}</b> · {finish?'Extend ending':'Let ring'}
                    <small class="gate">{s.oldDuration} → {s.newDuration} ticks</small>
                  {:else}
                    {name(s.from)} → <b>{name(s.to)}</b>
                  {/if}
                  {#if s.requires?.length}
                    <small class="gate">Keep with {s.requires.map(id=>'#'+notes.get(id)?.ordinal).join(', ')}</small>
                  {/if}
                  {#if launch&&!turns}
                    <small class="gate">#{launch.ordinal} {noteName(launch.key)} · {name(s.sourceFrom??'')} → {name(s.sourceTo??'')} · {s.oldDuration} → {s.newDuration} ticks</small>
                  {/if}
                </span>
              </label>
            {/if}
          {/each}
        </div>
        <small>{quick?'Only checked lengths and explicit touch choices will be written.':'Only checked changes will be written.'} Undo restores the whole edit.</small>
      {:else}
        <p class="empty" role="status">{draft.reason||'No changes fit this selection.'}</p>
      {/if}
    </div>
    <footer>
      <button onclick={discard}>Discard</button>
      <button onclick={park}>Back to editor</button>
      <button class="play" disabled={disabled||!!status||!chosen.size||!!withheld.length||proposed===original||!!turns&&approvedTake===0} onclick={keep}>{approvedTake===2?'Keep supported':'Keep checked'}</button>
    </footer>
  {/if}
</dialog>

<style>
  .slap-preview {width:min(545px,95vw); max-width:none; max-height:92dvh; padding:0; border:1px solid var(--control-line);
    color:var(--text); background:var(--panel); border-radius:12px; box-shadow:0 12px 64px #0007;}
  .slap-preview[open]{display:flex;flex-direction:column;}
  dialog::backdrop{background:#0009}
  header,footer,.row{display:flex;align-items:center;gap:8px;justify-content:space-between;flex-wrap:wrap}
  header,footer{padding:14px 18px;flex:none}
  header{border-bottom:1px solid var(--line);flex-wrap:nowrap}
  header div{min-width:0;overflow-wrap:anywhere}
  header button{font-size:20px;line-height:1}
  h2{margin:4px 0 0;font-size:21px}
  .content{display:grid;grid-template-columns:minmax(0,1fr);gap:10px;padding:16px 18px;overflow:auto;min-height:0}
  .modes{display:flex;gap:4px;flex:1}
  .modes button{min-width:0;flex:1}
  .modes[aria-label="Level-matched comparison"]:has(> :nth-child(3)){flex-basis:100%;flex-wrap:wrap}
  .modes[aria-label="Level-matched comparison"] button{min-width:max-content}
  .modes[aria-label="Note spacing"] button{white-space:normal}
  .slap-preview button{min-height:var(--button-height);padding:var(--button-padding);border-radius:6px}
  button[aria-pressed=true]{border-color:var(--accent);box-shadow:inset 0 0 0 1px var(--accent);background:var(--active-bg)}
  p,small{margin:0;color:var(--muted);line-height:1.45}small{display:block;font-size:12px}
  .empty,.audition{background:var(--background);padding:12px;border-radius:8px}
  .audition{display:grid;gap:9px}
  .changes{max-height:min(34dvh,310px);overflow:auto;border:1px solid var(--line);border-radius:8px}
  label{display:grid;grid-template-columns:18px minmax(100px,.85fr) minmax(110px,1.15fr);align-items:center;gap:8px;padding:9px;cursor:pointer}
  label+label{border-top:1px solid var(--line)}label:hover{background:var(--hover)}label input{margin:0;accent-color:var(--accent)}
  label.touch{grid-template-columns: minmax(0,1fr) minmax(112px,1.1fr);background:var(--background)}
  label.length{display:flex;flex-wrap:wrap;justify-content:space-between;padding:0}
  label.length select{max-width:100%;height:34px}
  label.touch select{min-width:0;width:100%;height:34px;font-size:13px}
  .play{color:white;background:var(--primary)}.play:hover:not(:disabled){background:var(--primary-hover)}
  .gate,[role=alert]{color:var(--marker)}footer{border-top:1px solid var(--line)}footer .play{margin-left:auto}
  @media(max-width:440px){
    .modes[aria-label="Note spacing"]:has(> :nth-child(4)){display:grid;grid-template-columns:1fr 1fr}
  }
  @media(max-width:380px){.modes[aria-label="Slap phrasing"]{display:grid;grid-template-columns:1fr 1fr}}
  @media(max-width:440px){header,footer,.content{padding:10px}.slap-preview button{padding:4px 7px}.audition .row>.play{width:100%}footer{gap:4px}label{gap:5px;padding:7px}.modes{flex-basis:100%}}
</style>
