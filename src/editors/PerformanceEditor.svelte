<script lang="ts">
  import ActionIcon from '../components/ActionIcon.svelte';
  import { formatNumber, readInteger } from '../ui/numbers';
  import { onMount, onDestroy, tick, untrack } from 'svelte';
  import { limitValue, type AutomationParameter } from '../core/automation';
  import type { AudioEngine } from '../audio/engine';
  import type { PerformanceVoice } from '../audio/performance';
  import { listeningProject, type ListeningMode } from '../audio/plan';
  import { countInClicks } from '../audio/transport';
  import { attachMidiInputs, MidiInputRouter } from '../ui/midi-input';
  import { measureAt, ticksForBars, MAX_PROJECT_BARS, PPQ, type Project, type Track } from '../core/project';
  import { TempoMap } from '../core/tempo';
  import { formatDuration } from '../core/duration';
  import { PerformanceCapture, accompaniedReview, backingProject, overdubTake, performanceKind, quantizeTake, reviewProject, type PlayedPitch, type Take } from '../core/performance';
  import InstrumentSurface from './InstrumentSurface.svelte';

  let { project, track, octave = 4, onOctaveChange = () => {}, marker, arrangementMarker, engine, canEnable, notice, listeningMode, ghostIds, onEnable, onKeep, onClose }: {
    project: Project;
    track: Track;
    octave?: number;
    onOctaveChange?: (octave: number) => void;
    marker: number;
    arrangementMarker: number | null;
    engine?: AudioEngine;
    canEnable: boolean;
    notice: string;
    listeningMode: ListeningMode;
    ghostIds: ReadonlySet<string>;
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
  let reviewStarting = $state(false);
  let recordPending = $state(false);
  let arming = $state(false);
  let countdown = $state(0);
  let backing = $state(false);
  let countIn = $state(true);
  let overdub = $state(false);
  let reviewBacking = $state(false);
  let prior: Take | undefined;
  let mode = $state<ListeningMode>('all');
  let timelineMarker = $derived(arrangementMarker ?? marker);
  let hasArrangementPosition = $derived(arrangementMarker !== null);
  let listening = $derived(listeningProject(project, mode, track.id, ghostIds));
  let countInSeconds = $derived(countInClicks(project, timelineMarker).duration);
  let midiEnabled = $state(false);
  let midiConnecting = $state(false);
  let midiCount = $state(0);
  let detachMidi: (() => void) | undefined;
  const liveControls = new Map<AutomationParameter, number>();
  const midiRouter = new MidiInputRouter((id, key, velocity) => press(id, `pitch:${key}`, { key, velocity }), release, receiveControl);
  let elapsed = $state(0);
  let localError = $state('');
  let active = $state.raw<string[]>([]);
  const held = new Map<string, { surface: string; pitch: PlayedPitch }>();
  let disposed = false;
  let operation = 0;
  let timer = 0;
  let maximumTick = $derived(ticksForBars(project, MAX_PROJECT_BARS));
  let limit = $derived(Math.max(0, Math.min(maximumTick - marker, maximumTick - timelineMarker)));
  let preparedTake = $derived(take ? quantizeTake(take, quantize, limit) : undefined);
  let tempo = $derived(new TempoMap(project));
  let localBpm = $derived(tempo.points.filter(point => point.tick <= timelineMarker).at(-1)?.bpm ?? project.bpm);
  let recordedSeconds = $derived(preparedTake ? tempo.secondsAt(timelineMarker + preparedTake.duration) - tempo.secondsAt(timelineMarker) : 0);
  let ready = $derived(Boolean(voice) && !opening && !reviewing && !arming && !recordPending);
  let recordBusy = $derived(arming || Boolean(capture));
  let family = $derived(performanceKind(track));

  function message(cause: unknown) {
    return cause instanceof Error ? cause.message : String(cause);
  }

  function updateActive() {
    active = [...held.values()].map(item => item.surface);
  }

  function receiveControl(parameter: AutomationParameter, raw: number) {
    if (disposed || reviewing || reviewStarting) return;
    const value = limitValue(parameter, parameter === 'pitch' ? track.sound.pitch + raw : raw);
    liveControls.set(parameter, value);
    voice?.control?.(parameter, value);
    if (capture && voice && !capture.control(parameter, value, Math.max(voice.now(), capture.startClock)))
      localError = 'Recording control-point limit reached. Further controller changes may not be retained.';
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
    midiRouter.clear();
    for (const input of [...held.keys()])
      release(input);
  }

  function press(input: string, surface: string, pitch: PlayedPitch) {
    if (!ready || !voice || held.has(input))
      return;

    const now = voice.now();
    if (capture && now < capture.startClock)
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
    capture?.press(input, pitch, now);
    updateActive();
  }

  async function prepareVoice() {
    if (disposed || opening || reviewing || reviewStarting || arming || capture || recordPending || voice)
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

      const next = await engine.openPerformance(track,project);

      if (disposed || request !== operation)
        next.close();
      else {
        voice = next;
        for (const [parameter, value] of liveControls)
          next.control?.(parameter, value);
      }
    } catch (cause) {
      if (!disposed && request === operation)
        localError = message(cause);
    } finally {
      if (request === operation)
        opening = false;
    }
  }

  function stopRecording() {
    // Cancelling during preparation or the count-in retains an earlier take.
    if (!arming && !capture)
      return;

    operation++;
    const activeCapture = capture;
    const end = voice?.now() ?? activeCapture?.startClock ?? 0;

    if (activeCapture && end >= activeCapture.startClock) {
      const next = activeCapture.finish(end);
      if (next.notes.length) {
        try {
          take = prior ? overdubTake(prior, next, track) : next;
        } catch (cause) {
          localError = message(cause);
        }
      }
      // An empty pass is not allowed to erase a previously recorded take.
    }

    capture = undefined;
    prior = undefined;
    arming = false;
    countdown = 0;
    elapsed = 0;
    releaseAll();
    engine?.stop(true);
  }

  async function record() {
    if (!ready || !voice || !engine || reviewing || recordBusy || limit <= 0)
      return;

    if (take?.notes.length && !overdub && !window.confirm('Replace this unaccepted recording?'))
      return;

    const request = ++operation;
    prior = overdub ? take : undefined;
    releaseAll();
    arming = true;
    recordPending = true;
    countdown = 0;
    elapsed = 0;
    localError = '';

    try {
      const snapshot = backingProject(project, backing && hasArrangementPosition ? listening : undefined, track, timelineMarker, prior);
      const started = await engine.play(snapshot, () => {
        if (!disposed && request === operation)
          stopRecording();
      }, {
        loop: false, metronome: false, startTick: timelineMarker,
        allowSilence: true, keepPerformance: true, countIn, tailSeconds: 0
      }, (startClock) => {
        if (disposed || request !== operation)
          return;

        capture = new PerformanceCapture(project, timelineMarker, startClock, limit);
        for (const [parameter, value] of liveControls)
          capture.control(parameter, value, startClock);
        countdown = Math.max(0, startClock - (voice?.now() ?? startClock));
        arming = false;
      });

      if (!started && request === operation) {
        stopRecording();
        localError = 'Recording could not be started.';
      }
    } catch (cause) {
      if (!disposed && request === operation) {
        stopRecording();
        localError = message(cause);
      }
    } finally {
      recordPending = false;
    }
  }

  async function connectMidi() {
    if (midiEnabled) {
      detachMidi?.();
      detachMidi = undefined;
      midiEnabled = false;
      return;
    }

    if (!navigator.requestMIDIAccess) {
      localError = 'Web MIDI is unavailable in this browser or insecure context. Try a supported browser on HTTPS or localhost.';
      return;
    }

    midiConnecting = true;
    localError = '';

    try {
      const access = await navigator.requestMIDIAccess({ sysex: false });

      if (disposed)
        return;

      detachMidi = attachMidiInputs(access, midiRouter, count => midiCount = count, cause => localError = `MIDI: ${message(cause)}`);
      midiEnabled = true;
    } catch (cause) {
      if (!disposed)
        localError = `MIDI: ${message(cause)}`;
    } finally {
      if (!disposed)
        midiConnecting = false;
    }
  }

  async function review() {
    if (!engine || opening || recordBusy || recordPending || reviewing || reviewStarting || !preparedTake?.notes.length)
      return;

    const request = ++operation;
    releaseAll();
    voice?.close();
    voice = undefined;
    reviewing = true;
    reviewStarting = true;
    localError = '';

    try {
      const playback = reviewBacking && hasArrangementPosition
        ? accompaniedReview(project, listening, track, preparedTake, timelineMarker)
        : reviewProject(project, track, preparedTake, timelineMarker);
      const started = await engine.play(playback, () => {
        if (disposed || request !== operation)
          return;

        reviewing = false;
        void prepareVoice();
      }, { loop: false, metronome: false });

      if (!started && request === operation)
        reviewing = false;
    } catch (cause) {
      if (!disposed && request === operation) {
        reviewing = false;
        localError = message(cause);
      }
    } finally {
      reviewStarting = false;

      // A cancellation can occur while transport is allocating channels.
      // Reopen the live voice only after that preparation has settled.
      if (!disposed && !reviewing && !voice && !localError)
        void prepareVoice();
    }
  }

  function stopReview() {
    operation++;
    engine?.stop();
    reviewing = false;
    void prepareVoice();
  }

  function keep() {
    if (recordBusy || recordPending || reviewing || reviewStarting || !preparedTake?.notes.length)
      return;

    if (!onKeep(preparedTake, marker)) {
      localError = 'The take could not be inserted. Existing notes and project limits still take priority.';
      return;
    }

    take = undefined;
    dialog.close();
  }

  function close() {
    if ((recordBusy || recordPending || take?.notes.length) && !window.confirm('Leave Realistic mode and discard this unaccepted take?'))
      return;

    dialog.close();
  }

  function cancel(event: Event) {
    event.preventDefault();
    close();
  }

  $effect(() => {
    if (!recordBusy && !recordPending && !take?.notes.length)
      return;

    const protect = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };

    window.addEventListener('beforeunload', protect);
    return () => window.removeEventListener('beforeunload', protect);
  });

  // The host can retire a failed audio graph while this dialog remains
  // open. Retain the take and its overdubs, discard the closed voice.
  $effect(()=>{
    if(engine)return;
    untrack(()=>{
      if(!voice && !reviewing && !recordBusy)return;
      stopRecording();
      releaseAll();
      operation++;
      voice?.close();
      voice=undefined;
      reviewing=reviewStarting=opening=recordPending=false;
    });
  });

  function visibilityChanged() {
    if (document.hidden) {
      if (recordBusy)
        stopRecording();

      releaseAll();
    }
  }

  onMount(() => {
    dialog.showModal();
    mode = listeningMode;

    if (engine)
      void prepareVoice();

    timer = window.setInterval(() => {
      if (!capture || !voice)
        return;

      const now = voice.now();
      countdown = Math.max(0, capture.startClock - now);
      elapsed = Math.max(0, now - capture.startClock);

      if (capture.tickAt(now) >= capture.limit)
        stopRecording();
    }, 25);
    document.addEventListener('visibilitychange', visibilityChanged);
  });

  onDestroy(() => {
    disposed = true;
    operation++;
    window.clearInterval(timer);
    document.removeEventListener('visibilitychange', visibilityChanged);
    detachMidi?.();
    releaseAll();
    voice?.close();

    if (reviewing || reviewStarting || opening || recordBusy || recordPending)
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
      <button class="primary" disabled={opening || reviewStarting || !canEnable} onclick={() => void prepareVoice()}>{opening ? 'Preparing…' : 'Enable instrument'}</button>
    {:else if recordBusy}
      <button class="record active" onclick={stopRecording}>{#if arming || countdown > 0}Cancel{:else}<ActionIcon name="stop" /> Finish recording{/if}</button>
    {:else}
      <button class="record" disabled={!ready || limit <= 0} onclick={() => void record()}><ActionIcon name="voice" /> Record</button>
    {/if}
    <span class="performance-clock">{arming ? '…' : countdown > 0 ? `−${Math.min(countIn ? countInSeconds : countdown, countdown).toFixed(1)}s` : formatDuration(capture ? elapsed : recordedSeconds)}</span>
    <label>Velocity <input type="number" min="1" max="127" value={velocity} disabled={reviewing}
      onchange={(event) => velocity = readInteger(event.currentTarget, 100)} /></label>
    <button class:engaged={midiEnabled} aria-pressed={midiEnabled} disabled={midiConnecting || recordBusy || reviewing} title="Connect MIDI input: notes, sustain, pitch wheel, expression and modulation"
      onclick={() => void connectMidi()}>{midiConnecting ? 'MIDI…' : midiEnabled ? `MIDI · ${midiCount}` : 'Connect MIDI'}</button>
    <small>Insert at source bar {measureAt(project, marker).bar + 1} · {formatNumber(localBpm)} BPM at recording start</small>
  </div>

  <div class="record-options" role="group" aria-label="Recording options">
    <label><input type="checkbox" bind:checked={backing} disabled={!hasArrangementPosition || recordBusy || reviewing} /> Backing</label>
    <select aria-label="Backing listening mode" bind:value={mode} disabled={!hasArrangementPosition || recordBusy || reviewing || (!backing && !reviewBacking)}>
      <option value="track">Track</option>
      <option value="ghosts">Ghosts</option>
      <option value="all">All</option>
    </select>
    <label><input type="checkbox" bind:checked={countIn} disabled={recordBusy || reviewing} /> Count-in</label>
    <label title="Add another pass to the unaccepted take"><input type="checkbox" bind:checked={overdub} disabled={recordBusy || reviewing || !take?.notes.length} /> Overdub</label>
  </div>
  {#if !hasArrangementPosition}
    <p class="take-status">This source position is not placed in the arrangement.</p>
  {/if}
  <InstrumentSurface {track} {octave} {onOctaveChange} disabled={!ready} {velocity} {active} onPress={press} onRelease={release} onReleaseAll={releaseAll} />

  {#if recordBusy}
    <p class="take-status" role="status">{arming ? 'Preparing recording…' : countdown > 0 ? 'Count-in · recording starts after the last beat.' : 'Recording notes · finish when you are ready.'}</p>
  {:else if take}
    <section class="take-review" aria-label="Recorded performance">
      <div class="review-summary">
        <strong>Recorded take</strong>
        <span>{preparedTake?.notes.length ?? 0} notes · {preparedTake?.automation?.length ?? 0} control points · {formatDuration(recordedSeconds)}</span>
      </div>
      <label>Quantize
        <select bind:value={quantize} disabled={reviewing}>
          <option value={0}>Off</option>
          <option value={PPQ / 2}>1/8</option>
          <option value={PPQ / 4}>1/16</option>
          <option value={PPQ / 8}>1/32</option>
        </select>
      </label>
      <label><input type="checkbox" bind:checked={reviewBacking} disabled={!hasArrangementPosition || reviewing} /> With backing</label>
      {#if reviewing}
        <button onclick={stopReview}><ActionIcon name="stop" /> Stop review</button>
      {:else}
        <button disabled={opening || reviewStarting || recordPending || !preparedTake?.notes.length || !engine} onclick={() => void review()}><ActionIcon name="play" /> Listen</button>
      {/if}
      <button disabled={reviewing} onclick={() => { take = undefined; overdub = false; }}>Discard</button>
      <button class="primary" disabled={reviewing || reviewStarting || !preparedTake?.notes.length} onclick={keep}>Keep recording</button>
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
  .record-options { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 14px; padding: 0 2px; font-size: 13px; }
  .record-options label { display: inline-flex; align-items: center; gap: 5px; }
  .performance-toolbar, .take-review { background: #252525; border: 1px solid #383838; padding: 9px; border-radius: 3px; }
  .performance-toolbar label, .take-review label { display: flex; align-items: center; gap: 6px; font-size: 13px; }
  .performance-toolbar input { width: 64px; }
  .performance-clock { font-variant-numeric: tabular-nums; min-width: 65px; }
  .record { min-width: 144px; }
  .performance-toolbar button[aria-pressed=true] { background: var(--primary); border-color: var(--primary); color: var(--primary-text); }
  .record.active { background: #8c3535; color: white; border-color: #a44c4c; }
  .take-status, .performance-error { margin: 0; }
  .performance-error { color: #e9b0a9; }
  .review-summary { display: flex; flex-direction: column; flex: 1 1 110px; gap: 3px; }
  @media (pointer: coarse) {
    .performance-board { max-width: calc(100vw - 12px - 2 * max(env(safe-area-inset-left, 0px), env(safe-area-inset-right, 0px))); max-height: calc(100dvh - 12px - 2 * max(env(safe-area-inset-top, 0px), env(safe-area-inset-bottom, 0px))); }
    .performance-toolbar button,.take-review button,.performance-heading button,.record-options select { min-height: 44px; }
    .performance-toolbar input:not([type=checkbox]), .record-options select, .take-review select { font-size: 16px; }
  }
  @media (max-width: 600px) { .performance-board { width: calc(100vw - 12px); max-height: calc(100dvh - 12px); padding: 8px; gap: 8px; } .performance-toolbar button,.take-review button,.performance-heading button { min-height: 44px; } .performance-heading h2 { font-size: 17px; } .performance-toolbar small { flex-basis: 100%; } }
</style>
