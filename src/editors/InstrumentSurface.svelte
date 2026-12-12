<script lang="ts">
  import { drumPads, performanceKind, playingKeys, playingStrings, type PlayedPitch } from '../core/performance';
  import { noteName, rowsFor } from '../core/instruments';
  import type { Track } from '../core/project';

  let { track, octave = 4, onOctaveChange = () => {}, disabled, velocity, active, onPress, onRelease, onReleaseAll }: {
    track: Track;
    octave?: number;
    onOctaveChange?: (octave: number) => void;
    disabled: boolean;
    velocity: number;
    active: readonly string[];
    onPress: (input: string, surface: string, pitch: PlayedPitch) => void;
    onRelease: (input: string) => void;
    onReleaseAll: () => void;
  } = $props();

  let fretPage = $state(0);
  let drumPage = $state(0);
  let family = $derived(performanceKind(track));
  let keys = $derived(playingKeys(octave));
  let strings = $derived(playingStrings(track));
  let pads = $derived(drumPads(track, drumPage));
  let drumPages = $derived(Math.ceil(rowsFor(track.instrument, track.notes).length / 12));
  let isStrings = $derived(family === 'tablature' || family === 'strings');
  let frets = $derived(Array.from({ length: fretPage === 2 ? 1 : 12 }, (_, index) => fretPage * 12 + index));

  const keyboardPresses = new Map<string, string>();

  function play(input: string, surface: string, key: number, string?: number) {
    if (disabled || key < 0 || key > 127)
      return;

    onPress(input, surface, {
      key,
      velocity,
      ...(string === undefined ? {} : { fingering: { string } })
    });
  }

  function pointerDown(event: PointerEvent, surface: string, key: number, string?: number) {
    if (disabled || event.button !== 0)
      return;

    event.preventDefault();
    event.currentTarget && (event.currentTarget as HTMLButtonElement).setPointerCapture(event.pointerId);
    play(`pointer:${event.pointerId}`, surface, key, string);
  }

  function releasePointer(event: PointerEvent) {
    onRelease(`pointer:${event.pointerId}`);
  }

  function focusedDown(event: KeyboardEvent, surface: string, key: number, string?: number) {
    if (event.key !== ' ' && event.key !== 'Enter')
      return;

    event.preventDefault();

    if (!event.repeat)
      play(`focused:${surface}:${event.code}`, surface, key, string);
  }

  function focusedUp(event: KeyboardEvent, surface: string) {
    if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault();
      onRelease(`focused:${surface}:${event.code}`);
    }
  }

  function keydown(event: KeyboardEvent) {
    if (disabled || event.defaultPrevented || event.repeat || event.ctrlKey || event.metaKey || event.altKey || isStrings)
      return;

    const target = event.target instanceof Element ? event.target : null;

    if (target?.closest('input, textarea, select, [contenteditable=true]'))
      return;

    const item = (family === 'percussion' ? pads : keys).find(candidate => candidate.code === event.code);

    if (!item)
      return;

    event.preventDefault();
    const input = `keyboard:${event.code}`;
    keyboardPresses.set(event.code, input);
    play(input, `pitch:${item.key}`, item.key);
  }

  function keyup(event: KeyboardEvent) {
    const input = keyboardPresses.get(event.code);

    if (!input)
      return;

    keyboardPresses.delete(event.code);
    onRelease(input);
  }

  function releaseAll() {
    keyboardPresses.clear();
    onReleaseAll();
  }

  function changeOctave(delta: number) {
    releaseAll();
    onOctaveChange(Math.max(0, Math.min(7, octave + delta)));
  }

  function codeLabel(code?: string): string {
    return code === 'Semicolon' ? ';' : code === 'Quote' ? "'" : code?.replace('Key', '') ?? '';
  }
</script>

<svelte:window onkeydown={keydown} onkeyup={keyup} onblur={releaseAll} />

{#snippet playKey(surface: string, key: number, label: string, className: string, code?: string, string?: number, position?: number)}
  <button type="button" class={className} class:sounding={active.includes(surface)}
    style:--position={position ?? 0} aria-label={label} title={code ? `${label} (${codeLabel(code)})` : label}
    disabled={disabled || key > 127}
    onpointerdown={(event) => pointerDown(event, surface, key, string)}
    onpointerup={releasePointer} onpointercancel={releasePointer} onlostpointercapture={releasePointer}
    onkeydown={(event) => focusedDown(event, surface, key, string)}
    onkeyup={(event) => focusedUp(event, surface)}
    onblur={() => { onRelease(`focused:${surface}:Space`); onRelease(`focused:${surface}:Enter`); }}>
    <span>{label}</span>
    {#if code}<small>{codeLabel(code)}</small>{/if}
  </button>
{/snippet}

<div class="instrument-surface" class:unavailable={disabled}>
  {#if family === 'percussion'}
    <div class="surface-toolbar">
      <span>{track.instrument.bankId ? 'Percussion pads' : 'Drum kit'}</span>
      <div class="segmented-controls">
        <button disabled={drumPage === 0} onclick={() => { releaseAll(); drumPage--; }} aria-label="Previous drum bank">‹</button>
        <span>Bank {drumPage + 1} / {drumPages}</span>
        <button disabled={drumPage + 1 >= drumPages} onclick={() => { releaseAll(); drumPage++; }} aria-label="Next drum bank">›</button>
      </div>
    </div>
    <div class="drum-kit" class:extra-pads={drumPage > 0 || Boolean(track.instrument.bankId)}>
      {#each pads as pad (pad.key)}
        {@render playKey(`pitch:${pad.key}`, pad.key, pad.label, `kit-pad ${pad.kind}`, pad.code)}
      {/each}
    </div>
  {:else if isStrings}
    <div class="surface-toolbar">
      <span>{family === 'strings' ? 'Fingerboard · semitone guides' : 'Fretboard · tap to pluck'}</span>
      <div class="segmented-controls">
        <button disabled={fretPage === 0} onclick={() => { releaseAll(); fretPage--; }} aria-label="Lower positions">‹</button>
        <span>{frets[0]}–{frets.at(-1)}</span>
        <button disabled={fretPage === 2} onclick={() => { releaseAll(); fretPage++; }} aria-label="Higher positions">›</button>
      </div>
    </div>
    <div class="fingerboard" class:bowed={family === 'strings'} style:--positions={frets.length}>
      <div class="fret-header"><span>String</span>{#each frets as fret}<span>{fret}</span>{/each}</div>
      {#each strings as open, string}
        <div class="string-row" style:--thickness={`${1 + string * .26}px`}>
          <span class="string-label">{noteName(open)}</span>
          {#each frets as fret}
            {@render playKey(`string:${string}:${fret}`, open + fret, noteName(open + fret), 'string-position', undefined, string)}
          {/each}
        </div>
      {/each}
    </div>
    <small class="surface-hint">{family === 'strings' ? 'Hold a position to sustain a note. The guides are not physical frets.' : 'Tap or hold a position on each string. Play several strings together for chords.'}</small>
  {:else}
    <div class="surface-toolbar">
      <span>{family === 'mallet' ? 'Mallet bars' : family === 'melodic' ? 'Chromatic playing keyboard' : 'Keyboard'}</span>
      <div class="segmented-controls">
        <button disabled={octave === 0} onclick={() => changeOctave(-1)} aria-label="Lower octave">‹</button>
        <span>C{octave} – B{octave + 1}</span>
        <button disabled={octave === 7} onclick={() => changeOctave(1)} aria-label="Higher octave">›</button>
      </div>
    </div>
    <div class="playing-keyboard" class:mallet-board={family === 'mallet'}>
      {#each keys.filter(key => !key.black) as key (key.key)}
        {@render playKey(`pitch:${key.key}`, key.key, key.label, 'white-key', key.code, undefined, key.position)}
      {/each}
      {#each keys.filter(key => key.black) as key (key.key)}
        {@render playKey(`pitch:${key.key}`, key.key, key.label, 'black-key', key.code, undefined, key.position)}
      {/each}
    </div>
    <small class="surface-hint">Play with mouse, multiple fingers or the labeled computer keys. Hold keys to sustain their notes.</small>
  {/if}
</div>

<style>
  .instrument-surface { display: flex; flex-direction: column; gap: 12px; min-width: 0; padding: 14px; background: #101010; border: 1px solid #373737; border-radius: 4px; }
  .surface-toolbar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; color: #c8c8c8; font-size: 13px; }
  .surface-toolbar .segmented-controls { display: flex; align-items: center; gap: 8px; font-variant-numeric: tabular-nums; }
  .surface-toolbar button { min-width: 36px; }
  .surface-hint { color: #bcbcbc; font-size: 12px; line-height: 1.5; }
  .playing-keyboard { position: relative; display: grid; grid-template-columns: repeat(14, minmax(0, 1fr)); gap: 2px; height: clamp(150px, 36vh, 300px); border-top: 6px solid #252525; background: #070707; }
  .playing-keyboard button, .fingerboard button, .drum-kit button { touch-action: none; user-select: none; -webkit-user-select: none; -webkit-touch-callout: none; }
  .playing-keyboard button { display: flex; flex-direction: column; justify-content: flex-end; align-items: center; gap: 3px; padding: 6px 0; min-width: 0; font-size: clamp(9px, 1.3vw, 13px); }
  .playing-keyboard small, .drum-kit small { display: block; font-size: 10px; opacity: .8; }
  .white-key { background: linear-gradient(90deg, #d6d3cd, #f3f1e9 20%, #e0ddd4); color: #222; border: 1px solid #aaa69d; border-bottom: 5px solid #99968e; border-radius: 0 0 5px 5px; }
  .black-key { position: absolute; z-index: 1; left: calc((var(--position) + .5) * 100% / 14 - 2.25%); top: 0; width: 4.5%; height: 61%; border: 1px solid #3b3b3b; border-bottom: 6px solid #080808; border-radius: 0 0 4px 4px; background: linear-gradient(90deg, #191919, #353535 25%, #222); box-shadow: 0 4px 5px #0009; color: #eee; }
  .playing-keyboard .white-key.sounding, .playing-keyboard .black-key.sounding { background: #9989dd; color: #181818; border-color: #bdb1f5; }
  .mallet-board { background: #211b17; border-top: 0; gap: 4px; padding: 5px 0; }
  .mallet-board .white-key { height: calc(100% - var(--position) * 2.4%); border: 1px solid #9a7958; border-radius: 3px; background: linear-gradient(90deg, #806044, #bd9569 35%, #906a48); color: #fff; }
  .mallet-board .black-key { height: calc(56% - var(--position) * 1.2%); border-radius: 3px; border: 1px solid #6c6259; background: linear-gradient(90deg, #514b45, #9b938a 40%, #645d55); }
  .fingerboard { border: 1px solid #6b5340; border-radius: 4px; overflow: hidden; background: linear-gradient(90deg, #473529, #65503b 35%, #473529); }
  .fret-header, .string-row { display: grid; grid-template-columns: 39px repeat(var(--positions), minmax(0, 1fr)); align-items: stretch; }
  .fret-header { background: #24211e; color: #ddd; font-size: 11px; text-align: center; padding-block: 6px; }
  .string-row { position: relative; isolation: isolate; min-height: clamp(36px, 7vh, 60px); }
  .string-row::before { content: ''; height: var(--thickness); background: #d3cec3; position: absolute; left: 39px; right: 0; top: 50%; z-index: -1; box-shadow: 0 1px 2px #000; }
  .string-label { align-self: stretch; display: flex; align-items: center; justify-content: center; background: #24211e; color: #eee; font-size: 12px; border-right: 3px solid #c5bdb0; }
  .string-position { position: relative; min-width: 0; padding: 0; border: 0; border-right: 1px solid #bfb8ab8c; border-radius: 0; color: #f9f9f9; background: transparent; box-shadow: none; font-size: 10px; text-shadow: 0 1px 3px #000; }
  .string-position span { display: block; background: #30261fbb; padding: 3px 0; }
  .bowed .string-position { border-right: 1px dashed #c5bdb04f; }
  .bowed .string-label { border-right-width: 1px; }
  .string-position.sounding { background: #a998dfcc; color: #171717; text-shadow: none; }
  .string-position.sounding span { background: transparent; }
  .drum-kit { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: clamp(5px, 1.4vw, 16px); max-width: 740px; width: 100%; margin: auto; }
  .kit-pad { display: flex; flex-direction: column; justify-content: center; align-items: center; gap: 4px; width: 100%; aspect-ratio: 1.25; min-width: 0; border-radius: 50%; border: 4px double #888; background: radial-gradient(circle, #454545, #252525); color: #f9f9f9; box-shadow: 0 5px 6px #0008; font-size: clamp(10px, 1.5vw, 14px); padding: 4px; white-space: normal; }
  .kit-pad.cymbal { border-color: #b0a081; background: radial-gradient(circle, #b2a081, #78674c 60%, #9d8b6b); color: #151515; }
  .extra-pads .kit-pad { border-radius: 5px; border: 1px solid #777; aspect-ratio: 1.6; }
  .kit-pad.sounding { background: #9989dd; color: #161616; border-color: #cec1ff; }
  .instrument-surface.unavailable :is(.playing-keyboard,.fingerboard,.drum-kit) { opacity: .55; }
  @media (max-width: 600px) { .instrument-surface { padding: 8px; gap: 8px; } .playing-keyboard { height: clamp(130px, 30vh, 240px); } .playing-keyboard small { display: none; } .fret-header,.string-row { grid-template-columns: 27px repeat(var(--positions), minmax(0, 1fr)); } .string-row::before { left: 27px; } .string-position, .string-label { font-size: 9px; } .kit-pad small { display: none; } }
  @media (max-height: 500px) and (orientation: landscape) { .kit-pad { aspect-ratio: 2; border-radius: 10px; } .playing-keyboard { height: 132px; } .string-row { min-height: 29px; } }
</style>
