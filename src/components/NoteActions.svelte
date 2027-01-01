<script lang="ts">
  import { onMount, onDestroy, untrack } from 'svelte';
  import { checkPiano, pianoRun, type PianoCheck } from '../audio/piano-balance';
  import { startComparison } from '../audio/phrase-comparison';
  import type { AudioEngine } from '../audio/engine';
  import { familyOf } from '../core/modelling';
  import { readInteger } from '../ui/numbers';
  import GridDivisions from './GridDivisions.svelte';
  import { noteName } from '../core/instruments';
  import type { Humanize } from '../core/humanize';
  import { PPQ, type Note, type Patch, type Track, type Project } from '../core/project';
  import { canSplitNote, canTransposeOctave, canCloseNoteGaps, type NoteAdjustment, type AdjustmentResult } from '../core/composition';

  let { project, onReevaluate, track, engine, initialize, disabled, onBalanced, notes, instrument, marker, canPaste, onCopy, onCut, onPaste, onDuplicate, onSplit,
    onDelete, onClear, onAll, defaultStep, onAdjust, previewAdjustment, onClose }: {
    project: Project;
    track: Track;
    engine?: AudioEngine;
    disabled: boolean;
    initialize: () => Promise<void>;
    onBalanced: (source: Project, notes: Note[]) => boolean;
    notes: Note[];
    instrument: Patch;
    marker: number;
    canPaste: boolean;
    onCopy: () => void;
    onCut: () => void;
    onPaste: () => void;
    onDuplicate: () => void;
    onSplit: () => void;
    onDelete: () => void;
    onClear: () => void;
    onAll: () => void;
    defaultStep: number;
    previewAdjustment: (adjustment: NoteAdjustment) => AdjustmentResult;
    onAdjust: (adjustment: NoteAdjustment) => boolean;
    onReevaluate:()=>void;
    onClose: () => void;
  } = $props();

  let dialog: HTMLDialogElement;
  let velocity = $state(100);
  let relative = $state(0);
  let quantizeStep = $state(PPQ / 4);
  let timingMs = $state(8);
  let velocityVariation = $state(5);
  let keepChords = $state(true);
  let editMode = $state<'set-velocity' | 'adjust-velocity' | 'quantize' | 'humanize'>('set-velocity');
  let editError = $state('');
  let style = $state<NonNullable<Humanize['style']>>('random');
  let direction = $state<'up' | 'down'>('up');
  let roll = $state(true);
  let preserveDynamics = $state(true);
  let first = $state(0);
  const pageSize = 12;
  const planned = $derived(editMode === 'humanize' && style !== 'random');
  const human = $derived<Humanize>({
    kind:'humanize', style, direction, timingMs, velocity:velocityVariation, preserveDynamics,
    keepChords:style === 'random' ? keepChords : style === 'phrase' || !roll
  });
  const plan = $derived.by(()=>{
    if (!planned) return;
    const result = previewAdjustment(human);
    const after = new Map(result.notes.map(n=>[n.id,n]));
    const rows = [...notes].sort((a,b)=>a.start-b.start || a.key-b.key)
      .map(n=>{
        const target = after.get(n.id) ?? n;
        return {before:n, after:target, shift:target.start-n.start};
      });
    return {rows,changed:result.changed,blocked:result.blocked,adjusted:result.notes};
  });
  const piano = $derived(!!plan && familyOf(track)==='piano');
  const request = $derived(piano && plan?.changed && preserveDynamics
    ? pianoRun(project,track,notes,plan.adjusted) : undefined);
  const hasBalance = $derived(notes.some(n=>n.pianoBalance));
  let balance = $state.raw<PianoCheck>();
  const steps = $derived(balance?.steps);
  let status = $state(''), checking = $state(false), useBalance = $state(false);
  let listening = $state(false);
  let job: AbortController | undefined;
  let player: ReturnType<typeof startComparison> | undefined;
  function resetCheck() {
    job?.abort(); job=undefined;
    player?.close(); player=undefined;
    checking=false; status=''; useBalance=false; balance=undefined;
  }
  $effect(()=>{
    void request; void project; void engine; void disabled;
    untrack(resetCheck);
  });
  onDestroy(resetCheck);
  async function check() {
    const phrase=request, audio=engine;
    if(!phrase || !audio || disabled)return;
    resetCheck();
    const current=job=new AbortController();
    checking=true;
    try {
      audio.stopPreview();
      await audio.activate();
      current.signal.throwIfAborted();
      const test=await checkPiano(phrase,audio,current.signal,text=>status=text,true);
      if(job===current && request===phrase && engine===audio && !disabled && test.current()){
        balance=test;
        status=test.reason;
      }
    } catch (e) {
      if(!current.signal.aborted)status=e instanceof Error?e.message:'Could not check the piano.';
    } finally {
      if(job===current)checking=false;
    }
  }
  function listen(){
    if(player){player.close();return;}
    if(!balance?.pair || !engine || disabled)return;
    if(!balance.current()){resetCheck();return;}
    const pair=balance.pair;
    listening=true;
    player=startComparison(engine.voiceContext,pair,useBalance,()=>{
      player=undefined;
      listening=false;
    },{from:0,to:pair.takes[0].left.length});
  }
  function clearBalance(){
    if(disabled)return;
    const ids=new Set(notes.map(n=>n.id));
    const cleared=track.notes.map(n=>{
      if(!ids.has(n.id)||!n.pianoBalance||n.protected)return n;
      const clean={...n};
      delete clean.pianoBalance;
      return clean;
    });
    if(onBalanced(project,cleared))dialog.close();
  }
  const signed=(db:number)=>(db>0?'+':'')+db.toFixed(2);
  let valid = $derived(editMode === 'set-velocity' ? Number.isFinite(velocity) && velocity >= 0 && velocity <= 127
    : editMode === 'adjust-velocity' ? Number.isFinite(relative) && relative >= -126 && relative <= 126
      : true);
  let splittable = $derived(notes.some(note => canSplitNote(note, Math.round(marker))));
  let octaveDown = $derived(canTransposeOctave(notes, instrument, -12));
  let octaveUp = $derived(canTransposeOctave(notes, instrument, 12));
  let hasGaps = $derived(canCloseNoteGaps(notes));

  onMount(() => {
    velocity = notes[0]?.velocity ?? 100;
    quantizeStep = defaultStep;
    dialog.showModal();
  });

  function applyAdjustment() {
    if (!valid)
      return;

    const adjustment: NoteAdjustment = editMode === 'set-velocity'
      ? { kind: editMode, value: Math.round(velocity) }
      : editMode === 'adjust-velocity'
        ? { kind: editMode, value: Math.round(relative) }
        : editMode === 'quantize'
          ? { kind: editMode, step: quantizeStep }
          : human;

    if (useBalance && planned) {
      if (!checking && !disabled && balance?.notes && balance.current() &&
          onBalanced(project,balance.notes)) dialog.close();
      else {
        resetCheck();
        editError='The plan changed. Check the piano again before applying.';
      }
      return;
    }
    if (onAdjust(adjustment))
      dialog.close();
    else
      editError = 'Could not adjust notes. Check the selection and project limits.';
  }

  function run(action: () => void) {
    action();
    dialog.close();
  }

  function moveOctave(semitones: -12 | 12) {
    editError = '';

    if (onAdjust({ kind: 'transpose', semitones }))
      dialog.close();
    else
      editError = 'Could not move the selection by an octave. Check for overlapping notes at the destination.';
  }
</script>

<dialog class="note-actions" aria-labelledby="note-actions-title" bind:this={dialog} onclose={onClose}>
  <div class="panel-heading">
    <h2 id="note-actions-title">{notes.length ? `${notes.length} selected` : 'Note actions'}</h2>
    <button onclick={() => dialog.close()}>Close</button>
  </div>
  <div class="action-body">
  <div class="note-action-buttons">
    {#if notes.length}
      <button {disabled} onclick={onReevaluate}>Humanize</button>
      <button onclick={() => run(onCut)}>Cut</button>
      <button onclick={() => run(onCopy)}>Copy</button>
      <button onclick={() => run(onDuplicate)}>Duplicate</button>
      <button disabled={!octaveDown} onclick={() => moveOctave(-12)}
        title={instrument.isDrum ? 'Percussion pitches select different drum sounds' : 'Move every selected note down 12 semitones'}>Octave down</button>
      <button disabled={!octaveUp} onclick={() => moveOctave(12)}
        title={instrument.isDrum ? 'Percussion pitches select different drum sounds' : 'Move every selected note up 12 semitones'}>Octave up</button>
      <button disabled={!hasGaps} title="Keep the first selected chord in place and move later chords backwards until they touch. Preserves note lengths and chord voicing." onclick={() => {
        editError = '';
        if (onAdjust({ kind: 'close-gaps' })) dialog.close();
        else editError = 'Could not close the gaps. Check that the selected chords can move without overlapping other notes.';
      }}>Close gaps</button>
      {#if hasBalance}
        <button disabled={disabled || !notes.some(n=>n.pianoBalance&&!n.protected)}
          onclick={clearBalance} title="Keep the velocities and timing, remove only the piano level changes">Clear piano balance</button>
      {/if}
      {#if splittable}<button onclick={() => run(onSplit)}>Split at marker</button>{/if}
      <button class="note-delete" onclick={() => run(onDelete)}>Delete</button>
      <button onclick={() => run(onClear)}>Clear selection</button>
    {/if}
    {#if canPaste}<button onclick={() => run(onPaste)}>Paste at marker</button>{/if}
    <button onclick={() => run(onAll)}>Select all</button>
  </div>
  {#if notes.length}
    <div class="note-adjustment">
      <small>{instrument.isDrum
        ? 'Octave changes are unavailable for percussion tracks.'
        : 'Octave changes move the whole selection together and keep its timing and velocities. Notes must remain within MIDI pitches 0–127.'}</small>
      <label class="adjustment-mode">Adjust selection
        <select bind:value={editMode}>
          <option value="set-velocity">Set velocity</option>
          <option value="adjust-velocity">Adjust velocity</option>
          <option value="quantize">Quantize</option>
          <option value="humanize">Manual humanize</option>
        </select>
      </label>
      {#if editMode === 'set-velocity'}
        <label>Velocity (0 = silent)
          <input type="number" min="0" max="127" bind:value={velocity}
            onchange={event => velocity = readInteger(event.currentTarget, notes[0].velocity)} />
        </label>
      {:else if editMode === 'adjust-velocity'}
        <label>Change by (MIDI units)
          <input type="number" min="-126" max="126" bind:value={relative}
            onchange={event => relative = readInteger(event.currentTarget, 0)} />
        </label>
        <small>Preserves relative dynamics except when a value reaches 1 or 127.</small>
      {:else if editMode === 'quantize'}
        <label>Snap
          <select bind:value={quantizeStep}>
            <GridDivisions />
          </select>
        </label>
        <small>Align note starts while keeping their durations and velocities.</small>
      {:else}
        <label>Humanize style
          <select aria-label="Humanize style" bind:value={style} onchange={() => first=0}>
            <option value="random">Random</option>
            <option value="phrase" disabled={instrument.isDrum}>Phrase contour</option>
            <option value="arpeggio" disabled={instrument.isDrum}>Arpeggio</option>
          </select>
        </label>
        {#if instrument.isDrum}
          <small>Drum pitches select different sounds. Random keeps those choices intact.</small>
        {:else if style === 'phrase'}
          <small>Build toward high notes, ease back on the descent and breathe at rests. Chords stay together.</small>
        {:else if style === 'arpeggio'}
          <small>Lean into rising runs and accent the top. Spread chord attacks in pitch order or leave them together.</small>
          <label>Chord attacks
            <select aria-label="Chord attacks" value={roll ? direction : 'together'}
              onchange={e=>{
                const choice=e.currentTarget.value;
                roll=choice!=='together';
                if (choice==='up'||choice==='down') direction=choice;
              }}>
              <option value="up">Low to high</option>
              <option value="down">High to low</option>
              <option value="together">Together</option>
            </select>
          </label>
        {/if}
        <label class="variation-range"><span>{planned ? 'Timing limit' : 'Timing variation'} <output>{planned ? '' : '±'}{timingMs} ms</output></span>
          <input type="range" min="0" max="50" step="1" bind:value={timingMs} />
        </label>
        <label class="variation-range"><span>{planned ? 'Velocity emphasis' : 'Velocity variation'} <output>±{velocityVariation}</output></span>
          <input type="range" min="0" max="30" step="1" bind:value={velocityVariation} />
        </label>
        {#if planned}
          <label class="keep-chords"><input type="checkbox" bind:checked={preserveDynamics} /> Keep authored velocities</label>
        {:else}
          <label class="keep-chords"><input type="checkbox" bind:checked={keepChords} /> Keep simultaneous notes together</label>
        {/if}
        {#if plan}
          {#if request}
            <section class="balance" aria-label="Piano emphasis">
              <strong>Will the phrase rise and fall?</strong>
              <small>Listen for the peak and any repeated steps around it in the first {request.run.length} notes. Samples can differ in volume at the same velocity.</small>
              {#if !engine}
                <button disabled={disabled} onclick={initialize}>Enable audio</button>
              {:else if checking}
                <button onclick={resetCheck}>Cancel check</button>
              {:else if !balance}
                <button disabled={disabled} onclick={check}>Check piano emphasis</button>
              {:else}
                <small>{noteName(balance.key)} relative to its neighbours over the first 200 ms
                  <b>{signed(balance.before)} dB{balance.after===undefined?'':' → '+signed(balance.after)+' dB'}</b>
                </small>
              {/if}
              {#if status}<small role="status">{status}</small>{/if}
              {#if steps}
                <small>{noteName(steps.inner)} relative to {noteName(steps.outer)}
                  {#each steps.before as db,i}
                    <br/>{i===0?'Before the peak':'After the peak'} · <b>{signed(db)} → {signed(steps.after[i])} dB</b>
                  {/each}
                </small>
              {/if}
              {#if balance?.pair}
                <button disabled={disabled} onclick={listen}>{listening?'Stop piano loop':'Loop piano phrase'}</button>
                <label class="keep-chords">
                  <input type="checkbox" checked={useBalance}
                    onchange={e=>{useBalance=e.currentTarget.checked;player?.select(useBalance);}}/>
                  Include piano balance
                </label>
                <small>Switch during the loop. Apply saves the chosen version. {#if balance.steps}
                    Only four notes change level on this preset. {noteName(balance.steps.inner)} gains {balance.steps.gain.toFixed(1)} dB and {noteName(balance.steps.outer)} loses the same amount.
                  {:else}
                    Balance changes attack and ringing level by up to 2 dB on this preset only.
                  {/if}
                  Timing and velocities stay as planned.</small>
              {/if}
            </section>
          {:else if piano && !hasBalance && notes.length>=3}
            <small>To check piano emphasis, select a single rising and falling line with default velocities. Use one unlayered piano without Enhance or performance edits.</small>
          {/if}
          <div class="plan">
            <strong>Note plan · {plan.changed} of {notes.length} change</strong>
            <table aria-label="Humanize note plan">
              <thead><tr><th>Note</th><th>Velocity</th><th>Shift (ticks)</th></tr></thead>
              <tbody>
                {#each plan.rows.slice(first,first+pageSize) as row (row.before.id)}
                  <tr class={!row.shift && row.before.velocity===row.after.velocity ? 'unchanged' : undefined}>
                    <td>{noteName(row.before.key)}</td>
                    <td>{row.before.velocity} → {row.after.velocity}</td>
                    <td>{row.shift>0 ? '+' : ''}{row.shift}</td>
                  </tr>
                {/each}
              </tbody>
            </table>
            {#if plan.rows.length>pageSize}
              <div class="pages">
                <button disabled={first===0} onclick={()=>first-=pageSize}>Previous</button>
                <small>{first+1}–{Math.min(first+pageSize,plan.rows.length)} / {plan.rows.length}</small>
                <button disabled={first+pageSize>=plan.rows.length} onclick={()=>first+=pageSize}>Next</button>
              </div>
            {/if}
            <small>Protected, held, silent, dead and kept gestures stay fixed. Partial chords stay on the beat.</small>
          </div>
        {/if}
      {/if}
      {#if editMode === 'quantize' || (editMode === 'humanize' && !planned)}
        <small>Timing changes that would overlap other notes are skipped. Existing notes are never shortened or removed.</small>
      {/if}
      {#if editError}<small role="alert" class="note-delete">{editError}</small>{/if}
      <button class="primary" disabled={!valid || plan?.changed===0 || checking || disabled} onclick={applyAdjustment}>Apply</button>
    </div>
  {/if}
  </div>
</dialog>

<style>
  .note-actions {
    width: min(390px, calc(100vw - 24px));
    max-height: calc(100dvh - 24px);
    overflow: hidden;
    background: var(--panel);
    color: var(--text);
    border: 1px solid var(--control-line);
    border-radius: 3px;
    padding: 0;
  }
  .note-actions[open] {display: grid; grid-template-rows: auto minmax(0,1fr);}
  .note-actions > .panel-heading {margin:0; padding: 10px 12px; border-bottom:1px solid var(--line);}
  .action-body {overflow:auto; min-width:0; overscroll-behavior:contain; padding:12px;}
  .balance {display:grid; gap:7px; border-top:1px solid var(--line); padding-top:10px;}
  .balance strong {font-size:13px;}
  .balance b {display:block; font-variant-numeric:tabular-nums;}
  .note-actions button { min-height: var(--button-height); white-space: normal; }
  .balance small {overflow-wrap:anywhere;}
  .note-actions::backdrop { background: #0006; }
  .note-actions h2 { font-size: 15px; margin: 0; }
  .note-action-buttons { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; }
  .note-action-buttons button { min-height: max(36px,var(--button-height)); }
  .note-delete { color: #e88c8c; }
  .note-adjustment { display: flex; flex-direction: column; gap: 10px; margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--line); }
  .note-adjustment label { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .note-adjustment .variation-range { flex-direction: column; align-items: stretch; }
  .variation-range span { display: flex; justify-content: space-between; }
  .variation-range input { width: 100%; }
  .note-adjustment .keep-chords { justify-content: flex-start; }
  .note-adjustment input[type=number] { width: 76px; }
  .note-adjustment small { line-height: 1.4; }
  .note-adjustment output { font-variant-numeric: tabular-nums; }
  .plan {border-block: 1px solid var(--control-line); padding: 8px 0; font-size: 13px;}
  .plan table {width: 100%; margin: 6px 0; font-size: 12px; font-variant-numeric: tabular-nums; border-collapse: collapse;}
  .plan th, .plan td {padding: 3px 4px; text-align: right; white-space: nowrap;}
  .plan :is(th,td):first-child {text-align: left;}
  .plan tr:nth-child(even) {background: #80808018;}
  .plan tr.unchanged {opacity: .75;}
  .plan .pages {display: flex; justify-content: space-between; align-items: center; gap: 4px; margin: 4px 0;}
  .note-adjustment select {min-width: 0; max-width: 65%;}
  .note-action-buttons button {overflow-wrap: anywhere;}
</style>
