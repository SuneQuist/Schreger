<script lang="ts">
  import { audioLease, watchProcessor, retireProcessor, audioDeadline } from '../audio/audio-readiness';
  let releaseSession:(()=>void)|undefined;
  let releasePlayer:(()=>void)|undefined;
  function endPlayback(){releasePlayer?.();releasePlayer=undefined;}
  import ActionIcon from './ActionIcon.svelte';
  import { onMount } from 'svelte';
  import { MAX_VOICE_SECONDS, voiceTime, voiceWav, type VoiceTake } from '../audio/voice';
  import type { AudioEngine } from '../audio/engine';
  import { songTicks, type Project } from '../core/project';
  import { TempoMap } from '../core/tempo';
  import { formatDuration } from '../core/duration';
  import { downloadFile } from '../export/download';

  let { engine, project, position, take, onTake, onAdd, onClose, enable, loading, audioError }: {
    engine?: AudioEngine; project: Project; position: number; take?: VoiceTake;
    onAdd: (take: VoiceTake) => Promise<void>;
    onTake: (value?: VoiceTake) => void; onClose: () => void;
    enable: () => Promise<void>; loading: boolean; audioError: string;
  } = $props();

  let dialog: HTMLDialogElement;
  let fileInput = $state<HTMLInputElement>();
  let player = $state<HTMLAudioElement>();
  let backing = $state(true);
  let phase = $state<'idle' | 'arming' | 'recording' | 'stopping' | 'reading' | 'adding'>('idle');
  let error = $state('');
  let elapsed = $state(0);
  let peak = $state(0);
  let url = $state('');
  let marker = $derived(position >= songTicks(project) ? 0 : Math.round(position));
  let tempo = $derived(new TempoMap(project));
  let buffer = $derived(take?.buffer);
  let startTime = $derived(take ? voiceTime(project, take) : 0);
  let busy = $derived(phase !== 'idle');
  let generation = 0;
  let stream: MediaStream | undefined;
  let source: MediaStreamAudioSourceNode | undefined;
  let input: AudioWorkletNode | undefined;
  let accompaniment = false;
  let timer: number | undefined;
  let stopTimer: number | undefined;
  let parts: Float32Array[] = [];
  let frames = 0;

  $effect(() => {
    if (!buffer) { url = ''; return; }
    const local = URL.createObjectURL(voiceWav(buffer));
    url = local;
    return () => URL.revokeObjectURL(local);
  });

  function releaseMic() {
    stream?.getTracks().forEach(track => track.stop());
    stream = undefined;
    releaseSession?.();releaseSession=undefined;
    if (accompaniment) engine?.stop();
    accompaniment = false;
  }

  function cleanup() {
    generation++;
    endPlayback();player?.pause();
    window.clearTimeout(timer);
    window.clearTimeout(stopTimer);
    releaseMic();
    source?.disconnect();
    source = undefined;
    if (input) {
      retireProcessor(input);
      input.onprocessorerror=null;
      input.port.close();
      input.disconnect();
      input = undefined;
    }
    parts = [];
    frames = peak = 0;
    phase = 'idle';
  }

  onMount(() => {
    dialog.showModal();
    window.addEventListener('pagehide', cleanup);
    return () => {
      window.removeEventListener('pagehide', cleanup);
      cleanup();
    };
  });

  function stop() {
    if (phase !== 'recording') return;
    phase = 'stopping';
    input?.port.postMessage({ stop: true });
    releaseMic();
    stopTimer = window.setTimeout(() => {
      error = 'Audio stopped responding. The previous take is unchanged.';
      cleanup();
    }, 2500);
  }

  function close() {
    if (phase === 'recording') { stop(); return; }
    if (phase === 'stopping' || phase === 'adding') return;
    cleanup();
    onClose();
  }

  function keep(data: AudioBuffer) {
    onTake({ buffer: data, tick: marker, volume: 100, offsetMs: 0, enabled: false });
  }

  function replaceOK() {
    return !take || window.confirm('Replace this take after a successful recording or import? Download its WAV first if you want to keep it.');
  }

  async function record() {
    if (!engine || busy || !replaceOK()) return;
    error = '';
    elapsed = 0;
    player?.pause();
    phase = 'arming';
    const id = ++generation;
    const context = engine.voiceContext;
    try {
      if (!navigator.mediaDevices?.getUserMedia)
        throw Error('Microphone access requires HTTPS or localhost and a supported browser.');
      releaseSession=audioLease(true);
      await engine.activate();
      if (id !== generation) return;
      const request = navigator.mediaDevices.getUserMedia({ audio: {
        channelCount: 1, autoGainControl: false, echoCancellation: false, noiseSuppression: false
      }});
      void request.then(late=>{if(id!==generation)late.getTracks().forEach(track=>track.stop());},()=>{});
      const mic=await audioDeadline(request,'Microphone permission',60000);
      if (id !== generation) { mic.getTracks().forEach(track => track.stop()); return; }
      stream = mic;
      mic.getAudioTracks()[0].onended = () => {
        if (id !== generation) return;
        error = 'The microphone disconnected.';
        if (phase === 'recording') stop();
        else cleanup();
      };
      source = context.createMediaStreamSource(mic);
      input = new AudioWorkletNode(context, 'schreger-voice-input', {
        channelCount: 1, channelCountMode: 'explicit', outputChannelCount: [1]
      });
      watchProcessor(input,'Microphone input');
      // This worklet emits silence to the speakers, so there is no live mic feedback.
      source.connect(input).connect(context.destination);
      input.onprocessorerror = () => {
        if (id !== generation) return;
        error = 'Microphone processing failed. Try another take.';
        cleanup();
      };
      input.port.onmessage = ({ data }) => {
        if (id !== generation) return;
        if (data.block) {
          parts.push(data.block);
          frames += data.block.length;
          peak = data.peak;
          elapsed = frames / context.sampleRate;
        }
        if (data.done) {
          try {
            if (frames < context.sampleRate * .05) throw Error('Take too short. Try again.');
            const output = context.createBuffer(1, frames, context.sampleRate);
            let at = 0;
            const channel = output.getChannelData(0);
            for (const part of parts) { channel.set(part, at); at += part.length; }
            keep(output);
          } catch (cause) { error = String(cause); }
          finally { cleanup(); }
        }
      };
      const start = (time: number, duration: number) => {
        if (id !== generation) return;
        const seconds = Math.min(MAX_VOICE_SECONDS, duration);
        input?.port.postMessage({ firstFrame: Math.round(time * context.sampleRate),
          frames: Math.max(1, Math.round(seconds * context.sampleRate)) });
        phase = 'recording';
        timer = window.setTimeout(stop, seconds * 1000 + 500);
      };
      if (backing) {
        accompaniment = true;
        const started = await engine.play(project, stop, {
          loop: false, metronome: false, startTick: marker, allowSilence: true
        }, (time, duration) => start(time, Math.min(duration, tempo.duration - tempo.secondsAt(marker))));
        if (!started && id === generation) throw Error('Could not start accompaniment.');
      } else start(context.currentTime + .06, MAX_VOICE_SECONDS);
    } catch (cause) {
      if (generation !== id) return;
      error = cause instanceof DOMException && cause.name === 'NotAllowedError'
        ? 'Microphone permission denied. Allow microphone access for this site and try again.'
        : cause instanceof Error ? cause.message : String(cause);
      cleanup();
    }
  }

  async function add() {
    if (!take || busy) return;
    player?.pause();
    phase = 'adding';
    error = '';
    try { await onAdd(take); }
    catch (cause) { error = cause instanceof Error ? cause.message : String(cause); }
    finally { phase = 'idle'; }
  }

  async function readTake(field: HTMLInputElement) {
    const file = field.files?.[0];
    field.value = '';
    if (!file || !engine || busy || !replaceOK()) return;
    const id = ++generation;
    phase = 'reading';
    error = '';
    player?.pause();
    try {
      if (file.size > 64 * 1024 * 1024) throw Error('Choose a WAV under 64 MiB.');
      const context = engine.voiceContext;
      const data = await context.decodeAudioData(await file.arrayBuffer());
      if (generation !== id) return;
      if (data.duration > MAX_VOICE_SECONDS) throw Error('Choose a take of five minutes or less.');
      const mono = context.createBuffer(1, data.length, data.sampleRate);
      const out = mono.getChannelData(0);
      for (let c = 0; c < data.numberOfChannels; c++) {
        const channel = data.getChannelData(c);
        for (let i = 0; i < channel.length; i++) out[i] += channel[i] / data.numberOfChannels;
      }
      keep(mono);
    } catch (cause) { if (id === generation) error = String(cause); }
    finally { if (generation === id) phase = 'idle'; }
  }
</script>

<dialog bind:this={dialog} class="voice-recorder" aria-labelledby="voice-title"
  oncancel={e => { e.preventDefault(); close(); }}>
  <header>
    <h2 id="voice-title">Voice recorder</h2>
    <button disabled={phase === 'stopping' || phase === 'adding'} onclick={close}>{phase === 'recording' ? 'Stop & keep' : 'Close'}</button>
  </header>
  <section>
    <div class="row"><strong>From {formatDuration(tempo.secondsAt(marker))}</strong>
      <span>{formatDuration(elapsed)} / 5:00</span>
    </div>
    <meter min="0" max="1" value={peak} aria-label="Microphone level"></meter>
    <label><input type="checkbox" bind:checked={backing} disabled={busy} /> Play arrangement while recording</label>
    <small>Use headphones for a clean vocal. With backing on, recording stops at the end of the arrangement.</small>
    <div class="row">
      {#if !engine}
        <button class="primary" disabled={loading} onclick={() => void enable()}>{loading ? 'Enabling…' : 'Enable audio'}</button>
      {:else if phase === 'recording' || phase === 'stopping'}
        <button class="record" disabled={phase === 'stopping'} aria-label="■ Stop recording" onclick={stop}><ActionIcon name="stop" /> Stop recording</button>
        <span role="status">{phase === 'stopping' ? 'Finishing…' : 'Recording'}</span>
      {:else if phase === 'adding'}
        <span role="status">Saving audio track…</span>
      {:else if busy}
        <span role="status">{phase === 'arming' ? 'Waiting for microphone…' : 'Opening WAV…'}</span>
        <button onclick={cleanup}>Cancel</button>
      {:else}
        <button class="record" aria-label="● Record voice" onclick={record}><ActionIcon name="record" /> Record voice</button>
        <button onclick={() => fileInput?.click()}>Open WAV</button>
        <input hidden type="file" accept=".wav,audio/wav" bind:this={fileInput} onchange={e => void readTake(e.currentTarget)} />
      {/if}
    </div>
    {#if error || (!engine && audioError)}<p role="alert">{error || audioError}</p>{/if}
  </section>
  {#if take && !busy}
    <section>
      <div class="row"><strong>Dry take · {formatDuration(take.buffer.duration)}</strong>
        <button onclick={() => take && onTake({ ...take, tick: marker })}>Move to marker</button>
      </div>
      <audio controls onplay={()=>releasePlayer??=audioLease()} onpause={endPlayback} onended={endPlayback} bind:this={player} src={url} aria-label="Preview dry take"></audio>
      <button class="primary" onclick={add}>Add to arrangement</button>
      <label><input type="checkbox" checked={take.enabled} onchange={e => take && onTake({ ...take, enabled: e.currentTarget.checked })} />
        Include in All playback and WAV mix</label>
      <label>Volume <input type="range" min="0" max="200" value={take.volume}
        oninput={e => take && onTake({ ...take, volume: e.currentTarget.valueAsNumber })} />{take.volume}%</label>
      <label>Timing <input type="range" min="-500" max="500" step="1" value={take.offsetMs}
        oninput={e => take && onTake({ ...take, offsetMs: e.currentTarget.valueAsNumber })} />{take.offsetMs} ms</label>
      <small>Starts at {formatDuration(Math.max(0, startTime))}. Negative timing brings the voice forward.
        {#if startTime < 0 || startTime + take.buffer.duration > tempo.duration}Only the portion inside the arrangement plays in the mix.{/if}</small>
      <div class="row">
        <button class="primary" onclick={() => take && downloadFile(voiceWav(take.buffer), 'Voice - ' + project.name, 'wav')}>Download voice WAV</button>
        <button onclick={() => { if (confirm('Discard this voice take?')) { onTake(); elapsed = 0; } }}>Discard</button>
      </div>
    </section>
  {/if}
  <small>Add the take to the arrangement to save it with the project. Until then, it stays in this tab. MIDI and MusicXML omit recorded audio.</small>
</dialog>

<style>
  .voice-recorder { color:var(--text); background:var(--panel); width:min(440px,94vw); max-height:90dvh; overflow:auto; padding:16px; border:1px solid var(--line); border-radius:8px; }
  header,.row,label { display:flex; flex-wrap:wrap; align-items:center; gap:8px; }
  header,.row { justify-content:space-between; }
  h2 { font-size:17px; margin:0; }
  section { display:grid; gap:12px; margin:14px 0; padding:14px; border-radius:6px; background:var(--toolbar); }
  audio,meter { width:100%; min-width:0; }
  meter { height:16px; }
  input[type=range] { flex:1; min-width:60px; }
  small { display:block; line-height:1.45; color:var(--muted); }
  .record { color:#fff; background:#904044; border-color:#ac5155; }
  p { margin:0; }
</style>
