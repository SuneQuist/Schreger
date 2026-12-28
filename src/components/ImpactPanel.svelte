<script lang="ts">
  import { DRUM_TECHNIQUES, defaultStruck, impactControls, impactFor,
    type ImpactSettings, type StruckSettings, type StruckFamily } from '../core/struck';
  import { noteName, percussionName } from '../core/instruments';
  import SoundKnob from './SoundKnob.svelte';

  let { family, settings, playing, disabled, selectedKey=$bindable(38), onChange, onPreview }:{
    family:StruckFamily;
    settings?:StruckSettings;
    playing:boolean;
    disabled:boolean;
    selectedKey:number;
    onChange:(s:StruckSettings)=>void;
    onPreview:(s:StruckSettings)=>void;
  }=$props();

  let defaults=$derived(defaultStruck(family));
  let current=$derived(settings ?? { ...defaults,enabled:false });
  let kit=$derived(family==='drums');
  let single=$state(false);
  let impact=$derived(kit && single ? impactFor(current,selectedKey) : current);
  let locked=$derived(disabled || !current.enabled);
  const description={
    piano:'Hard strikes compress the felt. Try a soft hammer and adjust the spread of the string unisons.',
    keys:'Choose a tine or reed and move the pickup closer for a stronger response.',
    drums:'Choose a key to audition. Edit the whole kit or give that key its own strike and damping.',
    metal:'Strike position changes which modes ring out. Increase damping for a shorter tail.'
  };
  function edit(patch:Partial<ImpactSettings>, live=false) {
    const next = kit && single
      ? {...current,overrides:{...current.overrides,[selectedKey]:{...impactFor(current,selectedKey),...patch}}}
      : {...current,...patch};
    (live ? onPreview : onChange)(next);
  }
  function inherit() {
    const overrides={...current.overrides};
    delete overrides[selectedKey];
    onChange({...current,overrides});
  }
</script>

<section aria-label="Impact model">
  <div class="row">
    <label><input type="checkbox" checked={current.enabled} disabled={disabled || playing}
      onchange={e=>onChange({...current,enabled:e.currentTarget.checked})} /> Impact simulation</label>
    <label>Quality
      <select value={current.quality} disabled={locked} onchange={e=>onChange({...current,quality:e.currentTarget.value as StruckSettings['quality']})}>
        <option value="eco">Eco</option><option value="standard">Standard</option><option value="high">High</option>
      </select>
    </label>
    {#if family==='keys'}
      <label>Exciter
        <select value={current.pickup} disabled={locked} onchange={e=>onChange({...current,pickup:e.currentTarget.value as StruckSettings['pickup']})}>
          <option value="tine">Tine</option><option value="reed">Reed</option>
        </select>
      </label>
    {/if}
  </div>
  <small>{description[family]}</small>
  {#if kit}
    <div class="row detail">
      <label>Drum key
        <select aria-label="Drum key" bind:value={selectedKey}>
          {#each Array.from({length:128},(_,i)=>i) as key}
            <option value={key}>{key} · {percussionName(key) ?? noteName(key)}{current.overrides?.[key] ? ' *' : ''}</option>
          {/each}
        </select>
      </label>
      <label><input type="checkbox" bind:checked={single} /> Edit this key only</label>
      <label>Technique
        <select value={impact.technique ?? 'normal'} disabled={locked} onchange={e=>edit({technique:e.currentTarget.value as ImpactSettings['technique']})}>
          {#each DRUM_TECHNIQUES as t}<option value={t.id}>{t.label}</option>{/each}
        </select>
      </label>
      <button onclick={inherit} disabled={locked || !current.overrides?.[selectedKey]}>Use kit settings</button>
    </div>
    <small>Keys marked * keep their own controls. Blend and quality apply to the entire kit. Names follow the General MIDI layout.</small>
  {/if}
  <div class="knobs">
    <SoundKnob label="Simulation blend" min={0} max={100} unit="%" disabled={locked} value={current.blend} defaultValue={defaults.blend}
      onPreview={blend=>onPreview({...current,blend})} onChange={blend=>onChange({...current,blend})}/>
    {#each impactControls(family) as [key,label]}
      <SoundKnob {label} min={0} max={100} unit="%" disabled={locked} value={impact[key]} defaultValue={defaults[key]}
        onPreview={value=>edit({[key]:value},true)} onChange={value=>edit({[key]:value})} />
    {/each}
  </div>
  <small>At 0% you hear the SoundFont. At 100% you hear only the model. Changes apply to the next attack.</small>
</section>
<style>
  section { min-width:0; background:#222; padding:13px; border:1px solid #393939; }
  .row, label { display:flex; flex-wrap:wrap; align-items:center; gap:7px; min-width:0; }
  .row { gap:10px 20px; margin-bottom:10px; }
  .detail { margin-top:12px; }
  label { font-size:13px; }
  select { min-width:0; max-width:100%; min-height:32px; }
  small { display:block; line-height:1.55; color:#bfbfbf; }
  .knobs { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(118px,100%),1fr)); gap:18px 8px; margin:14px 0; }
  .knobs :global(.knob-label) { display:flex; align-items:end; min-height:2.4em; line-height:1.2; }
</style>
