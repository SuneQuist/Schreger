<script lang="ts">
  import ActionIcon from './ActionIcon.svelte';
  import { onMount, tick, untrack } from 'svelte';
  import type { AudioEngine } from '../audio/engine';
  import type { OutputMonitor } from '../audio/monitor';
  import { patchId, type ArrangementSection, type Project, type SoundSettings, type Track } from '../core/project';
  import { formatNumber } from '../ui/numbers';
  import SoundKnob from './SoundKnob.svelte';
  import { PPQ, DEFAULT_DRUM_CLARITY } from '../core/project';
  import { sectionSourceStart } from '../core/arrangement-render';
  import { attachTransportKeys } from '../ui/transport-keys';
  import ArticulationPanel from './ArticulationPanel.svelte';
  import type { Articulation, ArticulationSettings } from '../core/articulation';
  import RealismPicker from './RealismPicker.svelte';
  import type { PresetId } from '../core/realism-presets';
  import { FAMILIES, isFretted, type Family } from '../core/families';
  import { activeImpact, activeSustained, familyOf, isStruck } from '../core/modelling';
  import type { StruckSettings } from '../core/struck';
  import MusicianPanel from './MusicianPanel.svelte';
  import SpacePanel from './SpacePanel.svelte';
  import DrumMic from './DrumMic.svelte';
  import { usesSpace, type RecordingSpace } from '../core/space';
  import SustainedPanel from './SustainedPanel.svelte';
  import {isSustained, type Sustained} from '../core/sustained';
  import ReferencePanel from './ReferencePanel.svelte';
  import type { ReferenceRecording } from '../audio/reference';
  import ModelPanel from './ModelPanel.svelte';
  import ImpactPanel from './ImpactPanel.svelte';
  import VelocityTest from './VelocityTest.svelte';
  import PhysicalPanel from './PhysicalPanel.svelte';
  import ProcessingPanel from './ProcessingPanel.svelte';
  import type { MeterReading } from '../core/processing';
  import MasterPanel from './MasterPanel.svelte';
  import ExcitationPanel from './ExcitationPanel.svelte';
  import ContourPanel from './ContourPanel.svelte';
  import VariationPanel from './VariationPanel.svelte';
  import type { MixEffects, Feel } from '../core/mix';
  import type { Patch, Variation } from '../core/project';
  import PlaybackSound from './PlaybackSound.svelte';
  import type { PlaybackSound as ListeningSound } from '../audio/soundfont-comparison';
  import SoundfontComparison from './SoundfontComparison.svelte';
  import SoundPanel from './SoundPanel.svelte';
  import AutomationPanel from './AutomationPanel.svelte';
  import type { AutomationPoint } from '../core/automation';
  import SoundAnalyzer from './SoundAnalyzer.svelte';
  import SoundSearch from './SoundSearch.svelte';
  import { advancedPages, panelNames, type Page, type Stage, type SearchResult } from '../ui/sound-search';
  import { revealSetting } from '../ui/reveal-setting';

  let { score, playbackSound, onPlaybackSound, selection, onSpace, onPerformance, onDrumClarity, onDrumRoom, name, presets, initialKey, onSustained, onImpact, onFamily, onArticulation, initialArticulation, onPreset, onFeel, onVariation, onMaster, onEffects, onInstrumentEffects, trackId, track, project, marker, settings, engine, playing, disabled, repetitionDisabled, canEnable, onAutomation, onUndo, onRedo, canUndo, canRedo,
    notice, onEnable, onAudition, onPlay, onStop, showPause, onChange, onPreview, onClose, sections, sectionId, onScope, onInherit, sectionCustomized,
    reference = $bindable() }: {
    reference?: ReferenceRecording;
    score:Project;
    playbackSound:ListeningSound;
    onPlaybackSound:(sound:ListeningSound)=>void;
    selection:readonly string[];
    onPerformance:(next:Project)=>void;
    onDrumClarity:(value:number)=>void;
    onDrumRoom:(id:string,inRoom:boolean)=>void;
    onSpace:(space:RecordingSpace)=>void;
    presets: Patch[];
    initialKey?: number;
    onFamily:(family?:Family)=>void;
    onSustained:(settings:Sustained)=>void;
    onImpact:(settings:StruckSettings)=>void;
    onArticulation: (value: ArticulationSettings) => void;
    initialArticulation?: Articulation;
    onPreset: (choice: PresetId | 'off' | 'batch') => void;
    onFeel: (feel?: Feel) => void;
    onVariation: (variation?: Variation) => void;
    onMaster: (volume: number) => void;
    onInstrumentEffects: (settings: MixEffects) => void;
    onEffects: (settings: MixEffects) => void;
    sections: ArrangementSection[];
    sectionId: string | null;
    onScope: (id: string | null) => void;
    onInherit: () => void;
    sectionCustomized: boolean;
    name: string;
    trackId: string;
    track: Track;
    project: Project;
    marker: number;
    onAutomation: (points: AutomationPoint[]) => boolean;
    onUndo: () => void;
    onRedo: () => void;
    canUndo: boolean;
    canRedo: boolean;
    settings: SoundSettings;
    engine?: AudioEngine;
    playing: boolean;
    showPause: boolean;
    disabled: boolean;
    repetitionDisabled: boolean;
    canEnable: boolean;
    notice: string;
    onEnable: () => void;
    onAudition: (velocity: number, articulation?: Articulation, auditionKey?:number) => void;
    onPlay: () => void;
    onStop: () => void;
    onChange: (settings: SoundSettings) => void;
    onPreview: (settings: SoundSettings) => void;
    onClose: () => void;
  } = $props();

  const fallbackTexture = `${import.meta.env.BASE_URL}textures/soundboard-wood.svg`;
  const textureUrl = `${import.meta.env.BASE_URL}textures/soundboard-wood.webp`;

  let clarity = $derived(track.drumClarity ?? DEFAULT_DRUM_CLARITY);
  $effect(() => {
    if (track.instrument.isDrum) engine?.setDrumClarity(track.id, clarity);
  });

  let dialog!: HTMLDialogElement;
  let closeButton!: HTMLButtonElement;
  let boardScroll!: HTMLDivElement;
  let monitor = $state.raw<OutputMonitor | undefined>(undefined);
  let monitorStatus = $state('');
  let auditionVelocity = $state(100);
  let technique = $state<Articulation>(untrack(() =>
    initialArticulation && initialArticulation !== 'normal' ? initialArticulation : 'slap'));
  let backdropPress = false;
  let search: ReturnType<typeof SoundSearch>;
  let automation: ReturnType<typeof AutomationPanel>;
  let analyzer: ReturnType<typeof SoundAnalyzer>;
  let searchHint = $state('');
  const tunablePages: readonly Page[] = [
    'sound', 'shaping', 'automation', 'impact', 'sustain', 'articulation', 'material', 'strings', 'effects', 'compressor'
  ];
  const workspacePages: readonly Page[] = ['model', 'musicians', 'eq', 'space'];
  const advancedId = $props.id();
  let advancedOpen = $state(false);
  let previousMain: Page = 'sound';
  let panel = $state<Page>('sound');
  let stage = $state<Stage>('effects');
  let reading = $state.raw<MeterReading>();
  let compareDry = $state(false);
  let onInsert = $derived(panel === 'effects' || panel === 'eq' || panel === 'compressor');
  let family=$derived(familyOf(track));
  let names = $derived(panelNames(family));
  let drumKey=$state(untrack(()=>initialKey ?? 38));
  let testing=$state(false);
  let comparison=$state.raw<ReturnType<typeof SoundfontComparison>>();
  let physical = $derived(panel==='reference' || panel==='sustain' || panel==='model' || panel==='impact' || panel==='test' || panel === 'articulation' || panel === 'material' || panel === 'strings');
  let master = $derived(panel === 'master');
  let globalMix = $derived(master || panel==='space');
  // Memoize the primitive ID: the parent track object changes for every saved
  // knob gesture, but the analyzer should keep its existing synthesizer.
  let monitorTrackId = $derived(trackId);
  let instrumentIdentity = $derived(patchId(track.instrument));
  let section = $derived(sections.find(item => item.id === sectionId));
  let automated = $derived([...new Set((track.automation ?? []).map(point => point.parameter))]);

  onMount(() => {
    dialog.showModal();
    closeButton.focus();
    return attachTransportKeys(window, {
      isBlocked: () => !dialog.open || disabled || testing || (!engine && !canEnable),
      onToggle: onPlay,
      onReset: onStop
    });
  });

  $effect(() => {
    const audio = engine;

    if (!audio)
      return;

    if (globalMix) {
      const connection = audio.openMasterMonitor();
      monitor = connection;
      return () => {
        connection.close();
        monitor = undefined;
      };
    }

    const id = monitorTrackId;
    const patch = instrumentIdentity;
    const selected = untrack(() => track);

    if (selected.id !== id || patchId(selected.instrument) !== patch)
      return;

    // Sound adjustments update the existing monitor, not its SoundFont.
    try {
      const connection = audio.openMonitor(selected, status => monitorStatus = status, untrack(() => sectionId ?? undefined));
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

  $effect(() => {
    const audio = engine;
    const target = globalMix ? undefined : monitorTrackId;
    if (!audio) return;
    const read = () => {
      if (!document.hidden) reading = audio.meters(target);
    };
    read();
    const timer = window.setInterval(read, 100);
    return () => {
      window.clearInterval(timer);
      reading = undefined;
    };
  });

  // Comparison is an audition state, never a project edit. Restore the bus
  // even when a dialog is closed by Escape or the selected track changes.
  $effect(() => {
    const audio = engine;
    const target = globalMix ? undefined : monitorTrackId;
    if (!audio || !compareDry) return;
    audio.compare(target, true);
    return () => audio.compare(target, false);
  });

  function preserveProcessing(current: MixEffects | undefined, next: MixEffects) {
    return current?.processing ? { ...next, processing: current.processing } : next;
  }

  function selectPanel(next: Page, sub: Stage = 'effects') {
    if (!names[next]) return;
    searchHint = '';
    compareDry = false;
    stage = sub;
    if (master) {
      engine?.setEffects(project.mixEffects);
      engine?.setMaster(project.masterVolume);
    }
    if (onInsert) engine?.setInstrumentEffects(track.id, track.mixEffects);
    if (physical) engine?.setArticulation(track.id, track.articulation);
    const impact = activeImpact(track);
    if(panel==='sustain') engine?.setSustained(track.id,activeSustained(track));
    if (panel==='impact' && impact) engine?.setImpact(track.id,impact);
    // Direct links from Model and search follow the same route as the buttons.
    advancedOpen = advancedPages.includes(next);
    if (advancedOpen && !advancedPages.includes(panel)) previousMain = panel;
    panel = next;
    boardScroll.scrollTop = 0;
  }

  function toggleAdvanced() {
    // Simply revealing the extra choices keeps the current editor intact.
    if (advancedPages.includes(panel)) selectPanel(names[previousMain] ? previousMain : 'model');
    else advancedOpen = !advancedOpen;
  }

  // Undo can change the active model while its old page is still visible.
  $effect(() => {
    if (!names[panel]) panel = 'model';
  });

  async function jumpToSetting(item: SearchResult) {
    searchHint = '';
    for (const effect of boardScroll.getAnimations({ subtree: true })) {
      if (effect.id === 'soundboard-setting') effect.cancel();
    }
    if (item.analyzer) {
      analyzer.showView(item.analyzer);
    } else {
      if (panel !== item.panel || stage !== (item.stage ?? 'effects') || item.pageOnly)
        selectPanel(item.panel, item.stage);
      if (item.parameter) automation.chooseParameter(item.parameter);
    }
    await tick();
    if (item.pageOnly) {
      boardScroll.focus({ preventScroll: true });
      return;
    }
    const root = boardScroll.querySelector<HTMLElement>(item.analyzer ? '.analyzer' : '.board-pane:not(.inactive)');
    if (root) searchHint = revealSetting(root, item) ?? '';
  }

  function historyKeys(event: KeyboardEvent) {
    if (!event.defaultPrevented && (event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      search.focusSearch();
      return;
    }
    if (event.defaultPrevented || disabled || !(event.ctrlKey || event.metaKey) || event.altKey) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('input:not([type=range]), textarea, select, [contenteditable=true]')) return;
    const key = event.key.toLowerCase();
    if (key !== 'z' && key !== 'y') return;
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat || dialog.querySelector('[data-dragging=true]')) return;
    if (key === 'y' || event.shiftKey) onRedo();
    else onUndo();
  }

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
  onkeydown={historyKeys} onpointerdown={pointerDown} onpointercancel={() => backdropPress = false} onclick={backdropClick}>
  <div class="soundboard-frame" style:--wood-image={`url("${textureUrl}")`} style:--wood-fallback={`url("${fallbackTexture}")`}>
    <div class="soundboard-face">
      <header class="board-header">
        <div class="board-title">
          <h2 id="soundboard-title">Soundboard</h2>
          <span title={name}>{name}</span>
        </div>
        <SoundSearch {family} isDrum={track.instrument.isDrum} bind:this={search} onChoose={jumpToSetting} />
        <div class="board-history" role="group" aria-label="Soundboard edit history">
          <button disabled={disabled || !canUndo} title="Undo (Ctrl+Z)" onclick={onUndo}>Undo</button>
          <button disabled={disabled || !canRedo} title="Redo (Ctrl+Shift+Z)" onclick={onRedo}>Redo</button>
        </div>
        <button class="board-close" bind:this={closeButton} aria-label="Close Soundboard" title="Close (Esc)" onclick={() => dialog.close()}>×</button>
      </header>

      {#if panel==='space'}
        <div class="board-scope"><small>Shared by all instruments and audio tracks · before master processing</small></div>
      {:else if physical}
        <div class="board-scope"><small>{FAMILIES.find(item=>item.id===family)?.label} · all sections of this instrument</small></div>
      {:else if onInsert}
        <div class="board-scope"><small>Only this instrument · before master processing</small></div>
      {:else if !master}
      <div class="board-scope">
        <label>Apply to
          <select aria-label="Soundboard scope" value={sectionId ?? ''} {disabled}
            onchange={event => onScope(event.currentTarget.value || null)}>
            <option value="">Instrument defaults</option>
            {#each sections as item (item.id)}
              <option value={item.id}>{item.name} · beat {formatNumber(item.start / PPQ + 1)}</option>
            {/each}
          </select>
        </label>
        {#if section}
          <small>Section only · source beats {formatNumber(sectionSourceStart(section) / PPQ + 1)}–{formatNumber((sectionSourceStart(section) + section.duration) / PPQ + 1)}</small>
          {#if panel!=='musicians'}<button disabled={disabled || playing || !sectionCustomized} onclick={onInherit}>Use instrument defaults</button>{/if}
        {:else}
          <small>Used by sections without their own settings.</small>
        {/if}
      </div>
      {:else}
        <div class="board-scope"><small>Master controls affect all instruments and sections.</small></div>
      {/if}
      {#snippet panelButton(page: Page)}
        <button class={panel === page ? 'primary' : ''} aria-pressed={panel === page} onclick={() => selectPanel(page)}>
          {names[page]}{page === 'automation' && track.automation?.length ? ` · ${track.automation.length}` : ''}
        </button>
      {/snippet}
      <div class="board-tabs" role="group" aria-label="Soundboard panel">
        <div class={['tunable-tabs', { fretted: isFretted(family) }]}>
          {#each tunablePages as page}
            {#if names[page]}{@render panelButton(page)}{/if}
          {/each}
        </div>
        <div class="workspace-tabs">
          {#each workspacePages as page}
            {@render panelButton(page)}
          {/each}
          <button class="advanced" aria-expanded={advancedOpen} aria-controls={advancedId}
            title="Velocity test, Reference and Master" onclick={toggleAdvanced}>Advanced</button>
        </div>
        <div class="advanced-tabs" role="group" aria-label="Advanced panels" id={advancedId} hidden={!advancedOpen}>
          {#if advancedOpen}
            {#each advancedPages as page}
              {@render panelButton(page)}
            {/each}
          {/if}
        </div>
      </div>
      {#if searchHint}
        <div class="search-hint">
          <small role="status">{searchHint}</small>
          <button aria-label="Dismiss search hint" onclick={() => searchHint = ''}>×</button>
        </div>
      {/if}
      <!-- svelte-ignore a11y_no_noninteractive_tabindex (The scrolling region is keyboard accessible.) -->
      <div class="board-scroll" bind:this={boardScroll} onchange={() => searchHint = ''} role="region" aria-label="Soundboard controls and analyzer" tabindex="0">
        {#if master}
          <div class="master-pages" role="group" aria-label="Master processing page">
            {#each ['effects','eq','compressor','limiter'] as sub}
              <button class={stage === sub ? 'primary' : ''} aria-pressed={stage === sub}
                onclick={() => selectPanel('master', sub as Stage)}>{sub === 'effects' ? 'Level & FX' : sub === 'eq' ? 'Master EQ' : sub === 'compressor' ? 'Compressor' : 'Limiter'}</button>
            {/each}
          </div>
        {/if}
        {#if master || onInsert}
          <div class="compare" role="group" aria-label="Loudness matched comparison">
            <button disabled={!engine || disabled} aria-pressed={!compareDry} onclick={() => compareDry = false}>A · Processed</button>
            <button disabled={!engine || disabled} aria-pressed={compareDry} onclick={() => compareDry = true}>B · Matched dry</button>
            <small>{!engine ? 'Enable audio to compare.' : compareDry
              ? 'Before effects · ' + formatNumber(reading?.matchGain ?? 0) + ' dB match' + (master && project.mixEffects?.processing?.limiter?.enabled ? ' · limiter on' : '')
              : 'Compare at matched loudness during playback.'}</small>
          </div>
        {/if}
        <div class="board-panels">
          <div class="board-pane" class:inactive={panel !== 'sound'} inert={panel !== 'sound'}>
            {#if panel==='sound'}
              <SoundfontComparison bind:this={comparison} bind:testing {selection} {score} {track} {engine} disabled={disabled||playing}/>
            {/if}
            <SoundPanel {settings} {automated} {disabled} {repetitionDisabled} {onPreview} {onChange} />
            {#if track.instrument.isDrum}
              <section class="hardware-module drum-clarity" aria-label="Drum attack">
                <SoundKnob label="Drum clarity" help="Brings out the attack and tames distant reverb."
                  value={clarity} defaultValue={DEFAULT_DRUM_CLARITY} min={0} max={100} unit="%" {disabled}
                  onPreview={v=>engine?.setDrumClarity(track.id, v)} onChange={onDrumClarity} />
                <div>
                  <DrumMic {track} roomEnabled={usesSpace(score.space)} {disabled} {onDrumRoom}/>
                  <p>Drum clarity shapes kicks and snares from the next hit. Set it to 0% to bypass that processing.</p>
                </div>
              </section>
            {/if}
          </div>
          <div class="board-pane" class:inactive={panel !== 'shaping'} inert={panel !== 'shaping'}>
            <SoundPanel {settings} {automated} shaping {disabled} {repetitionDisabled} {onPreview} {onChange} />
            {#if panel === 'shaping'}
              <ExcitationPanel project={score} {track} {selection} disabled={disabled || playing} onChange={onPerformance}/>
              <ContourPanel project={score} {track} {selection} disabled={disabled || playing} onChange={onPerformance}/>
              <VariationPanel bind:auditionVelocity {track} {presets} disabled={repetitionDisabled} onChange={onVariation} />
            {/if}
          </div>
          <div class="board-pane" class:inactive={panel !== 'automation'} inert={panel !== 'automation'}>
            <AutomationPanel bind:this={automation} {project} {track} {marker} {playing} disabled={disabled || playing} active={panel === 'automation'} onChange={onAutomation} />
          </div>
          {#if panel==='musicians'}
            <div class="board-pane">
              <MusicianPanel project={score} {track} {sectionId} {sections} {selection} disabled={disabled || playing} onChange={onPerformance}/>
            </div>
          {:else if panel==='space'}
            <div class="board-pane">
              <SpacePanel project={score} {trackId} {disabled} {onDrumRoom} onChange={onSpace} onPreview={s=>engine?.setSpace(score,s)}/>
            </div>
          {:else if panel === 'model'}
            <div class="board-pane">
              <ModelPanel {track} {disabled} {playing} {onFamily} onEffects={onInstrumentEffects} open={selectPanel} />
            </div>
          {:else if panel === 'impact' && isStruck(family)}
            <div class="board-pane">
              <ImpactPanel {family} settings={activeImpact(track)} {playing} {disabled} bind:selectedKey={drumKey}
                onPreview={s=>engine?.setImpact(track.id,s)} onChange={onImpact}/>
            </div>
          {:else if panel === 'sustain' && isSustained(family)}
            <div class="board-pane">
              <SustainedPanel {family} settings={activeSustained(track)} {disabled} {playing}
                onPreview={s=>engine?.setSustained(track.id,s)} onChange={onSustained}/>
            </div>
          {:else if panel === 'reference'}
            <div class="board-pane">
              <ReferencePanel {track} {engine} {disabled} {playing} bind:reference bind:testing {selection} {score} {initialKey} {onPerformance}/>
            </div>
          {:else if panel === 'test'}
            <div class="board-pane">
              {#key family}
              <VelocityTest {track} {engine} {disabled} {playing} bind:testing seed={project.seed}
                initialKey={family==='drums'?drumKey:initialKey} />
              {/key}
            </div>
          {:else if panel === 'articulation'}
            <div class="board-pane">
              <ArticulationPanel settings={track.articulation} {disabled} bind:audition={technique} bind:velocity={auditionVelocity}
                onPreview={value => engine?.setArticulation(track.id, value)} onChange={onArticulation} />
              <PhysicalPanel mode="contact" {track} {presets} {disabled} {playing} onPreview={value => engine?.setArticulation(track.id, value)} onChange={onArticulation} />
            </div>
          {:else if panel === 'material' || panel === 'strings'}
            <div class="board-pane">
              <PhysicalPanel mode={panel} {track} {presets} {disabled} {playing} onPreview={value => engine?.setArticulation(track.id, value)} onChange={onArticulation} />
            </div>
          {:else if panel === 'effects'}
            <div class="board-pane">
              {#key track.id}
                <RealismPicker {track} tracks={project.tracks} {disabled} {playing} onApply={onPreset} />
              {/key}
              <MasterPanel {disabled} settings={track.mixEffects} feel={track.feel} {onFeel} {playing}
                onPreview={settings => engine?.setInstrumentEffects(track.id, settings)}
                onChange={value => onInstrumentEffects(preserveProcessing(track.mixEffects, value))} />
            </div>
          {:else if panel === 'eq' || panel === 'compressor'}
            <div class="board-pane">
              <ProcessingPanel mode={panel} {family} {disabled} {monitor} {reading} settings={track.mixEffects}
                onPreview={value => engine?.setInstrumentEffects(track.id, value)} onChange={onInstrumentEffects} />
            </div>
          {:else if master}
            <div class="board-pane">
              {#if stage === 'effects'}
                <MasterPanel {disabled} volume={project.masterVolume} settings={project.mixEffects} {onMaster}
                  onPreviewMaster={value => engine?.setMaster(value)}
                  onPreview={settings => engine?.setEffects(settings)}
                  onChange={value => onEffects(preserveProcessing(project.mixEffects, value))} />
              {:else}
                <ProcessingPanel mode={stage} master {disabled} {monitor} {reading} settings={project.mixEffects}
                  onPreview={value => engine?.setEffects(value)} onChange={onEffects} />
              {/if}
            </div>
          {/if}
        </div>
        {#if !globalMix && !onInsert && !physical && panel!=='musicians'}<small class="board-parameter-note">A marks automated knobs. Volume scales its automation, so zero is silent. Other automated controls follow their lanes.</small>{/if}
        <SoundAnalyzer bind:this={analyzer} {monitor} master={globalMix} {reading} status={monitorStatus} />
      </div>

      <div class="board-transport">
        {#if engine}
          <button disabled={disabled || testing || playing || Boolean(monitorStatus)} onclick={() => onAudition(auditionVelocity, panel === 'articulation' ? technique : undefined, panel==='impact' && family==='drums' ? drumKey : undefined)}>Audition note</button>
          <button class="primary board-play" class:transport-running={playing} disabled={disabled || testing} onclick={onPlay}
            aria-label={showPause ? 'Ⅱ Pause song' : '▶ Play song'}>
            <ActionIcon name={showPause ? 'pause' : 'play'} /> {showPause ? 'Pause song' : 'Play song'}
          </button>
          <button aria-label="■ Stop" disabled={disabled} onclick={()=>{comparison?.stop();onStop();}}><ActionIcon name="stop" /> Stop</button>
        {:else}
          <button class="primary" disabled={!canEnable} onclick={onEnable}>Enable audio</button>
        {/if}
        <PlaybackSound compact sound={playbackSound} disabled={disabled || testing} onChange={onPlaybackSound}/>
        <small> {#if playbackSound==='bare'}Bare plays written notes on the main preset. Audition note still previews your edits.
          {:else if playbackSound==='normal'}Normal keeps performed timing and layers with a dry SoundFont. Audition note still previews your edits.
          {:else if panel==='musicians'}Pause to edit · Play the song to hear timing and phrasing
          {:else if panel==='space'}Drag to place a source · Use Play song for the complete room mix
          {:else if panel==='reference'}Compare a passage with instrument defaults · Render C to preview adjustments
          {:else if panel==='sustain'}Changes affect new notes · Use Audition note to listen
          {:else}Drag knobs to hear changes live · Shift for fine adjustment · Double-click a value to reset{/if}</small>
      </div>
      {#if notice}<p class="board-notice" role="status">{notice}</p>{/if}
    </div>
  </div>
</dialog>

<style>
  .board-scope { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 14px; padding: 3px 4px; }
  .board-scope label { display: flex; align-items: center; gap: 8px; }
  .board-scope select { min-width: 0; max-width: min(330px, 65vw); }
  .board-scope small { color: #cfcfcf; }
  .soundboard {
    width: min(940px, calc(100vw - 32px));
    height: min(840px, calc(100dvh - 32px));
    max-height: calc(100dvh - 32px);
    max-width: calc(100vw - 12px - 2 * max(env(safe-area-inset-left, 0px), env(safe-area-inset-right, 0px)));
    margin: auto;
    border: 0;
    border-radius: 6px;
    padding: 0;
    background: transparent;
    color: #f9f9f9;
    color-scheme: dark;
    box-shadow: 0 24px 80px #0009;
    overflow: hidden;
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
    box-sizing: border-box;
    height: 100%;
    min-height: 0;
    overflow: hidden;
    background-color: #7d6040;
    background-image: linear-gradient(#0003, #0003), var(--wood-image), var(--wood-fallback);
    background-position: center;
    background-size: cover;
    padding: 10px 15px;
    border-radius: 6px;
  }
  .soundboard-face {
    box-sizing: border-box;
    height: 100%;
    min-height: 0;
    min-width: 0;
    overflow: hidden;
    background: #191919;
    border: 1px solid #333;
    border-radius: 3px;
    display: flex;
    flex-direction: column;
    gap: 7px;
    padding: 10px;
    box-shadow: 0 4px 10px #0008;
  }
  .board-header, .board-tabs, .board-transport, .board-notice { flex: none; }
  .board-scroll {
    flex: 1 1 0;
    min-height: 0;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 7px;
    overflow-y: auto;
    overflow-x: hidden;
    overscroll-behavior: contain;
    scrollbar-gutter: stable;
  }
  .board-scroll > * { flex-shrink: 0; }
  .board-tabs, .master-pages, .compare { display:flex; gap:4px; }
  .master-pages button { flex:1 1 auto; min-width:0; }
  .compare { align-items:center; flex-wrap:wrap; padding: 2px 0; }
  .compare small { font-size:12px; color:#bcbcbc; margin-left:6px; }
  .compare button[aria-pressed=true] { border-color:#78bbce; background:#243843; }
  .compare button[aria-pressed=true]:disabled { background:#272727; border-color:#555; }
  .board-tabs { flex-direction:column; }
  .board-tabs > div:not([hidden]) { display:flex; gap:4px; }
  .board-tabs button { flex:1 1 0; min-width:min-content; padding-inline:3px; white-space:normal; }
  .advanced { background:#554d39; color:#f9f9f9; border-color:#72664d; }
  .advanced:hover:not(:disabled), .advanced[aria-expanded=true] { background:#665b44; border-color:#a99469; }
  .advanced::after {
    content:""; display:inline-block; width:6px; height:6px; margin-left:8px;
    border-right:1px solid currentColor; border-bottom:1px solid currentColor;
    transform:translateY(-3px) rotate(45deg);
  }
  .advanced[aria-expanded=true]::after { transform:rotate(225deg); }
  .advanced-tabs button:not(.primary) { border-color:#72664d; }
  @media (min-width: 561px) and (max-width: 650px) {
    .board-tabs button { font-size:12px; padding-inline:2px; }
  }
  @media (max-width: 560px) {
    .master-pages { display:grid; grid-template-columns: repeat(2, 1fr); }
    .master-pages button { min-height:36px; }
    .compare button { min-height:36px; flex:1; }
    .compare small { flex: 1 1 100%; margin:0; }
    .board-scope { font-size:12px; }
  }
  .board-panels { display:grid; min-width:0; }
  .board-pane { grid-area:1/1; display:flex; flex-direction:column; gap:7px; min-width:0; }
  .board-pane.inactive { display:none; }
  .drum-clarity {
    display:grid; grid-template-columns:minmax(94px, 1fr) minmax(0, 2fr);
    align-items:center; gap:14px; padding:12px; min-width:0;
    background:#222; border:1px solid #333; box-shadow:inset 0 1px 0 #ffffff06;
  }
  .drum-clarity > div { max-width:44ch; min-width:0; }
  .drum-clarity p { margin:10px 0 0; color:#dad5cb; font-size:12px; line-height:1.45; }
  .board-parameter-note { color:#bcbcbc; font-size:12px; }
  .board-header { position:relative; z-index:12; display: flex; align-items: center; gap: 16px; padding: 8px 4px 12px; }
  .search-hint { display:flex; align-items:center; gap:8px; padding-left:8px; border-left:2px solid #91c8d6; color:#c8ecf5; }
  .search-hint small { flex:1; font-size:12px; }
  .search-hint button { min-height:24px; padding:2px 6px; }
  .board-title { flex: 1; min-width: 0; }
  .board-title h2 { font-size: 20px; margin: 0 0 4px; }
  .board-title span { display: block; color: #ccc; font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .board-history { display:flex; flex:none; gap:4px; }
  .board-close { font-size: 24px; width: 38px; height: 38px; padding: 0; flex: none; }
  .board-transport { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding-top: 3px; }
  .board-play { min-width: 116px; }
  .board-transport small { flex: 1; text-align: right; line-height: 1.5; }
  .board-notice { margin: 0; color: #f0b2aa; font-size: 13px; }
  @media (max-width: 560px), (max-height: 480px) {
    .soundboard { width: calc(100vw - 12px); height: calc(100dvh - 12px); max-height: calc(100dvh - 12px); }
    .soundboard-frame { padding: 6px; }
    .soundboard-face { padding: 7px; }
  }
  @media (max-width: 560px) {
    .board-header { gap:8px; }
    .board-title h2 { font-size:18px; }
    .board-history button { padding:5px 7px; min-height:44px; }
    .board-close { width:44px; height:44px; }
    .tunable-tabs, .workspace-tabs { flex-wrap:wrap; }
    .board-tabs button { min-height:44px; font-size:13px; }
    .tunable-tabs button, .workspace-tabs button { flex:1 1 27%; }
    .tunable-tabs.fretted button { flex-basis:20%; }
    .workspace-tabs button:nth-last-child(-n+2) { flex-basis:40%; }
    .board-transport { gap:4px; }
    .board-play { min-width:0; }
    .board-transport small { flex-basis: 100%; text-align: left; }
    .board-transport button { min-height: 44px; flex: 1 1 auto; }
  }
  @media (pointer: coarse) and (min-width: 561px) {
    .board-tabs button, .board-history button, .board-transport button { min-height: 44px; }
  }
  @media (pointer: coarse) {
    .soundboard { max-height: calc(100dvh - 12px - 2 * max(env(safe-area-inset-top, 0px), env(safe-area-inset-bottom, 0px))); }
  }
  @media (max-height: 620px) {
    /* If the fixed controls fill the viewport, keep the editor reachable. */
    .soundboard-face { overflow-y:auto; }
    .board-scroll { min-height:min(120px, 22dvh); overscroll-behavior:auto; }
  }
  @media (max-width: 560px) and (max-height: 620px), (max-height: 480px) {
    .board-transport small { display:none; }
  }
  @media (max-height: 480px) {
    .board-header { padding:2px 4px; }
    .board-scope small { display:none; }
    .board-scope { padding-block:0; }
    .board-tabs button { min-height:30px; }
    .soundboard-face { gap:3px; }
  }
  @media (max-width: 360px) {
    .board-header { gap: 4px; }
    .board-title h2 { font-size: 15px; }
    .board-history button { padding-inline: 5px; }
    .board-tabs button { font-size: 12px; }
  }
</style>
