<script lang="ts">
  import { formatZoom } from '../ui/numbers';
  import { MIN_EDITOR_ZOOM, MIN_ARRANGEMENT_ZOOM, MIN_SCORE_ZOOM, MAX_ZOOM } from '../core/timeline';
  import { DEFAULT_PREFERENCES, type Preferences, type Theme } from '../core/preferences';

  let { preferences, onChange, metronome = false, metronomeDisabled = false, onMetronome, onAbout, onHealth, onPanic, panicDisabled = false }: {
    preferences: Preferences;
    metronome?: boolean;
    metronomeDisabled?: boolean;
    onMetronome?: (value: boolean) => void;
    onAbout?: () => void;
    onHealth?: () => void;
    onPanic?: () => void;
    panicDisabled?: boolean;
    onChange: (preferences: Preferences) => void;
  } = $props();
</script>

<details class="view-menu" name="toolbar-menu">
  <summary>View</summary>
  <div class="view-options">
    {#if onMetronome}
      <label class="check">
        <input type="checkbox" checked={metronome} disabled={metronomeDisabled}
          onchange={(event) => onMetronome?.(event.currentTarget.checked)} />
        Metronome
      </label>
      <small>Audible beat reference during playback; not written into the music or exported.</small>
    {/if}
    <label>
      Theme
      <select value={preferences.theme}
        onchange={(event) => onChange({ ...preferences, theme: event.currentTarget.value as Theme })}>
        <option value="dark">Dark</option>
        <option value="light">Light</option>
        <option value="system">System</option>
      </select>
    </label>

    <label>
      Simplified zoom · {formatZoom(preferences.zoom)}
      <input type="range" min={MIN_EDITOR_ZOOM} max={MAX_ZOOM} step="10" value={preferences.zoom}
        oninput={(event) => onChange({ ...preferences, zoom: Number(event.currentTarget.value) })} />
    </label>

    <label>
      Scoresheet zoom · {formatZoom(preferences.scoreZoom)} (100% fits page)
      <input type="range" min={MIN_SCORE_ZOOM} max={MAX_ZOOM} step="5" value={preferences.scoreZoom}
        oninput={(event) => onChange({ ...preferences, scoreZoom: Number(event.currentTarget.value) })} />
    </label>

    <label>
      Arrangement zoom · {formatZoom(preferences.arrangementZoom)}
      <input type="range" min={MIN_ARRANGEMENT_ZOOM} max={MAX_ZOOM} step="5"
        value={preferences.arrangementZoom}
        oninput={(event) => onChange({ ...preferences, arrangementZoom: Number(event.currentTarget.value) })} />
    </label>

    <button onclick={() => onChange({ ...DEFAULT_PREFERENCES })}>Reset view</button>
    {#if onHealth}<button aria-haspopup="dialog" onclick={onHealth}>Audio Health</button>{/if}
    {#if onPanic}<button disabled={panicDisabled} onclick={onPanic} title="Immediately silence audio without moving the marker">Panic · Silence audio</button>{/if}
    {#if onAbout}<button aria-haspopup="dialog" onclick={onAbout}>About Schreger</button>{/if}
  </div>
</details>
