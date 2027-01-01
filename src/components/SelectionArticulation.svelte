<script lang="ts">
  import { ARTICULATIONS, quickActions, actionLabel, type NoteActions } from '../core/articulation';
  import { beginStrings, familyOf, modelTuning } from '../core/modelling';
  import { attacks, type Expression } from '../core/expression';
  import { isSustained } from '../core/sustained';
  import { activeImpact, isStruck } from '../core/modelling';
  import { isFretted } from '../core/families';
  import { noteName } from '../core/instruments';
  import type { Track, Note } from '../core/project';
  import { formatNumber, readPreciseNumber } from '../ui/numbers';

  import { inspectPerformance,reviewChoice,editGestures,editedGesture,gestureVoice,type NoteReview,type ReviewChoice } from '../ui/note-review';
  import { automaticVoice } from '../core/intelligence';

  let { track, selection, disabled, onNoteProperties, noteReview }: {
    noteReview: NoteReview;
    track: Track;
    selection: readonly string[];
    disabled: boolean;
    onNoteProperties: (changes: Note[]) => void;
  } = $props();

  let notes = $derived.by(() => {
    if (!selection.length) return [];
    const ids = new Set(selection);
    return track.notes.filter(note => ids.has(note.id));
  });
  let automatic=$derived(!!track.autoPerformance?.enabled && familyOf(track)==='bass');
  function setting(n:Note){
    return n.articulation ?? (automatic && !n.autoHold && !n.protected ? 'auto' : 'normal');
  }
  let first = $derived(notes.length ? setting(notes[0]) : 'normal');
  let technique = $derived(notes.some(note=>note.actions)
    ? notes.every(n => JSON.stringify(n.actions) === JSON.stringify(notes[0].actions)) ? 'custom' : ''
    : notes.every(note => setting(note) === first) ? first : '');
  let single = $derived(notes.length === 1 ? notes[0] : undefined);
  let strings = $derived.by(() => {
    const note = single;
    if (!note) return [];
    return modelTuning(beginStrings(track)).map((open, string) => ({
      open, string, fret: note.key - open
    })).filter(item => item.fret >= 0 && item.fret <= 24);
  });

  function assign(value: string, selected=notes) {
    const id = ARTICULATIONS.find(item => item.id === value)?.id;
    const follow=automatic && value==='auto';
    if ((!id && !follow) || disabled) return;
    const edited = selected.filter(note => !note.protected && (note.actions || setting(note)!==value))
      .map(note => {
        const next={ ...note };
        if (follow && next.autoKept && !next.autoKept.pinned) delete next.fingering;
        delete next.autoKept;
        delete next.autoHold;
        delete next.actions;
        delete next.inferredAction;
        delete next.articulation;
        if(id && id!=='normal') next.articulation=id;
        else if(id==='normal' && track.autoPerformance) next.autoHold=true;
        return next;
      });
    if (edited.length) onNoteProperties(edited);
  }

  let dialog = $state<HTMLDialogElement>();
  let draft = $state<NoteActions>(quickActions());
  let family=$derived(familyOf(track));
  let stringsOnly=$derived(isFretted(family));
  let sustained=$derived(isSustained(family));
  let profile=$derived(isStruck(family)?activeImpact(track):isSustained(family)?track.modelling?.sustained?.[family]:track.articulation);
  let e=$state<Expression>({});
  let blocked=$derived(draft.mute==='dead' && !e.delay);
  let connected=$derived(!!e.legato || ['slide','hammer','pull'].includes(draft.transition));
  let pitch=$derived(draft.transition==='bend'||draft.transition==='slide');
  let movement=$derived(!!(e.vibrato||e.tremolo||e.growl||e.harmonic));
  let expanded=$state(false);
  let editing = $state<{ label: string; original: number }>();
  let visible=$state(false), focus=$state(''), batch=$state(false), useModel=$state(false);
  let swell=$state<number>();
  let initial=$state(''), hearing=$state(false), fault=$state('');
  const ordered=$derived(visible?[...notes].sort((a,b)=>a.start-b.start||a.key-b.key):[]);
  const at=$derived(Math.max(0,ordered.findIndex(n=>n.id===focus)));
  const current=$derived(ordered[at]);
  const inspect=$derived(visible?inspectPerformance(noteReview,track):undefined);
  const info=$derived(current&&inspect?.(current));
  const targets=$derived(batch?ordered.filter(n=>!n.protected):current&&!current.protected?[current]:[]);
  const dirty=$derived(visible&&initial!==JSON.stringify([result(),useModel,swell]));
  const invalid=$derived(blocked && !!(movement || draft.transition!=='normal'||e.legato));
  const canRestore=$derived(!!(current?.rebuilt||info?.approved||info?.decision||
    track.intelligence?.decisions?.some(d=>d.id===current?.id)));
  const showSwell=$derived(sustained&&family!=='synth');
  function load(id:string) {
    focus=id;
    const note=info?.played;
    if(!note)return;
    const previous=note.actions;
    const compatible=stringsOnly ? !previous?.expression?.family : previous?.expression?.family===family;
    draft=compatible && previous ? {...previous} : quickActions(stringsOnly?note.articulation:undefined);
    e=compatible && previous?.expression ? {...previous.expression} : stringsOnly?{}:{family,attack:attacks[family]?.[0]};
    // Existing manual gestures retain their routing. A suggestion never
    // switches on a new model unless the player explicitly requests one.
    useModel=!!(profile||stringsOnly&&(note.articulation||note.actions))&&!note.inferredAction;
    swell=showSwell?note.swell??0:undefined;
    expanded=false;
    batch=false;
    fault='';
    initial=JSON.stringify([result(),useModel,swell]);
  }
  function combine() {
    if(!notes.length || disabled) return;
    visible=true;
    load(ordered[0].id);
    dialog?.showModal();
  }
  function closeReview(){
    visible=false;
    noteReview.stop();
  }
  function cancel() {
    closeReview();
    dialog?.close();
  }
  function choose(choice:ReviewChoice){
    if(!current||!info||disabled||dirty)return;
    if(noteReview.change(reviewChoice(noteReview,track,current,info,choice)))cancel();
  }
  async function hear(){
    if(!info||!current||invalid||hearing||!dialog?.querySelector('form')?.reportValidity())return;
    hearing=true;
    fault='';
    const note=dirty?editedGesture(current,info,result(),useModel,swell):info.played;
    const voice=automaticVoice(gestureVoice(track,useModel),noteReview.digest,noteReview.rate);
    try {await noteReview.hear(voice,note);}
    catch {fault='Unable to play this note. Check your audio settings.';}
    finally {hearing=false;if(!visible)noteReview.stop();}
  }
  function dialogKey(event: KeyboardEvent) {
    if (event.key !== 'Escape' || event.isComposing) return;
    // Keep this dismissal inside Adjust note, including when nested in mobile settings.
    event.preventDefault();
    event.stopPropagation();
    cancel();
  }
  function result(): NoteActions {
    const x={...e};
    if(draft.mute==='none') {
      delete x.delay; delete x.pressure; delete x.fade; delete x.fingerMute;
    }
    if(!movement && !pitch) {delete x.onset; delete x.span;}
    if(!x.vibrato && !x.tremolo) delete x.rate;
    if(!x.fade && !pitch && !movement) delete x.curve;
    if(blocked && x.release==='ring') delete x.release;
    if(x.release!=='gradual') delete x.releaseMs;
    for(const k of Object.keys(x) as (keyof Expression)[]) {
      if(x[k]===undefined || x[k]===false || x[k]==='natural' || x[k]===0 && k!=='pressure') delete x[k];
    }
    const a:NoteActions={strike:draft.strike,mute:draft.mute,transition:draft.transition,bend:draft.bend};
    return Object.keys(x).length?{...a,expression:x}:a;
  }
  function apply() {
    if(!targets.length||!inspect||disabled||invalid||current?.protected)return;
    if(!dirty&&!batch&&info){
      if(info.source==='Suggested')choose('keep');
      else cancel();
      return;
    }
    if(noteReview.change(editGestures(noteReview,track,targets,inspect,result(),useModel,swell)))cancel();
  }
  function damping(value:string) {
    e.fingerMute=value==='finger';
    draft.mute=e.fingerMute?'heavy':value as NoteActions['mute'];
    if(draft.mute==='dead' && !e.delay){
      draft.transition='normal';
      e.legato=false;
      e.vibrato=e.tremolo=e.harmonic=0;
      e.release='natural';
    }
  }

  function assignString(value: string) {
    if (!single || single.protected || disabled) return;
    const string = value === '' ? undefined : Number(value);
    if (string === single.fingering?.string) return;
    onNoteProperties([{ ...single, fingering: string === undefined ? undefined : { string } }]);
  }
</script>

{#if stringsOnly}
  <label class="note-technique">
    Articulation
    <select aria-label="Selected notes articulation" value={technique} disabled={disabled || !notes.some(n=>!n.protected)}
      title={!notes.length ? 'Select notes to assign a playing technique' : track.articulation?.enabled === false
        ? 'Simulation is off. Enable it in Soundboard → Articulation.' : 'Apply a playing technique to the selected notes'}
      onchange={event => assign(event.currentTarget.value)}>
      {#if technique === ''}<option value="" disabled>Mixed</option>{/if}
      {#if technique === 'custom'}<option value="custom" disabled>Custom</option>{/if}
      {#if automatic}<option value="auto" disabled={notes.some(n=>n.protected)}>Automatic</option>{/if}
      {#each ARTICULATIONS as item}
        <option value={item.id}>{item.label}</option>
      {/each}
    </select>
  </label>

{/if}

{#snippet numberField(label: string, value: number, update: (next: number) => void, min: number, max: number, step: number)}
  <!-- Update the preview as the user types, but only format the field on blur.
       An off-step value from a project must still be valid on Apply. -->
  <input aria-label={label} type="number" {min} {max} required
    step={Number.isInteger(value * (1 / step)) ? step : 'any'}
    value={formatNumber(editing?.label === label ? editing.original : value)}
    onfocus={() => editing = { label, original: value }}
    oninput={event => {
      const original = editing?.original ?? value;
      const n = event.currentTarget.valueAsNumber;
      if (Number.isFinite(n)) update(n === Number(formatNumber(original)) ? original : n);
    }}
    onblur={event => {
      const next = readPreciseNumber(event.currentTarget, editing?.original ?? value);
      if (next !== value) update(next);
      editing = undefined;
    }} />
{/snippet}

{#snippet amount(key:'pressure'|'delay'|'fade'|'releaseMs'|'onset'|'span'|'vibrato'|'tremolo'|'harmonic'|'growl'|'rate',
    label:string, hint:string, initial=0, max=100, min=0, step=1)}
  <div class="field">
    <label>{label}
      {@render numberField(label, e[key] ?? initial, n => {
        e[key]=n;
        if(key==='delay' && n===0 && draft.mute==='dead') damping('dead');
      }, min, max, step)}
    </label>
    <small>{hint}</small>
  </div>
{/snippet}
{#if stringsOnly || (notes.length && attacks[family])}
  <button class="combine-actions" title="Adjust technique, damping and expression on the selection" disabled={disabled || !notes.length} onclick={combine}>Adjust note</button>
  <dialog class="combine-dialog" bind:this={dialog} aria-label="Adjust note" onkeydowncapture={dialogKey} onclose={()=>{if(!dialog?.open&&visible)closeReview()}}>
    <form onsubmit={event=>{event.preventDefault();apply()}}>
      <header>
        <h3>Adjust note{current?' · '+noteName(current.key):''}</h3>
        {#if ordered.length>1}
          <button type="button" aria-label="Previous note" disabled={!at||dirty} onclick={()=>load(ordered[at-1].id)}>‹</button>
          <small>{at+1} / {ordered.length}</small>
          <button type="button" aria-label="Next note" disabled={at===ordered.length-1||dirty} onclick={()=>load(ordered[at+1].id)}>›</button>
        {/if}
      </header>
      <div class="body">
      {#if current&&info}
        <div class="suggestion">
          <div aria-live="polite">
            <b>{dirty?'Draft':info.source}</b> · Velocity {info.played.velocity}
            {#if dirty||info.played.actions||info.played.articulation}
              <strong>{actionLabel(result())}</strong>
            {/if}
          </div>
          {#if info.reason}<small>{info.reason}</small>{/if}
          {#if current.protected}
            <small>Unprotect this note before editing it.</small>
          {:else if dirty}
            <small>Apply to save your edit.</small>
          {:else if current.rebuilt}
            <small>Restore original brings back the written note, including velocity {current.rebuilt.velocity}. Follow phrase lets it adapt again.</small>
          {:else if info.source==='Suggested'}
            <small>Keep saves this suggestion as the phrase changes.</small>
          {/if}
          <div class="choices">
            {#if current.protected}
              <button type="button" {disabled} onclick={()=>choose('unprotect')}>Unprotect</button>
            {:else}
              {#if info.source==='Suggested'}<button type="button" disabled={disabled||dirty} onclick={()=>choose('keep')}>Keep</button>{/if}
              <button type="button" disabled={disabled||dirty} onclick={()=>choose('protect')}>Protect</button>
              {#if canRestore}
                {#if track.intelligence&&info.source!=='Suggested'}<button type="button" disabled={disabled||dirty} onclick={()=>choose('auto')}>Follow phrase</button>{/if}
                <button type="button" disabled={disabled||dirty||info.source==='As written'&&!current.rebuilt} onclick={()=>choose('written')}>Restore original</button>
              {/if}
            {/if}
          </div>
        </div>
      {/if}
      <fieldset disabled={disabled||!!current?.protected}>
      <div class="fields">
        {#if stringsOnly}
          <div class="field">
            <label>Strike
              <select bind:value={draft.strike}>
                <option value="finger">Finger</option><option value="pick">Pick</option><option value="slap">Slap</option>
                <option value="pop">Pop</option><option value="tap">Tap</option>
              </select>
            </label>
            <small>Use one strike per note. For a slap and pop, place two notes.</small>
          </div>
          <div class="field">
            <label>Damping
              <select value={e.fingerMute?'finger':draft.mute} onchange={event=>damping(event.currentTarget.value)}>
                <option value="none">None</option><option value="light">Partial mute</option><option value="palm">Palm mute</option>
                <option value="finger">Finger mute</option><option value="heavy">Heavy mute</option><option value="dead">Dead note (X)</option>
              </select>
            </label>
            <small>Hold the string down at the strike, or delay contact below.</small>
          </div>
        {:else}
          <div class="field">
            <label>Attack
              <select bind:value={e.attack}>{#each attacks[family]??[] as mode}<option>{mode}</option>{/each}</select>
            </label>
            <small>Changes how the note starts vibrating.</small>
          </div>
        {/if}
        {#if stringsOnly || sustained}
          <div class="field">
            <label>Transition
              <select aria-label="Transition" value={e.legato?'legato':draft.transition} disabled={blocked}
                onchange={event=>{
                  const v=event.currentTarget.value;
                  e.legato=v==='legato';
                  draft.transition=e.legato?'normal':v as NoteActions['transition'];
                }}>
                <option value="normal">Normal</option>
                {#if stringsOnly}<option value="hammer">Hammer-on</option><option value="pull">Pull-off</option>{/if}
                <option value="legato">Legato</option><option value="slide">Slide</option><option value="bend">Bend</option>
              </select>
            </label>
            <small>{connected?'Connect to a previous note'+(stringsOnly?' on this string.':'.'):
              pitch?'Bend moves pitch within this note.':'Start a separate note.'}</small>
          </div>
          {#if draft.transition==='bend'}
            <div class="field">
              <label>Bend in semitones
                {@render numberField('Bend in semitones', draft.bend, n => draft.bend = n, -12, 12, .1)}
              </label>
              <small>Use a negative value to bend down.</small>
            </div>
          {/if}
        {/if}
        <div class="field">
          <label>Release
            <select value={e.release??'natural'} onchange={event=>e.release=event.currentTarget.value as Expression['release']}>
              <option value="natural">Natural</option>
              {#if !blocked}<option value="ring">Let ring</option>{/if}
              <option value="gradual">Gradual mute</option><option value="choke">Choke</option>
              {#if stringsOnly}<option value="finger">Finger release</option>{/if}
            </select>
          </label>
          <small>Let ring keeps the sound after the written end. Choke stops it quickly.</small>
        </div>
        {#if !blocked}
          {#if stringsOnly || sustained || family==='keys'}
            {@render amount('vibrato','Vibrato (cents)','Adds a small repeating pitch change.')}
          {/if}
          {@render amount('tremolo','Tremolo (%)','Pulses the loudness of this note.')}
          {#if stringsOnly || family==='bowed'}
            {@render amount('harmonic','Harmonic touch (%)','Light contact favours the octave over the low note.')}
          {/if}
          {#if showSwell}
            <div class="field">
              <label>Swell (dB)
                {@render numberField('Swell (dB)',swell??0,n=>swell=n,0,3,.1)}
              </label>
              <small>Build and relax the volume within this note. Zero leaves it steady.</small>
            </div>
          {/if}
          {#if family==='brass'||family==='reed'||family==='voice'}
            {@render amount('growl','Growl (%)','Adds a rough flutter to the sustained tone.')}
          {/if}
        {/if}
      </div>
      {#if blocked}<small>A dead strike has no pitched movement. Set a mute delay for a brief pitched attack.</small>{/if}
      {#if useModel&&(connected || pitch || e.delay || (isStruck(family) && e.release==='choke'))}
        <small>Linked pitches, bends, delayed mutes and choked impacts use the model alone when active.</small>
      {/if}
      {#if draft.mute!=='none' || e.release==='gradual' || movement || pitch}
        <details bind:open={expanded}>
          <summary>Advanced timing</summary>
          <div class="fields">
            {#if draft.mute!=='none'}
              {@render amount('delay','Mute delay (ms)','At zero the hand is already touching the string.',0,30000)}
              {@render amount('fade','Mute ramp (ms)','How long the hand takes to reach full pressure.',0,5000)}
              {@render amount('pressure','Mute pressure (%)','Higher pressure removes vibration faster.',100)}
            {/if}
            {#if e.release==='gradual'}
              {@render amount('releaseMs','Release length (ms)','How long to fade after the note ends.',420,5000,2)}
            {/if}
            {#if movement || pitch}
              {@render amount('onset','Movement onset (ms)','Wait this long after the attack to begin movement.',0,30000)}
              {@render amount('span','Movement length (ms)','Zero uses natural bend speed and keeps modulation running.',0,30000)}
            {/if}
            {#if e.vibrato || e.tremolo}
              {@render amount('rate','Modulation (Hz)','Sets vibrato and tremolo cycles per second.',5.4,16,.5,.1)}
            {/if}
            {#if (e.fade && draft.mute!=='none') || pitch || movement}
              <div class="field">
                <label>Curve
                  <select value={e.curve??'smooth'} onchange={event=>e.curve=event.currentTarget.value as Expression['curve']}>
                    <option value="smooth">Smooth</option><option value="linear">Linear</option><option value="snap">Fast start</option>
                  </select>
                </label>
                <small>Changes how quickly the movement or pressure builds.</small>
              </div>
            {/if}
          </div>
        </details>
      {/if}
      {#if !profile&&!(stringsOnly&&(current?.articulation||current?.actions)&&!current?.inferredAction)}
        <div>
          <label class="opt"><input type="checkbox" bind:checked={useModel}/> Enable the instrument model on this track</label>
          <small>{useModel?'Apply adds a physical layer to this track.':'Uses the SoundFont. Some physical effects need the model.'}</small>
        </div>
      {:else if profile&&(!profile.enabled || profile.blend===0)}
        <small>The instrument model remains off. Use Soundboard to change its blend.</small>
      {/if}
      {#if ordered.length>1}
        <label class="opt"><input type="checkbox" bind:checked={batch}/> Apply this gesture to all {ordered.filter(n=>!n.protected).length} unprotected notes in the selection</label>
      {/if}
      </fieldset>
      {#if fault}<small role="alert">{fault}</small>{/if}
      </div>
      <footer>
        <button type="button" disabled={disabled||current?.protected||!targets.some(n=>n.actions||n.articulation)}
          onclick={()=>{assign('normal',targets);cancel()}}>Clear</button>
        <button type="button" disabled={disabled||hearing||invalid} onclick={hear}>Hear note</button>
        <button type="button" onclick={cancel}>Cancel</button>
        <button type="submit" class="primary" disabled={disabled||!targets.length||current?.protected||invalid}>Apply</button>
      </footer>
    </form>
  </dialog>
{/if}
{#if stringsOnly}
  {#if single && (single.fingering || ((technique !== 'normal' || track.articulation?.physical?.enabled) && strings.length))}
    <label class="note-string">
      String
      <select aria-label="Selected note string" value={single.fingering?.string ?? ''} disabled={disabled||single.protected}
        title="Lock the note to a string. Auto favours a free string and follows linked notes."
        onchange={event => assignString(event.currentTarget.value)}>
        <option value="">Auto</option>
        {#if single.fingering && !strings.some(item => item.string === single?.fingering?.string)}
          <option value={single.fingering.string} disabled>Unassigned</option>
        {/if}
        {#each strings as item}
          <option value={item.string}>{item.string + 1} · {noteName(item.open)} · fret {item.fret}</option>
        {/each}
      </select>
    </label>
  {/if}
{/if}

<style>
  .combine-dialog { width:min(660px,94vw);overflow:hidden;max-width:94vw; max-height:90dvh; color:var(--text);background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:0; }
  .combine-dialog::backdrop { background:#0009; }
  .fields { display:grid;grid-template-columns:repeat(auto-fit,minmax(min(248px,100%),1fr));gap:16px 21px }
  .field { min-width:0 }
  .field small { display:block;margin-top:3px;font-size:12px;line-height:1.35 }
  strong { display:block;margin-top:3px;color:var(--text);font-size:14px;overflow-wrap:anywhere }
  details { border-block:1px solid #494949;padding-block:12px }
  summary { cursor:pointer;font-weight:500 }
  details .fields {margin-top:14px}
  footer button:first-child {margin-right:auto}
  form { display:grid; grid-template-rows:auto minmax(0,1fr) auto; max-height:calc(90dvh - 2px); white-space:normal; }
  .body,fieldset,.suggestion { display:grid; min-width:0; gap:14px; margin:0; padding:0; border:0 }
  .body { overflow:auto; padding:16px; overscroll-behavior:contain }
  .suggestion { gap:5px; font-size:13px; padding-bottom:12px; border-bottom:1px solid var(--line) }
  .choices,header { display:flex; gap:6px; align-items:center }
  .choices { flex-wrap:wrap; margin-top:4px }
  header { padding:9px 16px; border-bottom:1px solid var(--line) }
  header button { font-size:20px; min-width:32px }
  h3 { margin:0 auto 0 0;font-size:16px }
  .body small { font-size:12px }
  .combine-dialog label.opt { justify-content:flex-start; flex-direction:row; line-height:1.35 }
  .combine-dialog .opt input[type="checkbox"] { width:16px; height:16px; flex:none; margin:0 }
  header small { font-size:12px }
  small { color:var(--muted); line-height:1.5; }
  .combine-dialog label { font-size:13px; display:flex; align-items:center; justify-content:space-between; gap:10px; }
  .combine-dialog :is(select,input) { width:48%; min-width:0; height:36px; }
  footer { display:flex; justify-content:flex-end; gap:8px; padding:10px 16px; border-top:1px solid var(--line);flex-wrap:wrap }
  footer button { min-height:34px; min-width:76px; }
  @media(max-width:480px){
    header,.body,footer {padding:8px}
    footer {gap:4px}
    footer button {min-width:0;padding:0 6px;font-size:12px}
  }
</style>
