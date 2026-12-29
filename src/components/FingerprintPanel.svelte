<script module lang="ts">
  import type { Fingerprint } from '../core/fingerprint';
  // The Soundboard remounts this tab. Retain the current unsaved numbers
  // across comparisons, but discard them on a track switch or external edit.
  let pending: { owner:string; value:Fingerprint } | undefined;
</script>

<script lang="ts">
  import { onDestroy, onMount, untrack } from 'svelte';
  import { captureFingerprint, mergeFingerprints } from '../audio/fingerprint-analysis';
  import type { Clip } from '../audio/reference';
  import { readFingerprint, type Resonance } from '../core/fingerprint';
  import { noteName } from '../core/instruments';
  import type { Track } from '../core/project';
  import { formatNumber as fmt, readDisplayedNumber, readInteger } from '../ui/numbers';
  import { fingerprintStorageKey, readFingerprintPresets, updateFingerprintPreset,
    type FingerprintPreset } from '../ui/fingerprint-presets';

  let { track, reference, before, pitch, disabled, getBaseline, onPreview, onChange, selected:notePrint, removable, onRemoveLocal }:{
    track:Track;
    selected?:Fingerprint;
    removable:boolean;
    onRemoveLocal:()=>void;
    reference?:Clip;
    before?:Clip;
    pitch:number;
    disabled:boolean;
    getBaseline:()=>Promise<Clip>;
    onPreview?:(fingerprint:Fingerprint)=>Promise<void>;
    onChange:(fingerprint?:Fingerprint)=>void;
  }=$props();

  const controls:[keyof Resonance,string,number,number,number][] = [
    ['hz','Frequency · Hz',35,18000,1], ['db','Gain · dB',-12,12,.1], ['q','Q',.4,50,.1],
    ['decay','Decay · ms',5,1200,1], ['sensitivity','Sensitivity · %',0,100,1],
    ['follow','Pitch follow · %',0,100,1], ['key','Root key · MIDI',0,127,1]
  ];
  let owner=$derived(JSON.stringify([track.id,track.fingerprint]));
  let draft=$state.raw<Fingerprint>();
  let current=$derived(draft??track.fingerprint);
  let index=$state(0);
  let selected=$derived(current?.modes[index]);
  let busy=$state('');
  let blocked=$derived(disabled||!!busy);
  let ready=$derived(!!reference&&!!before);
  let message=$state('');
  let name=$state('');
  let presets=$state.raw<FingerprintPreset[]>([]);
  let stored=$derived(presets.find(p=>p.name===name.trim()));
  let job=0;

  $effect(()=>{
    const key=owner;
    untrack(()=>{
      if (pending?.owner!==key) pending=undefined;
      draft=pending?.value;
      index=0;
      name=busy=message='';
      job++;
    });
  });
  onDestroy(()=>{job++;});

  function update(value?:Fingerprint) {
    draft=value;
    pending=value ? {owner,value} : undefined;
    message='';
  }
  function changeMode(key:keyof Resonance,input:HTMLInputElement) {
    if (!current||!selected||blocked) return;
    const value=(key==='key'?readInteger:readDisplayedNumber)(input,selected[key]);
    const modes=current.modes.map((m,i)=>i===index?{...m,[key]:value}:m);
    update({...current,modes});
  }
  function removeMode() {
    if (!current||blocked||current.modes.length<2) return;
    const modes=current.modes.filter((_,i)=>i!==index);
    index=Math.min(index,modes.length-1);
    update({...current,modes});
  }
  function blend(value:number) {
    if (current&&!blocked) update({...current,blend:value});
  }
  function fail(error:unknown) {
    if (error instanceof Error && error.name==='AbortError') return;
    message=error instanceof Error ? error.message : 'Could not analyse this comparison.';
  }
  async function capture(add:boolean) {
    if (!reference||!before||blocked) return;
    const source=reference, b=before, key=pitch, original=current, id=++job;
    busy='Analysing resonance…';
    message='';
    try {
      // Always bypass existing fingerprints first, including local note overrides.
      const baseline=await getBaseline();
      if (id!==job) return;
      if (source!==reference||b!==before||key!==pitch) {
        message='The comparison changed. Compare audio again before capturing.';
        return;
      }
      const result=captureFingerprint(source,baseline,key);
      if (!result.modes.length) {
        message='No clear resonances found. Try a single held note and compare again.';
        return;
      }
      update(readFingerprint(add&&original ? mergeFingerprints(original,result) : result));
      index=0;
      message='Listen to the preview before applying it to the whole instrument.';
    } catch (e) { if (id===job) fail(e); }
    finally { if (id===job) busy=''; }
  }
  async function preview() {
    if (!onPreview||!current||blocked) return;
    const id=++job;
    busy='Rendering preview…';
    message='';
    try { await onPreview(readFingerprint(current)); }
    catch (e) { if (id===job) fail(e); }
    finally { if (id===job) busy=''; }
  }
  function apply(remove=false) {
    if (blocked||(!remove&&!draft)) return;
    const next=remove?undefined:readFingerprint(draft);
    onChange(next);
    index=0;
    update();
  }
  function refresh() {
    try { presets=readFingerprintPresets(); }
    catch { message='Local presets are unavailable. You can still apply settings to the project.'; }
  }
  onMount(()=>{
    refresh();
    const sync=(e:StorageEvent)=>{if(!e.key||e.key===fingerprintStorageKey)refresh();};
    window.addEventListener('storage',sync);
    return ()=>window.removeEventListener('storage',sync);
  });
  function write(remove=false) {
    if (!name.trim()||blocked||(!remove&&!current)) return;
    try {
      presets=updateFingerprintPreset(name,remove?undefined:current);
      if (remove) name='';
      message=remove?'Preset deleted. The instrument is unchanged.':'Fingerprint saved in this browser.';
    } catch {
      message=presets.length>=40&&!stored?'Delete one of the 40 presets first.':'Could not save local presets. Check this browser’s storage settings.';
    }
  }
  function recall() {
    if (!stored||blocked) return;
    update(readFingerprint(stored.fingerprint));
    index=0;
    message='Preset loaded for review. Apply it to change the instrument.';
  }
  const x=(hz:number)=>12+576*Math.log(hz/35)/Math.log(18000/35);
  const y=(db:number)=>49-db*3.25;
</script>

<details data-fingerprint>
  <summary>Instrument fingerprint · {draft?'Draft':current?.blend?fmt(current.blend)+'%':'Off'}</summary>
  <div class="content">
    {#if notePrint}
      <small>Selected notes have their own fingerprints. Preview plays the draft in isolation. After applying it, note fingerprints still take precedence.</small>
      <div class="row">
        <button disabled={blocked} onclick={()=>{update(readFingerprint(notePrint));index=0;}}>Load first note fingerprint</button>
        <button disabled={blocked||!removable} onclick={onRemoveLocal}>Clear selected fingerprints</button>
      </div>
    {/if}
    <small>Compare the same isolated note in A and B. Capture estimates how to boost or cut individual resonances to bring B closer to A. It bypasses existing fingerprints during analysis.</small>
    <div class="row">
      <button class="capture" disabled={blocked||!ready} onclick={()=>capture(false)}>Capture fingerprint</button>
      <button disabled={blocked||!ready||!current} onclick={()=>capture(true)}>Add reference</button>
      <small>{ready?'Comparing '+noteName(pitch):'Load a reference and choose Compare audio first.'}</small>
    </div>
    {#if current}
      <small>Capture starts a new draft. To combine several pitches, compare another recording and choose Add reference.</small>
      <div class="review">
        <div class="row summary">
          <strong>{current.count} reference{current.count===1?'':'s'} · {current.modes.length} resonance{current.modes.length===1?'':'s'}</strong>
          <span>{current.keys.map(noteName).join(' · ')}</span>
        </div>
        <label class="blend">
          <span>Fingerprint blend</span>
          <input type="range" aria-label="Fingerprint blend" min="0" max="100" step="1" value={current.blend} disabled={blocked}
            oninput={e=>blend(+e.currentTarget.value)} />
          <span>{fmt(current.blend)}%</span>
        </label>
        <div class="map">
          <svg role="img" aria-label="Resonance gain by frequency. Boosts above zero, cuts below." viewBox="0 0 600 98" preserveAspectRatio="none">
            {#each [50,100,200,500,1000,2000,5000,10000] as hz}
              <line x1={x(hz)} x2={x(hz)} y1="0" y2="98" stroke="#323b39"/>
            {/each}
            <line x1="0" x2="600" y1="49" y2="49" stroke="#73807d"/>
            {#each current.modes as mode,i}
              <g opacity={index===i?1:.7} stroke={mode.db>=0?'#89d9ca':'#ebbd7a'}>
                <line x1={x(mode.hz)} x2={x(mode.hz)} y1="49" y2={y(mode.db)} stroke-width={index===i?4:2}/>
                <circle cx={x(mode.hz)} cy={y(mode.db)} r={index===i?6:4} fill={index===i?'#fff':'#202624'} stroke-width="2"/>
              </g>
            {/each}
          </svg>
          <div class="scale"><span>35 Hz</span><span>Frequency · log scale</span><span>18 kHz</span></div>
        </div>
        <div class="bands" role="group" aria-label="Select resonance">
          {#each current.modes as mode,i}
            <button type="button" aria-pressed={i===index} data-resonance={i} disabled={blocked}
              onclick={()=>index=i}>
              <span>{fmt(mode.hz)} Hz</span>
              <span class={{cut:mode.db<0}}>{mode.db>=.005?'+':''}{fmt(mode.db)} dB</span>
            </button>
          {/each}
        </div>
        {#if selected}
          <div class="row">
            <strong>Resonance {index+1} · {noteName(selected.key)}</strong>
            <button class="right" disabled={blocked||current.modes.length<2} onclick={removeMode}>Remove resonance</button>
          </div>
          <div class="fields">
            {#each controls as [key,label,min,max,step]}
              <label>{label}
                <input type="number" {min} {max} {step} disabled={blocked} value={fmt(selected[key])}
                  onchange={e=>changeMode(key,e.currentTarget)}/>
              </label>
            {/each}
          </div>
          <small>Higher Q narrows the band. Sensitivity controls how the playing strength affects it. At 0% pitch follow the frequency stays fixed. At 100% it follows the notes from the root key.</small>
        {/if}
      </div>
      <div class="row">
        {#if onPreview}<button disabled={blocked||!ready} onclick={preview}>Preview fingerprint</button>{/if}
        <button class="primary" disabled={blocked||!draft} onclick={()=>apply()}>Apply fingerprint</button>
        <button disabled={blocked||!draft} onclick={()=>{index=0;update();}}>Reset edits</button>
        {#if track.fingerprint}<button disabled={blocked} onclick={()=>apply(true)}>Remove fingerprint</button>{/if}
      </div>
    {/if}
    <div class="presets">
      <div class="row">
        <label>Fingerprint name<input placeholder="My fingerprint" type="text" maxlength="48" bind:value={name} disabled={blocked}/></label>
        <button disabled={blocked||!current||!name.trim()} onclick={()=>write()}>{stored?'Replace fingerprint preset':'Save fingerprint preset'}</button>
      </div>
      {#if presets.length}
        <div class="row">
          <label>Saved fingerprints
            <select disabled={blocked} value={stored?.name??''} onchange={e=>name=e.currentTarget.value}>
              <option value="">Select a preset</option>
              {#each presets as p}<option value={p.name}>{p.name}</option>{/each}
            </select>
          </label>
          <button disabled={blocked||!stored} onclick={recall}>Load fingerprint</button>
          <button disabled={blocked||!stored} onclick={()=>write(true)}>Delete preset</button>
        </div>
      {/if}
      <small>Presets save the settings in this browser. The fingerprint never stores your recording.</small>
    </div>
    {#if busy||message}<small role="status">{busy||message}</small>{/if}
  </div>
</details>

<style>
  details{min-width:0;background:#282c2c;border:1px solid #414a48;padding:0 10px 9px;line-height:1.45}
  summary{cursor:pointer;padding-top:9px;color:#bfdfd9}
  .content,.review,.presets{display:grid;grid-template-columns:minmax(0,1fr);gap:10px;min-width:0}
  .content{margin-top:10px}
  .review{background:#202423;padding:10px;border-top:2px solid #89d9ca}
  .presets{border-top:1px solid #434c49;padding-top:10px}
  .row,.blend,.scale{display:flex;align-items:center;gap:6px 10px;flex-wrap:wrap}
  .summary,.scale{justify-content:space-between}
  .summary,.blend span:last-child{color:#a6e3d6;overflow-wrap:anywhere}
  strong{font-weight:550}
  .blend input{flex:1 1 90px;min-height:26px;margin:0;accent-color:#89d9ca}
  .blend span:last-child{min-width:40px;text-align:right}
  .map{background:#191d1c}
  svg{display:block;width:100%;height:90px}
  .scale{color:#bbb;font-size:11px;padding:3px 6px}
  .bands,.fields{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(126px,100%),1fr));gap:7px}
  .bands{grid-template-columns:repeat(auto-fit,minmax(min(96px,100%),1fr))}
  .bands button{display:grid;padding:5px 3px;line-height:1.4;background:#292d2c}
  .bands span:last-child{font-size:12px;color:#89d9ca}
  .bands .cut:last-child{color:#ebbd7a}
  button[aria-pressed=true],.capture{background:#324641;border-color:#587d74;color:#b5eddf}
  .bands button[aria-pressed=true]{background:#324641;outline:1px solid #89d9ca}
  label:not(.blend){display:grid;gap:4px;min-width:0}
  .right{margin-left:auto}
  .presets .row{align-items:flex-end}
  .presets label{flex:1 1 170px}
  input,select,button{font-size:13px;min-width:0;min-height:32px;max-width:100%;overflow-wrap:anywhere}
  input:not([type=range]),select{width:100%}
  small{color:#c3cecb;font-size:12px;overflow-wrap:anywhere}
  [role=status]{color:#a6e3d6}
  @media(pointer:coarse){button,input,select{min-height:38px}}
</style>
