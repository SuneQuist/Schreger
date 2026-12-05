<script lang="ts">
  import { onMount, onDestroy, tick } from 'svelte';
  import type { AudioEngine } from '../audio/engine';
  import type { PerformanceVoice } from '../audio/performance';
  import { barTicks, MAX_PROJECT_BARS, PPQ, type Project, type Track } from '../core/project';
  import { TempoMap } from '../core/tempo';
  import { formatDuration } from '../core/duration';
  import { PerformanceCapture, performanceKind, quantizeTake, reviewProject, type PlayedPitch, type Take } from '../core/performance';
  import InstrumentSurface from './InstrumentSurface.svelte';

  let { project, track, marker, engine, canEnable, notice, onEnable, onKeep, onClose }: {
    project: Project;
    track: Track;
    marker: number;
    engine?: AudioEngine;
    canEnable: boolean;
    notice: string;
    onEnable: () => Promise<void>;
    onKeep: (take: Take, marker: number) => boolean;
    onClose: () => void;
  } = $props();

  let dialog!: HTMLDialogElement;
  let voice = $state.raw<PerformanceVoice | undefined>(undefined);
  let capture = $state.raw<PerformanceCapture | undefined>(undefined);
  let take = $state.raw<Take | undefined>(undefined);
  let quantize = $state(0);
  let velocity = $state(100);
  let opening = $state(false);
  let reviewing = $state(false);
  let elapsed = $state(0);
  let localError = $state('');
  let active = $state.raw<string[]>([]);
  const held = new Map<string, { surface: string; pitch: PlayedPitch }>();
  let disposed = false;
  let operation = 0;
  let timer = 0;
  let limit = $derived(MAX_PROJECT_BARS * barTicks(project) - marker);
  let preparedTake = $derived(take ? quantizeTake(take, quantize, limit) : undefined);
  let tempo = $derived(new TempoMap(project));
  let recordedSeconds = $derived(preparedTake ? tempo.secondsAt(marker + preparedTake.duration) - tempo.secondsAt(marker) : 0);
  let ready = $derived(Boolean(voice) && !opening && !reviewing);
  let family = $derived(performanceKind(track));

  function message(cause: unknown) {
    return cause instanceof Error ? cause.message : String(cause);
  }

  function updateActive() {
    active = [...held.values()].map(item => item.surface);
  }

  function release(input: string) {
    const item = held.get(input);

    if (!item)
      return;

    held.delete(input);
    capture?.release(input, voice?.now() ?? capture.startClock);
    voice?.release(item.pitch.key);
    updateActive();
  }

  function releaseAll() {
    for (const input of [...held.keys()])
      release(input);
  }

  function press(input: string, surface: string, pitch: PlayedPitch) {
    if (!ready || !voice || held.has(input))
      return;

    // A real string cannot play two independent positions at once. Preserve
    // other strings and allow polyphonic keyboard/mallet/drum surfaces.
    if (pitch.fingering) {
      for (const [other, item] of held) {
        if (item.pitch.fingering?.string === pitch.fingering.string)
          release(other);
      }
    }

    held.set(input, { surface, pitch });
    voice.press(pitch.key, pitch.velocity);
    capture?.press(input, pitch, voice.now());
    updateActive();
  }

  async function prepareVoice() {
    if (disposed || opening || reviewing || voice)
      return;

    const request = ++operation;
    opening = true;
    localError = '';

    try {
      if (!engine) {
        await onEnable();
        await tick();
      }

      if (!engine || disposed || request !== operation)
        return;

      const next = await engine.openPerformance(track);

      if (disposed || request !== operation)
        next.close();
      else
        voice = next;
    } catch (cause) {
      if (!disposed && request === operation)
        localError = message(cause);
    } finally {
      if (request === operation)
        opening = false;
    }
  }

  function stopRecording() {
    if (!capture)
      return;

    const end = voice?.now() ?? capture.startClock;
    take = capture.finish(end);
    capture = undefined;
    elapsed = 0;
    releaseAll();
  }

  function record() {
    if (!ready || !voice || reviewing || limit <= 0)
      return;

    if (take?.notes.length && !window.confirm('Replace this unaccepted recording?'))
      return;

    releaseAll();
    take = undefined;
    elapsed = 0;
    capture = new PerformanceCapture(project, marker, voice.now());
  }

  async function review() {
    if (!engine || opening || capture || reviewing || !preparedTake?.notes.length)
      return;

    const request = ++operation;
    releaseAll();
    voice?.close();
    voice = undefined;
    reviewing = true;
    localError = '';

    try {
      const started = await engine.play(reviewProject(project, track, preparedTake, marker), () => {
        if (disposed || request !== operation)
          return;

        reviewing = false;
        void prepareVoice();
      }, { loop: false, metronome: false });

      if (!started && request === operation) {
        reviewing = false;
        void prepareVoice();
      }
    } catch (cause) {
      if (!disposed && request === operation) {
        reviewing = false;
        localError = message(cause);
      }
    }
  }

  function stopReview() {
    operation++;
    engine?.stop();
    reviewing = false;
    void prepareVoice();
  }

  function keep() {
    if (capture || reviewing || !preparedTake?.notes.length)
      return;

    if (!onKeep(preparedTake, marker)) {
      localError = 'The take could not be inserted. Existing notes and project limits still take priority.';
      return;
    }

    take = undefined;
    dialog.close();
  }

  function close() {
    if ((capture || take?.notes.length) && !window.confirm('Leave Realistic mode and discard this unaccepted take?'))
      return;

    dialog.close();
  }

  function cancel(event: Event) {
    event.preventDefault();
    close();
  }

  function visibilityChanged() {
    if (document.hidden) {
      if (capture)
        stopRecording();

      releaseAll();
    }
  }

  onMount(() => {
    dialog.showModal();

    if (engine)
      void prepareVoice();

    timer = window.setInterval(() => {
      if (!capture || !voice)
        return;

      elapsed = Math.max(0, voice.now() - capture.startClock);

      if (capture.tickAt(voice.now()) >= capture.limit)
        stopRecording();
    }, 60);
    document.addEventListener('visibilitychange', visibilityChanged);
  });

  onDestroy(() => {
    disposed = true;
    operation++;
    window.clearInterval(timer);
    document.removeEventListener('visibilitychange', visibilityChanged);
    releaseAll();
    voice?.close();

    if (reviewing || opening)
      engine?.stop();
  });
</script>

<dialog class="performance-board" aria-labelledby="performance-title" bind:this={dialog} oncancel={cancel} onclose={onClose}>
  <header class="performance-heading">
    <div>
      <h2 id="performance-title">{track.name}</h2>
      <small>{track.instrument.name} · Realistic</small>
    </div>
    <button onclick={close}>Return to editor</button>
  </header>
  <div class="performance-toolbar">
    {#if !voice && !reviewing}
      <button class="primary" disabled={opening || !canEnable} onclick={() => void prepareVoice()}>{opening ? 'Preparing…' : 'Enable instrument'}</button>
    {:else if capture}
      <button class="record active" onclick={stopRecording}>■ Finish recording</button>
    {:else}
      <button class="record" disabled={!ready || limit <= 0} onclick={record}><span aria-hidden="true">●</span> Record</button>
    {/if}
    <span class="performance-clock">{formatDuration(capture ? elapsed : recordedSeconds)}</span>
    <label>Velocity <input type="number" min="1" max="127" value={velocity} disabled={reviewing}
      onchange={(event) => velocity = Math.max(1, Math.min(127, Math.round(event.currentTarget.valueAsNumber || 100)))} /></label>
    <small>Insert at bar {Math.floor(marker / barTicks(project)) + 1} · {project.bpm} BPM at song start</small>
  </div>

  <InstrumentSurface {track} disabled={!ready} {velocity} {active} onPress={press} onRelease={release} onReleaseAll={releaseAll} />

  {#if capture}
    <p class="take-status" role="status">Recording MIDI notes · finish when you are ready.</p>
  {:else if take}
    <section class="take-review" aria-label="Recorded performance">
      <div class="review-summary">
        <strong>Recorded take</strong>
        <span>{preparedTake?.notes.length ?? 0} notes · {formatDuration(recordedSeconds)}</span>
      </div>
      <label>Quantize
        <select bind:value={quantize} disabled={reviewing}>
          <option value={0}>Off</option>
          <option value={PPQ / 2}>1/8</option>
          <option value={PPQ / 4}>1/16</option>
          <option value={PPQ / 8}>1/32</option>
        </select>
      </label>
      {#if reviewing}
        <button onclick={stopReview}>■ Stop review</button>
      {:else}
        <button disabled={opening || !preparedTake?.notes.length || !engine} onclick={() => void review()}>▶ Listen</button>
      {/if}
      <button disabled={reviewing} onclick={() => take = undefined}>Discard</button>
      <button class="primary" disabled={reviewing || !preparedTake?.notes.length} onclick={keep}>Keep recording</button>
    </section>
  {:else}
    <p class="take-status">Play freely, or press Record. Nothing is added to the project until you keep a take.</p>
  {/if}
  {#if family === 'melodic'}<small>For this instrument, the playing surface is a chromatic keyboard.</small>{/if}
  {#if localError || notice}<p class="performance-error" role="status">{localError || notice}</p>{/if}
</dialog>

<style>
  .performance-board { width: min(1120px, calc(100vw - 24px)); max-height: calc(100dvh - 24px); margin: auto; padding: 18px; border: 1px solid #454545; border-radius: 6px; background: #1c1c1c; color: #f9f9f9; color-scheme: dark; box-shadow: 0 20px 70px #0009; overflow: auto; overscroll-behavior: contain; --control: #2b2b2b; --control-line: #494949; --text: #f9f9f9; }
  .performance-board[open] { display: flex; flex-direction: column; gap: 13px; }
  .performance-board::backdrop { background: #000b; }
  .performance-heading, .performance-toolbar, .take-review { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; }
  .performance-heading { justify-content: space-between; }
  .performance-heading h2 { font-size: 20px; margin: 0 0 3px; overflow-wrap: anywhere; }
  small, .take-status, .review-summary span { color: #bcbcbc; font-size: 12px; line-height: 1.4; }
  .performance-toolbar, .take-review { background: #252525; border: 1px solid #383838; padding: 9px; border-radius: 3px; }
  .performance-toolbar label, .take-review label { display: flex; align-items: center; gap: 6px; font-size: 13px; }
  .performance-toolbar input { width: 64px; }
  .performance-clock { font-variant-numeric: tabular-nums; min-width: 65px; }
  .record { min-width: 100px; }
  .record span { color: #e26060; }
  .record.active { background: #8c3535; color: white; border-color: #a44c4c; }
  .take-status, .performance-error { margin: 0; }
  .performance-error { color: #e9b0a9; }
  .review-summary { display: flex; flex-direction: column; flex: 1 1 110px; gap: 3px; }
  @media (max-width: 600px) { .performance-board { width: calc(100vw - 12px); max-height: calc(100dvh - 12px); padding: 8px; gap: 8px; } .performance-toolbar button,.take-review button,.performance-heading button { min-height: 40px; } .performance-heading h2 { font-size: 17px; } .performance-toolbar small { flex-basis: 100%; } }
</style>
