<script lang="ts">
  import {defaultSustained,timbreKeys,type Sustained,type SustainedFamily} from '../core/sustained';
  import {FAMILIES} from '../core/families';
  import SoundKnob from './SoundKnob.svelte';
  let {family,settings,disabled,playing,onPreview,onChange}:{
    family:SustainedFamily;settings?:Sustained;disabled:boolean;playing:boolean;onPreview:(s:Sustained)=>void;onChange:(s:Sustained)=>void;
  }=$props();
  let name=$derived(FAMILIES.find(f=>f.id===family)?.label);
  let base=$derived(defaultSustained(family));
  let current=$derived(settings??{...base,enabled:false});
  let locked=$derived(disabled||!current.enabled);
  const fields:Record<SustainedFamily,[string,string][]>={
    bowed:[
      ['Bow speed','A faster stroke puts more energy into the string.'],
      ['Bow pressure','Higher pressure brings out bright, biting overtones.'],
      ['Contact position','Move away from the bridge to change which overtones ring.'],
      ['Bow friction','Adds a soft scrape at contact and through each stroke.'],
      ['Body resonance','Emphasises the warm body and upper ring of the violin family.']
    ],
    brass:[
      ['Breath pressure','Harder blowing makes the note louder and brighter.'],
      ['Embouchure','Tighter lips give high harmonics more bite.'],
      ['Tube colour','Shifts the strongest tube resonance up or down.'],
      ['Breath noise','Mixes turbulent air into the pitched buzz.'],
      ['Bell resonance','Emphasises the frequencies radiating from the bell.']
    ],
    flute:[
      ['Breath pressure','A stronger air jet produces a fuller tone.'],
      ['Jet brightness','Raises the whistle above a breathy fundamental.'],
      ['Air angle','Changes the balance of even and odd harmonics.'],
      ['Air leakage','Adds a soft rush of air to the pitched note.'],
      ['Bore resonance','Makes the upper register more prominent.']
    ],
    reed:[
      ['Breath pressure','Higher pressure drives the reed harder.'],
      ['Reed bite','Brings out the upper harmonics of the reed.'],
      ['Bore shape','Shift from hollow odd harmonics to a more open sound.'],
      ['Air leakage','Adds a quiet hiss to each note.'],
      ['Bore resonance','Emphasises the nasal ring of the air column.']
    ],
    freeReed:[
      ['Bellows pressure','More pressure makes the reed stronger and louder.'],
      ['Reed brightness','Lets more high overtones through.'],
      ['Reed shape','Changes which parts of the reed buzz stand out.'],
      ['Air leakage','Mixes in a little escaping air.'],
      ['Case resonance','Emphasises the midrange of the instrument.']
    ],
    voice:[
      ['Breath support','More air gives the vowel more strength.'],
      ['Vocal brightness','Lifts the higher harmonics of the sung pitch.'],
      ['Vowel','Move from oo through ah towards ee.'],
      ['Breathiness','Adds flowing air around the voice.'],
      ['Vowel focus','Makes the peaks that define each vowel stronger.']
    ],
    synth:[
      ['Oscillator level','Drive the oscillator for a stronger, brighter note.'],
      ['Filter cutoff','Open the filter to hear more high harmonics.'],
      ['Wave shape','Blend a bright saw wave into a hollow square wave.'],
      ['Noise','Add a small amount of filtered noise.'],
      ['Filter resonance','Emphasise the band around the cutoff.']
    ]
  };
  let labels=$derived([...fields[family],
    [family==='synth'?'Pitch drift':'Natural vibrato','Lets pitch and colour fluctuate gently after the attack.'],
    ['Release','Higher values let the note fade for longer after key up.']]);
  function preset(style:string){
    const dark=style==='soft';
    onChange(style==='default'?base:{...base,drive:dark?38:78,colour:dark?24:83,noise:dark?15:31,motion:dark?25:38});
  }
</script>

{#snippet knob(i:number)}
  <SoundKnob label={labels[i][0]} help={labels[i][1]} value={current[timbreKeys[i]]} min={0} max={100} unit="%"
    defaultValue={base[timbreKeys[i]]} disabled={locked} onPreview={v=>onPreview({...current,[timbreKeys[i]]:v})} onChange={v=>onChange({...current,[timbreKeys[i]]:v})}/>
{/snippet}
<section aria-label="Sustained voice">
  <div class="presets">
    <label><input type="checkbox" checked={current.enabled} disabled={disabled||playing}
      onchange={e=>onChange({...current,enabled:e.currentTarget.checked})}/> {name} simulation</label>
    <button disabled={disabled||playing && !current.enabled} onclick={()=>preset('default')}>Balanced</button>
    <button disabled={disabled||playing && !current.enabled} onclick={()=>preset('soft')}>Soft</button>
    <button disabled={disabled||playing && !current.enabled} onclick={()=>preset('bright')}>Bright</button>
  </div>
  <p>These presets enable a synthesised voice with a 50% blend. Changes affect the next notes on this instrument.
    {#if playing && !current.enabled}Pause to enable the model.{:else if family==='voice'}The voice approximates sung vowels without words.
    {:else if family!=='synth'}The model approximates excitation and resonances with evolving harmonics.{/if}</p>
  <div class="knobs">
    <SoundKnob label="Model blend" help="0% plays the SoundFont alone. 100% plays the model alone." value={current.blend}
      min={0} max={100} defaultValue={50} unit="%" disabled={locked} onPreview={v=>onPreview({...current,blend:v})} onChange={v=>onChange({...current,blend:v})}/>
    {@render knob(0)}{@render knob(1)}{@render knob(2)}
  </div>
  <details>
    <summary>Advanced · colour and movement</summary>
    <div class="knobs">{@render knob(3)}{@render knob(4)}{@render knob(5)}{@render knob(6)}</div>
  </details>
  <p>For a single note, use Combine in the piano roll. Linked pitches and bends use the model alone when enabled.</p>
</section>
<style>
  section{background:#222;border:1px solid #444;padding:14px;min-width:0}
  .presets,label{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
  button{min-height:34px}
  label{margin-right:auto}
  p{color:#c8c8c8;font-size:13px;line-height:1.55;max-width:76ch}
  .knobs{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(150px,100%),1fr));gap:10px}
  summary{cursor:pointer;padding:12px 0}
  details{border-top:1px solid #454545;margin-top:12px}
  @media(max-width:520px){.knobs{grid-template-columns:repeat(2,minmax(0,1fr))}}
</style>
