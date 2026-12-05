<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import type { AudioEngine } from '../audio/engine';
  import type { OutputMonitor } from '../audio/monitor';
  import type { SoundSettings, Track } from '../core/project';
  import SoundPanel from './SoundPanel.svelte';
  import SoundAnalyzer from './SoundAnalyzer.svelte';

  let { name, trackId, track, settings, engine, playing, disabled, repetitionDisabled, canEnable,
    notice, onEnable, onAudition, onPlay, onStop, onChange, onPreview, onClose }: {
    name: string;
    trackId: string;
    track: Track;
    settings: SoundSettings;
    engine?: AudioEngine;
    playing: boolean;
    disabled: boolean;
    repetitionDisabled: boolean;
    canEnable: boolean;
    notice: string;
    onEnable: () => void;
    onAudition: () => void;
    onPlay: () => void;
    onStop: () => void;
    onChange: (settings: SoundSettings) => void;
    onPreview: (settings: SoundSettings) => void;
    onClose: () => void;
  } = $props();

  const textureUrl = `${import.meta.env.BASE_URL}textures/soundboard-wood.webp`;

  let dialog!: HTMLDialogElement;
  let closeButton!: HTMLButtonElement;
  let monitor = $state.raw<OutputMonitor | undefined>(undefined);
  let monitorStatus = $state('');
  let backdropPress = false;

  onMount(() => {
    dialog.showModal();
    closeButton.focus();
  });

  $effect(() => {
    const audio = engine;

    if (!audio)
      return;

    const id = trackId;
    const selected = untrack(() => track);

    if (selected.id !== id)
      return;

    // Sound adjustments update the existing monitor, not its SoundFont.
    try {
      const connection = audio.openMonitor(selected, status => monitorStatus = status);
      monitor = connection;

      return () => {
        connection.close();
        monitor = undefined;
        monitorStatus = '';
      };
    } catch (error) {
      monitorStatus = error instanceof Error ? error.message : String(error);
    }
  });

  function pointerDown(event: PointerEvent) {
    backdropPress = event.target === dialog;
  }

  function backdropClick(event: MouseEvent) {
    if (backdropPress && event.target === dialog)
      dialog.close();

    backdropPress = false;
  }
</script>

<dialog class="soundboard" aria-labelledby="soundboard-title" bind:this={dialog} onclose={onClose}
  onpointerdown={pointerDown} onpointercancel={() => backdropPress = false} onclick={backdropClick}>
  <div class="soundboard-frame" style:--wood-image={`url("${textureUrl}")`}>
    <div class="soundboard-face">
      <header class="board-header">
        <div class="board-title">
          <h2 id="soundboard-title">Soundboard</h2>
          <span>{name}</span>
        </div>
        <div class="board-grille" aria-hidden="true"></div>
        <button class="board-close" bind:this={closeButton} aria-label="Close Soundboard" title="Close (Esc)" onclick={() => dialog.close()}>×</button>
      </header>

      <SoundPanel {settings} {disabled} {repetitionDisabled} {onPreview} {onChange} />
      <SoundAnalyzer {monitor} status={monitorStatus} />

      <div class="board-transport">
        {#if engine}
          <button disabled={disabled || playing || Boolean(monitorStatus)} onclick={onAudition}>Audition note</button>
          <button class="primary board-play" class:transport-running={playing} disabled={disabled} onclick={onPlay}>{playing ? 'Ⅱ Pause song' : '▶ Play song'}</button>
          <button disabled={disabled} onclick={onStop}>■ Stop</button>
        {:else}
          <button class="primary" disabled={!canEnable} onclick={onEnable}>Enable audio</button>
        {/if}
        <small>Drag knobs up/down · Shift for fine adjustment · Arrow keys for precise values</small>
      </div>
      {#if notice}<p class="board-notice" role="status">{notice}</p>{/if}
    </div>
  </div>
</dialog>

<style>
  .soundboard {
    width: min(940px, calc(100vw - 32px));
    max-height: calc(100dvh - 32px);
    margin: auto;
    border: 0;
    border-radius: 6px;
    padding: 0;
    background: transparent;
    color: #f9f9f9;
    color-scheme: dark;
    box-shadow: 0 24px 80px #0009;
    overflow: auto;
    overscroll-behavior: contain;
    --text: #f9f9f9;
    --muted: #bcbcbc;
    --control: #2b2b2b;
    --control-line: #494949;
    --hover: #3a3a3a;
    --focus: #e0e0e0;
    --accent: #c4c4c4;
  }
  .soundboard::backdrop { background: #000b; }
  .soundboard-frame {
    background-color: #7d6040;
    background-image: linear-gradient(#0003, #0003), var(--wood-image);
    background-position: center;
    background-size: cover;
    padding: 10px 15px;
    border-radius: 6px;
  }
  .soundboard-face {
    background: #191919;
    border: 1px solid #333;
    border-radius: 3px;
    display: flex;
    flex-direction: column;
    gap: 7px;
    padding: 10px;
    box-shadow: 0 4px 10px #0008;
  }
  .board-header { display: flex; align-items: center; gap: 16px; padding: 8px 4px 12px; }
  .board-title { flex: 1; min-width: 0; }
  .board-title h2 { font-size: 20px; margin: 0 0 4px; }
  .board-title span { display: block; color: #ccc; font-size: 13px; overflow-wrap: anywhere; }
  .board-grille { flex: 1.4; max-width: 300px; height: 36px; background: radial-gradient(circle, #0b0b0b 1.6px, #383838 1.8px, transparent 2.2px) 0 0 / 9px 9px; }
  .board-close { font-size: 24px; width: 38px; height: 38px; padding: 0; flex: none; }
  .board-transport { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding-top: 3px; }
  .board-play { min-width: 116px; }
  .board-transport small { flex: 1; text-align: right; line-height: 1.5; }
  .board-notice { margin: 0; color: #f0b2aa; font-size: 13px; }
  @media (max-width: 560px) {
    .soundboard { width: calc(100vw - 12px); max-height: calc(100dvh - 12px); }
    .soundboard-frame { padding: 6px; }
    .soundboard-face { padding: 7px; }
    .board-grille { display: none; }
    .board-transport small { flex-basis: 100%; text-align: left; }
    .board-transport button { min-height: 40px; }
  }
</style>
