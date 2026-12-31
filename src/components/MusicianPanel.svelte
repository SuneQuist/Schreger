<script lang="ts">
  import { untrack } from 'svelte';
  import {
    MUSICIAN_PRESETS, defaultEnsemble, isWind, musicianPreset, performanceWarnings,
    type Ensemble, type Musician, type MusicianId
  } from '../core/musicians';
  import { familyOf } from '../core/modelling';
  import { isFretted } from '../core/families';
  import type { ArrangementSection, Project, Track } from '../core/project';
  import SoundKnob from './SoundKnob.svelte';

  let { project, track, sectionId, sections, selection, disabled, onChange }: {
    project: Project;
    track: Track;
    sectionId?: string | null;
    sections: ArrangementSection[];
    selection: readonly string[];
    disabled: boolean;
    onChange: (next: Project) => void;
  } = $props();

  // A Soundboard track can contain section-local sound and automation. Always
  // start edits from the original source so those never become track defaults.
  let source = $derived(project.tracks.find(t => t.id === track.id) ?? track);
  let family = $derived(familyOf(source));
  let movement = $derived(
    isFretted(family) ? 'Fast fret changes take time. Chord spread offsets each string and alternates the stroke direction.' :
    family === 'piano' || family === 'keys' ? 'The two hands can arrive slightly apart. Raise chord spread to roll the notes in a chord.' :
    family === 'drums' ? 'Hands alternate and feet handle kick and pedal hits. Stronger limits stagger excess simultaneous strikes.' :
    isWind(family) ? 'Long phrases build up air demand. Brief rests give the player time to breathe.' :
    family === 'bowed' ? 'Bow changes and quick position shifts affect timing, note endings and attack strength.' : ''
  );
  let section = $derived(sections.find(s => s.id === sectionId));
  let initial = $derived(defaultEnsemble(project.seed));
  let ensemble = $derived(project.ensemble ?? initial);
  let enabled = $derived(!!project.ensemble?.enabled);
  let locked = $derived(disabled || ensemble.frozen);
  let profile = $derived(section?.musician ?? source.musician ?? musicianPreset());
  let defaults = $derived(musicianPreset(profile.preset === 'custom' ? 'studio' : profile.preset));
  let leader = $derived(project.tracks.find(t => t.id === ensemble.leader));
  let drums = $derived(leader && familyOf(leader) === 'drums');
  let selected = $derived(new Set(selection));
  let notes = $derived(source.notes);
  let marked = $derived(notes.reduce((count,n)=>count+Number(!!n.protected),0));
  let targets = $derived(selection.length ? notes.filter(n => selected.has(n.id)) : []);
  let protectedCount = $derived(targets.filter(n => n.protected).length);
  let showWarnings = $state(false);
  // Playability checks sort the part. Track only changes to the written
  // notes, instrument and clock, not the new project from every knob edit.
  let instrument = $derived(source.instrument);
  let modelling = $derived(source.modelling);
  let bpm = $derived(project.bpm);
  let bars = $derived(project.bars);
  let tempoChanges = $derived(project.tempoChanges);
  let meterChanges = $derived(project.meterChanges);
  let timeSignature = $derived(project.timeSignature);
  let warnings = $derived.by(() => {
    if (!showWarnings || !movement) return [];
    const part = { ...untrack(()=>source), notes, instrument, modelling };
    const score = { ...untrack(()=>project), bpm, bars, tempoChanges, meterChanges, timeSignature };
    return performanceWarnings(part,score);
  });
  let amountDrag = $state<{ name:string; value:number }>();
  const knobs = [
    { name:'Timing', hint:'A negative offset plays ahead of the beat. A positive offset plays behind it.',
      controls:[['offset','Beat offset'], ['precision','Timing precision'], ['swing','Eighth swing'],
        ['groove','Groove'], ['length','Length variation'], ['legato','Legato']] },
    { name:'Expression', hint:'Raise consistency for steadier dynamics. Intensity is neutral at 50%.',
      controls:[['consistency','Velocity consistency'], ['intensity','Intensity'], ['accent','Accent strength'],
        ['phrase','Phrase dynamics'], ['expression','Expressiveness'], ['articulation','Attack & release'],
        ['pitch','Pitch stability'], ['vibrato','Vibrato variation']] },
    { name:'Movement', hint:'Adjust fatigue and how far apart the notes of a chord begin.',
      controls:[['constraints','Physical limits'], ['fatigue','Fatigue'], ['spread','Chord spread']] }
  ] as const;
  const listening = [['sync','Sync strength'], ['independence','Independence'],
    ['response','Response speed'], ['inherit','Groove inheritance']] as const;

  function changeEnsemble(patch: Partial<Ensemble>) {
    if (disabled) return;
    onChange({ ...project, ensemble: { ...ensemble, ...patch } });
  }
  function seedChange(input: HTMLInputElement) {
    const next = input.valueAsNumber;
    if (locked || !Number.isInteger(next) || next < 0 || next > 4294967295 || next === ensemble.seed) {
      input.value = String(ensemble.seed);
      return;
    }
    changeEnsemble({ seed:next });
  }
  function regenerate() {
    if (locked) return;
    const seed = crypto.getRandomValues(new Uint32Array(1))[0];
    changeEnsemble({ enabled:true, seed:seed === ensemble.seed ? (seed+1) >>> 0 : seed });
  }
  function updateTrack(next: Track, activate = false) {
    onChange({ ...project, ...(activate && !project.ensemble && {ensemble}),
      tracks:project.tracks.map(t => t.id === source.id ? next : t) });
  }
  function setProfile(musician?: Musician) {
    if (locked) return;
    if (section) {
      const updated = sections.map(s => s.id === section.id ? { ...s, musician } : s);
      updateTrack({ ...source, sections:updated }, !!musician);
    } else updateTrack({ ...source, musician }, !!musician);
  }
  function selectPreset(id: MusicianId) {
    setProfile(id === 'custom' ? { ...profile, preset:id } : musicianPreset(id));
  }
  function customize(key: Exclude<keyof Musician,'preset'>, value: number) {
    if (value !== profile[key]) setProfile({ ...profile, [key]:value, preset:'custom' });
  }
  function protect(value: boolean) {
    if (locked || !targets.length) return;
    updateTrack({ ...source, notes:source.notes.map(n => selected.has(n.id) ? { ...n, protected:value || undefined } : n) });
  }
  function reset() {
    if (locked) return;
    const tracks = project.tracks.map(t => {
      const next = { ...t };
      delete next.musician;
      if (t.sections?.some(s => s.musician)) next.sections = t.sections.map(s => {
        if (!s.musician) return s;
        const copy = { ...s };
        delete copy.musician;
        return copy;
      });
      return next;
    });
    // Note protection can also bypass existing Effects variation. It has
    // its own explicit command and must survive an ensemble reset.
    onChange({ ...project, ensemble:undefined, tracks });
  }
</script>

{#snippet amount(name:string, value:number, set:(v:number)=>void)}
  <label class="amount">
    <span>{name}</span>
    <strong>{amountDrag?.name === name ? amountDrag.value : value}%</strong>
    <input type="range" min="0" max="100" step="1" {value} aria-label={name} disabled={locked}
      oninput={e => amountDrag={ name, value:e.currentTarget.valueAsNumber }}
      onchange={e => {
        const next=e.currentTarget.valueAsNumber;
        amountDrag=undefined;
        if (!locked && value !== next) set(next);
      }}
      onpointercancel={() => amountDrag=undefined} onblur={() => amountDrag=undefined} />
  </label>
  <small>{name==='Global humanization'?'Scales the timing and expression of all musicians.':'Sets how strongly this player departs from the written notes.'}</small>
{/snippet}

{#snippet knob(key:Exclude<keyof Musician,'preset'|'amount'>,label:string)}
  <SoundKnob {label} value={profile[key]} defaultValue={defaults[key]}
    min={key==='offset'?-50:key==='legato'?-100:0} max={key==='offset'?50:100}
    unit={key==='offset'?' ms':'%'} disabled={locked} onChange={v=>customize(key,v)}/>
{/snippet}

<section aria-label="Human performance">
  <div class="summary">
    <div class="strip">
      <h3>Whole ensemble</h3>
      <div class="compare" role="group" aria-label="Compare performances">
        <button aria-pressed={!enabled} {disabled} onclick={()=>enabled && changeEnsemble({enabled:false})}>A · Original</button>
        <button aria-pressed={enabled} {disabled} onclick={()=>!enabled && changeEnsemble({enabled:true})}>B · Performed</button>
      </div>
      {@render amount('Global humanization',ensemble.amount,v=>changeEnsemble({amount:v}))}
      <small aria-live="polite">
        {#if disabled}Pause playback to edit or compare.
        {:else if !project.ensemble}Choose B or edit a musician to start. Existing variation in Effects stays active.
        {:else if !enabled}Choose B to hear your settings. A keeps any existing variation in Effects.
        {:else if !ensemble.amount}Global humanization is at zero.
        {:else}Choose “Play song” to hear the performance. Your score stays unchanged.{/if}
      </small>
    </div>
    <div class="strip">
      <h3>{section ? 'This section' : 'This instrument'}
        {#if section}<span>{section.musician ? 'Override' : 'Inherited'}</span>{/if}
      </h3>
      <div class="row">
        <select aria-label="Musician preset" disabled={locked} value={profile.preset}
          onchange={e=>selectPreset(e.currentTarget.value as MusicianId)}>
          {#each MUSICIAN_PRESETS as item}
            <option value={item.id}>{item.label}</option>
          {/each}
        </select>
        <button disabled={locked || !(section ? section.musician : source.musician)}
          onclick={()=>setProfile()}>{section ? 'Use instrument' : 'Reset musician'}</button>
      </div>
      {@render amount(section?'Section amount':'Instrument amount',profile.amount,v=>customize('amount',v))}
      <small>{#if section}{section.musician ? 'This placement has its own musician. Choose “Use instrument” to follow the track again.' : 'This placement follows the track until you edit these settings.'}
        {:else}Sections with their own musician keep their settings.{/if}</small>
    </div>
  </div>

  <div class="take">
    <div class="row">
      <label>Seed
        <input aria-label="Performance seed" type="number" min="0" max="4294967295" step="1" inputmode="numeric"
          disabled={locked} value={ensemble.seed} onchange={e=>seedChange(e.currentTarget)}/>
      </label>
      <button disabled={locked} onclick={regenerate}>Generate new performance</button>
      <label><input type="checkbox" disabled={disabled || !project.ensemble} checked={ensemble.frozen}
        onchange={e=>changeEnsemble({frozen:e.currentTarget.checked})}/>Freeze performance</label>
      <button class="reset" disabled={locked || !project.ensemble} onclick={reset}
        title="Clear the ensemble and all musician profiles. Keep note protection. Undo restores the previous performance.">Reset performance</button>
    </div>
    {#if ensemble.frozen}
      <small>Frozen locks these controls and the seed. Editing the score can still change the result.</small>
    {:else}
      <small>The same seed repeats a performance. Freeze locks the seed and player settings.</small>
    {/if}
  </div>

  <div class="row protection">
    <div>
      <h3>Note protection</h3>
      <small>
        {#if targets.length}{protectedCount} of {targets.length} selected notes skip both humanizers in every placement.
        {:else}Select notes in the editor first. {marked} protected on this instrument.{/if}
      </small>
    </div>
    <div class="row">
      <button disabled={locked || targets.length===protectedCount} onclick={()=>protect(true)}>Protect selected</button>
      <button disabled={locked || !protectedCount} onclick={()=>protect(false)}>Unprotect selected</button>
    </div>
  </div>

  <details>
    <summary>Ensemble clock</summary>
    <div class="advanced">
      <label><input type="checkbox" disabled={locked} checked={!!ensemble.stableGates}
        onchange={e=>changeEnsemble({stableGates:e.currentTarget.checked})}/>Keep timing when notes ring</label>
      <small>Use the original note lengths to time the ensemble after Open or Connect.
        {#if !ensemble.stableGates}The earlier timing is active. Enabling this can change previously approved phrases.{/if}</small>
      <div class="row">
        <label>Follow
          <select aria-label="Rhythmic reference" disabled={locked} value={leader?.id ?? ''}
            onchange={e=>changeEnsemble({leader:e.currentTarget.value,kick:false})}>
            <option value="">Global tempo</option>
            {#each project.tracks as member,i}
              <option value={member.id}>{i+1} · {member.name}</option>
            {/each}
          </select>
        </label>
        {#if drums}
          <label><input type="checkbox" disabled={locked} checked={ensemble.kick}
            onchange={e=>changeEnsemble({kick:e.currentTarget.checked})} />Follow kick drum</label>
        {/if}
      </div>
      <small>The reference, tightness and drift apply to all players. {#if drums}Follow kick drum uses only the low drum hits as a guide.{/if}
        {#if !leader}Choose a lead track to adjust how other players follow.
        {:else if leader.id===source.id}This player leads. Adjust following on the other instruments.
        {:else}Raise sync to follow this player more closely, or independence to keep a separate rhythm.{/if}</small>
      <div class="knobs">
        <SoundKnob label="Ensemble tightness" value={ensemble.tightness} defaultValue={initial.tightness} min={0} max={100}
          unit="%" disabled={locked} onChange={tightness=>changeEnsemble({tightness})} />
        <SoundKnob label="Shared drift" value={ensemble.drift} defaultValue={initial.drift} min={0} max={100}
          unit="%" disabled={locked} onChange={drift=>changeEnsemble({drift})} />
        {#if leader && leader.id!==source.id}
          {#each listening as [key,label]}
            {@render knob(key,label)}
          {/each}
        {:else}
          {@render knob('independence','Independence')}
        {/if}
      </div>
    </div>
  </details>
  {#each knobs as group}
    <details>
      <summary>{group.name}</summary>
      <div class="advanced">
        <small>{group.name==='Movement' && movement ? movement : group.hint}</small>
        <div class="knobs">
          {#each group.controls as [key,label]}
            {#if !(key==='vibrato' && family==='drums') && !(key==='constraints' && !movement)}
              {@render knob(key,label)}
            {/if}
          {/each}
        </div>
        {#if group.name==='Movement' && movement}
          <label><input type="checkbox" bind:checked={showWarnings}/>Show playability checks</label>
          {#if showWarnings}
            <div class="checks" role="status">
              {#if !source.notes.length}Add notes to check this instrument.
              {:else if !warnings.length}No playability issues detected for this part.
              {:else}
                <ul>{#each warnings as warning}<li>{warning}</li>{/each}</ul>
              {/if}
            </div>
          {/if}
        {/if}
      </div>
    </details>
  {/each}
</section>

<style>
  section { display:grid; gap:7px; min-width:0; font-size:13px; overflow-wrap:anywhere; }
  .summary { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(345px,100%),1fr)); gap:7px; }
  .strip,.take,.protection,.advanced { min-width:0; border:1px solid #414141; padding:13px 15px; background:#222; }
  .strip,.advanced { display:grid; gap:12px; align-content:start; }
  h3 { font-size:14px; margin:0; font-weight:550; }
  h3 span { color:#b6dfed; font-size:12px; margin-left:6px; font-weight:400; }
  small,.checks { font-size:12px; color:#c8c8c8; line-height:1.45; }
  button,input,select { max-width:100%; min-width:0; min-height:33px; white-space:normal; }
  select { flex:1 1 152px; white-space:nowrap; text-overflow:ellipsis; }
  input[type=checkbox] { margin:0; min-height:unset; }
  input[type=number] { width:114px; font-variant-numeric:tabular-nums; }
  .row,label { display:flex; flex-wrap:wrap; align-items:center; gap:8px; min-width:0; }
  label { min-height:32px; }
  .compare { display:grid; grid-template-columns:1fr 1fr; gap:4px; }
  .compare button[aria-pressed=true] { border-color:#78bbce; background:#243843; }
  .amount { display:grid; grid-template-columns:1fr auto; gap:3px; }
  .amount input { grid-column:1/-1; margin:0; accent-color:#87cbde; min-height:21px; width:100%; }
  strong { color:#a8e3f2; font-weight:500; font-variant-numeric:tabular-nums; }
  .take small,.protection small { display:block; margin-top:5px; }
  .take .row { gap:8px 14px; }
  .reset { margin-left:auto; }
  .protection { justify-content:space-between; }
  details { min-width:0; }
  summary { padding:10px 14px; border-color:#414141; border-radius:0; }
  details[open] summary { background:#273338; border-color:#4c636c; color:#c8ecf5; }
  .advanced { border-top:0; }
  .knobs { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(116px,100%),1fr)); align-items:start; gap:14px 10px; }
  .knobs :global(.knob-label) { display:flex; align-items:end; min-height:2.4em; line-height:1.2; }
  .knobs :global(.knob-face) { width:min(100%,92px); }
  ul { margin:0; padding-left:1.2em; }
  @media(max-width:520px) {
    .strip,.take,.protection,.advanced { padding:12px; }
    button,select,input[type=number] { min-height:36px; }
    .reset { margin-left:0; }
    .knobs { grid-template-columns:repeat(2,minmax(0,1fr)); }
  }
</style>
