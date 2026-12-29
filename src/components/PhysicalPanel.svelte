<script lang="ts">
  import { patchId, type Patch, type Track } from '../core/project';
  import { DEFAULT_ARTICULATION, type ArticulationSettings } from '../core/articulation';
  import { familyOf, newStringModel } from '../core/modelling';
  import { FAMILIES } from '../core/families';
  import PickupPanel from './PickupPanel.svelte';
  import { FRET_MATERIALS, fretDetailDefaults, defaultVibration, defaultFrets, MATERIALS, DEFAULT_PHYSICAL as defaults, materialPreset, eightStringBass,
    type MaterialId, type PhysicalSettings, type CompanionSettings } from '../core/physical';
  import AdvancedControls from './AdvancedControls.svelte';
  import SoundKnob from './SoundKnob.svelte';

  let { track, presets, mode, disabled, playing = false, onChange, onPreview }: {
    track: Track;
    presets: Patch[];
    mode: 'material' | 'strings' | 'contact';
    disabled: boolean;
    playing?: boolean;
    onChange: (value: ArticulationSettings) => void;
    onPreview?: (value: ArticulationSettings) => void;
  } = $props();

  let base = $derived(track.articulation ?? DEFAULT_ARTICULATION);
  let family=$derived(familyOf(track));
  let p = $derived(base.physical ?? { ...newStringModel(family), enabled:false });
  let c = $derived(p.companion);
  const fretDefaults=defaultFrets();
  let frets=$derived(p.frets ?? { ...fretDefaults, enabled:false });
  const fretControls=[
    ['hardness','Fret hardness'],['restitution','Restitution'],['friction','Fret friction'],
    ['direction','Strike direction'],['residual','Residual energy']
  ] as const;
  const fretDetailControls=[
    ['reboundTime','Rebound time','Lengthen the release of a compressed contact between fret and string.'],
    ['chatter','Fret chatter','Let the fret ring after a collision. A returning string can graze it again.'],
    ['texture','Attack texture','Bring out short bursts of grain during the strike and each fret impact.']
  ] as const;
  let choices = $derived(presets.filter(a => a.bankId === track.instrument.bankId && !a.isDrum));
  let sample = $derived(c.alternate ? patchId({ ...track.instrument, ...c.alternate }) : '');
  function update(patch: Partial<PhysicalSettings>, preview = false) {
    const physical = { ...p, enabled:true, ...patch };
    const next = { ...base, ...(physical.enabled && { enabled:true, blend:base.blend || ((patch.enabled || !p.enabled) ? DEFAULT_ARTICULATION.blend : 0) }), physical };
    (preview ? onPreview : onChange)?.(next);
  }
  function companion(patch: Partial<CompanionSettings>, preview = false) {
    update({ companion:{ ...c, ...patch } }, preview);
  }
  function alternate(id: string) {
    const patch = choices.find(a => patchId(a) === id);
    if (!patch) return companion({ alternate:undefined });
    const { name, bankMSB, bankLSB, program } = patch;
    companion({ alternate:{ name, bankMSB, bankLSB, program } });
  }
  const easyMaterial = new Set(['harmonics','decay','damping']);
  const material = [['stiffness','Stiffness'],['density','Density'],['damping','Material damping'],['roughness','Roughness'],
    ['hardness','Impact hardness'],['harmonics','Upper harmonics'],['decay','Harmonic decay'],['inharmonicity','Inharmonicity'],['resonance','Resonance']] as const;
  const strings = [['gauge','Gauge'],['tension','Tension'],['action','Action height'],['sympathy','Sympathy'],['pickup','Pickup position']] as const;
  const shared = [['position','Playing position'],['buzz','Fret buzz'],['damping','String damping']] as const;
  const contacts = [['hardness','Contact hardness'],['duration','Contact duration'],['displacement','Displacement'],['impact','Fret impact'],
    ['brightness','Noise brightness'],['tail','Noise duration'],['releaseNoise','Release noise']] as const;
  const partners = [
    ['interval','Interval',-24,24,1,' st'],['volume','Relative volume',0,100,1,'%'],['velocity','Velocity response',0,100,1,'%'],
    ['offset','Delay',0,40,.1,' ms'],['detune','Detune',-50,50,.1,' ct'],['duration','Duration',20,100,1,'%'],
    ['damping','Damping',0,100,1,'%'],['attack','Attack',0,100,1,'%'],['release','Release',0,100,1,'%'],
    ['pan','Pan',-100,100,1,''],['noise','Mechanical noise',0,100,1,'%']
  ] as const;
  const companionHints:Record<string,string> = {
    Detune:'Fine-tunes the companion for a gentle shimmer.',
    Attack:'Higher values make the companion fade in more gradually.',
    Release:'Higher values lengthen the fade after key-up.',
    Pan:'Moves the companion left or right.'
  };
  let locked = $derived(disabled || (playing && (!p.enabled || !base.enabled || (c.enabled && !!c.alternate))));
</script>

{#snippet knob(label:string, value:number, reset:number, set:(value:number, preview:boolean)=>void,
  min=0, max=100, step=1, unit='%',help?:string)}
  <SoundKnob {label} {help} {value} defaultValue={reset} {min} {max} {step} {unit} bipolar={label === 'Pan'}
    disabled={locked} onPreview={v=>set(v,true)} onChange={v=>set(v,false)} />
{/snippet}

{#snippet toolbar()}
  <div class="row">
    <label><input type="checkbox" checked={p.enabled && base.enabled} disabled={disabled || playing}
      onchange={e=>update({enabled:e.currentTarget.checked})} /> Physical model</label>
    <label>Quality
      <select value={p.quality} disabled={locked} onchange={e=>update({quality:e.currentTarget.value as PhysicalSettings['quality']})}>
        <option value="eco">Eco</option><option value="standard">Standard</option><option value="high">High</option>
      </select>
    </label>
    <button disabled={disabled || playing} onclick={()=>update(newStringModel(family))}>Load {FAMILIES.find(v=>v.id===family)?.label} model</button>
    {#if family==='bass'}
      <button disabled={disabled || playing} onclick={()=>update({...eightStringBass(),frets:defaultFrets(),vibration:defaultVibration()})}>Eight-string bass</button>
    {/if}
  </div>
  <small>
    {#if playing && locked}Stop playback to change the model or sampled pairs.
    {:else if p.enabled && base.enabled && base.blend}Changes start on the next strike. Strings already ringing keep their sound.
    {:else if p.enabled && !base.blend}Raise Simulation blend in Articulation to hear the string model.
    {:else}Adjusting these controls enables the physical model. Use Articulation to bypass all simulation.{/if}
  </small>
  <small>Higher quality keeps more overtones and uses more processing power.
    {#if p.enabled && !p.vibration?.enabled}Classic uses a sparse upper register. Enable Evolving harmonics in Strings for a lifted Pop and denser overtones.{/if}</small>
{/snippet}

{#snippet materialPicker()}
  <label>Material
    <select value={p.material.preset} disabled={locked} onchange={e=>{
      const id=e.currentTarget.value as MaterialId;
      update({ material:id === 'custom' ? {...p.material,preset:id} : materialPreset(id) });
    }}>
      {#each MATERIALS as m}<option value={m.id}>{m.label}</option>{/each}
    </select>
  </label>
{/snippet}

<section aria-label={mode === 'strings' ? 'String construction' : mode === 'contact' ? 'Physical contact' : 'Material model'}>
  {#if mode === 'contact'}
    <AdvancedControls label="Contact and release">
      {@render toolbar()}
      <div class="physical-knobs">
        {#each contacts as [key,label]}
          {@render knob(label,p.contact[key],defaults.contact[key],(v,live)=>update({contact:{...p.contact,[key]:v}},live))}
        {/each}
      </div>
    </AdvancedControls>
  {:else}
    {@render toolbar()}
    <div class="row divided">
      {@render materialPicker()}
      {#if mode === 'strings'}
        <label>Winding
          <select value={p.strings.winding} disabled={locked} onchange={e=>update({strings:{...p.strings,winding:e.currentTarget.value as PhysicalSettings['strings']['winding']}})}>
            <option value="round">Roundwound</option><option value="flat">Flatwound</option>
            <option value="half">Half-round</option><option value="plain">Plain</option>
          </select>
        </label>
      {/if}
    </div>
    {#if mode === 'material'}
      <small>Choose a material to set the attack and ringing tone. Blend at 100% replaces the main SoundFont voice.{#if c.enabled && c.alternate} The companion still uses its own sample. Choose Model only in Reference to isolate the strings.{/if}</small>
      <div class="physical-knobs">
        {@render knob('Simulation blend',base.blend,DEFAULT_ARTICULATION.blend,(v,live)=>
          (live ? onPreview : onChange)?.({...base,enabled:true,physical:{...p,enabled:true},blend:v}))}
        {#each material.filter(([key])=>easyMaterial.has(key)) as [key,label]}
          {@render knob(label,p.material[key],defaults.material[key],(v,live)=>update({material:{...p.material,preset:'custom',[key]:v}},live))}
        {/each}
      </div>
      <AdvancedControls label="Advanced material properties">
        <div class="physical-knobs">
          {#each material.filter(([key])=>!easyMaterial.has(key)) as [key,label]}
            {@render knob(label,p.material[key],defaults.material[key],(v,live)=>update({material:{...p.material,preset:'custom',[key]:v}},live),
              0,100,1,'%',key==='resonance'?'Stronger resonance keeps the string ringing longer.':undefined)}
          {/each}
        </div>
      </AdvancedControls>
    {:else}
      <small>Material shapes the ringing tone. Flat winding softens the highs and reduces finger noise.</small>
      <div class="physical-knobs">
        {#each strings.filter(([key])=>key==='gauge'||key==='action') as [key,label]}
          {@render knob(label,p.strings[key],defaults.strings[key],(v,live)=>update({strings:{...p.strings,[key]:v}},live))}
        {/each}
        {#each shared as [key,label]}
          {@render knob(label,base[key],DEFAULT_ARTICULATION[key],(v,live)=>
            (live ? onPreview : onChange)?.({...base,enabled:true,physical:{...p,enabled:true},[key]:v}))}
        {/each}
      </div>
      <AdvancedControls label="Advanced string construction">
        <div class="physical-knobs">
          {#each strings.filter(([key])=>key!=='gauge'&&key!=='action') as [key,label]}
            {@render knob(key==='pickup'&&family!=='bass'&&family!=='electric'?'Listening point':label,
              p.strings[key],defaults.strings[key],(v,live)=>update({strings:{...p.strings,[key]:v}},live))}
          {/each}
          {@render knob('Scale length',p.strings.scale,34,(v,live)=>update({strings:{...p.strings,scale:v}},live),20,40,.1,' in')}
        </div>
      </AdvancedControls>
      <PickupPanel {p} {family} disabled={locked} {update} />
      <div class="row divided">
        <label><input type="checkbox" checked={frets.enabled} disabled={locked}
          onchange={e=>update({frets:{...frets,enabled:e.currentTarget.checked}})} /> Dynamic fret contact</label>
        {#if frets.enabled}
          <label>Fret material
            <select value={frets.material} disabled={locked} onchange={e=>update({frets:{...frets,material:e.currentTarget.value as typeof frets.material}})}>
              {#each FRET_MATERIALS as id}<option value={id}>{id[0].toUpperCase()+id.slice(1)}</option>{/each}
            </select>
          </label>
        {/if}
      </div>
      {#if frets.enabled}
        <small>Lower action or pull the string further to reach the frets. Fret material changes the rebound.</small>
        <AdvancedControls label="Advanced fret contact">
          <div class="physical-knobs">
            {#each fretControls as [key,label]}
              {@render knob(label,frets[key],fretDefaults[key],(v,live)=>update({frets:{...frets,[key]:v}},live))}
            {/each}
            {#each fretDetailControls as [key,label,help]}
              {@render knob(label,frets[key] ?? fretDetailDefaults[key],fretDetailDefaults[key],
                (v,live)=>update({frets:{...frets,[key]:v}},live),0,100,1,'%',help)}
            {/each}
          </div>
        </AdvancedControls>
      {:else}
        <small>Enable contact to let the frets push back on the string during hard strikes.</small>
      {/if}
      <div class="row divided">
        <label><input type="checkbox" checked={c.enabled} disabled={locked}
          onchange={e=>companion({enabled:e.currentTarget.checked})} /> Companion strings</label>
        {#if c.enabled}
          <label>Per string
            <select value={c.count} disabled={locked} onchange={e=>companion({count:+e.currentTarget.value})}>
              {#each [1,2,3] as n}<option value={n}>{n}</option>{/each}
            </select>
          </label>
          <label>Companion material
            <select value={c.material} disabled={locked} onchange={e=>companion({material:e.currentTarget.value as MaterialId})}>
              {#each MATERIALS as m}<option value={m.id}>{m.id === 'custom' ? 'Follow main' : m.label}</option>{/each}
            </select>
          </label>
          <label>Strike
            <select value={c.strike} disabled={locked} onchange={e=>companion({strike:e.currentTarget.value as CompanionSettings['strike']})}>
              <option value="shared">Follow main</option>
              {#each ['Finger','Pick','Slap','Pop','Tap'] as name}<option value={name.toLowerCase()}>{name}</option>{/each}
            </select>
          </label>
          <label>Companion voice
            <select value={sample} disabled={disabled || playing} onchange={e=>alternate(e.currentTarget.value)}>
              <option value="">Modelled string</option>
              {#each choices as a}<option value={patchId(a)}>{a.name} · {a.bankMSB}/{a.bankLSB}/{a.program}</option>{/each}
            </select>
          </label>
        {/if}
      </div>
      {#if c.enabled}
        <small>Per string sets how many partners play. Strike sets their attack. Companion material colours the modelled tone.</small>
        <small>{#if c.alternate}The alternate preset plays on separate attacks in playback and WAV. Auditions and connected gestures use modelled strings.
          {:else}Velocity at 50% follows the main string. A dead note mutes the whole pair.{/if}</small>
        {#snippet companionControls(advanced:boolean)}
          <div class="physical-knobs">
            {#each partners.filter(([key])=>['interval','volume'].includes(key)!==advanced) as [key,label,min,max,step,unit]}
              {@render knob(label,c[key],defaults.companion[key],(v,live)=>companion({[key]:v},live),min,max,step,unit,companionHints[label])}
            {/each}
          </div>
        {/snippet}
        {@render companionControls(false)}
        <AdvancedControls label="Advanced companion settings">
          {@render companionControls(true)}
        </AdvancedControls>
      {:else}
        <small>Adds one or more strings that sound alongside each main string.</small>
      {/if}
    {/if}
  {/if}
</section>

<style>
  section { min-width:0; margin-top:8px; padding:12px; background:#222; border:1px solid #393939; }
  .row, label { display:flex; flex-wrap:wrap; align-items:center; gap:7px; min-width:0; }
  .row { gap:10px 20px; margin:4px 0 8px; }
  .divided { border-top:1px solid #444; padding-top:12px; margin-top:14px; }
  label { font-size:13px; }
  select { min-width:0; max-width:100%; }
  small { display:block; line-height:1.55; color:#bfbfbf; }
  .physical-knobs { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(118px,100%),1fr)); gap:18px 8px; margin:16px 0 5px; }
  .physical-knobs :global(.knob-label) { display:flex; align-items:end; min-height:2.4em; line-height:1.2; }
  @media(max-width:640px) { select, button { min-height:38px; } }
</style>
