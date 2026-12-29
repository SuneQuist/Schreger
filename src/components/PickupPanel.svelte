<script lang="ts">
  import { defaultVibration, pickupPreset, pickupDetailDefaults, PICKUPS, type Coil, type PhysicalSettings, type PickupSettings } from '../core/physical';
  import type { Family } from '../core/families';
  import AdvancedControls from './AdvancedControls.svelte';
  import SoundKnob from './SoundKnob.svelte';

  let { p, family, disabled, update }: {
    p: PhysicalSettings;
    family: Family;
    disabled: boolean;
    update: (patch: Partial<PhysicalSettings>, preview?: boolean) => void;
  } = $props();

  const initial = defaultVibration();
  let v = $derived(p.vibration ?? { ...initial, enabled:false });
  let e = $derived(p.electronics);
  let defaults = $derived(pickupPreset(e?.coil ?? 'single'));
  const controls = [
    ['blend','Neck blend',0,100,1,'%', 'Higher values favour the rounder neck pickup over the sharper bridge pickup.'],
    ['height','Pickup height',0,100,1,'%', 'Raising the pickup captures a louder signal and pulls harder on the string.'],
    ['angle','Pickup angle',-30,30,1,'°', 'Tilt the pickup to shift the harmonics sensed on the low and high strings.'],
    ['width','Sensing width',0,100,1,'%', 'Wider coils smooth out the shortest vibrations.'],
    ['magnet','Magnetic pull',0,100,1,'%', 'A stronger magnet slightly shifts the pitch and shortens the ring.'],
    ['resonance','Electrical resonance',0,100,1,'%', 'Raise the peak in the upper mids for a more pronounced bite.'],
    ['cable','Cable capacitance',50,1500,10,' pF', 'Higher values lower the bright peak, especially with passive pickups.'],
    ['tone','Pickup tone',0,100,1,'%', 'Turn down to soften the highs before the signal reaches the amp.'],
    ['volume','Pickup volume',0,100,1,'%', 'Adjust the electric string signal without changing the SoundFont level.']
  ] as const;

  const coilControls = [
    ['bridgeDistance','Bridge distance','Move the bridge coil farther from the string to soften its treble and magnetic pull.'],
    ['neckDistance','Neck distance','Move the neck coil farther from the string to soften its treble and magnetic pull.'],
    ['bridgeAperture','Bridge aperture','Widen the sensing field at the bridge to average out shorter waves.'],
    ['neckAperture','Neck aperture','Widen the sensing field at the neck to average out shorter waves.'],
    ['bridgeTone','Bridge tone','Reduce high frequencies from the bridge coil before blending.'],
    ['neckTone','Neck tone','Reduce high frequencies from the neck coil before blending.'],
    ['saturation','Magnetic saturation','Compress strong excursions separately at each pickup before the two signals mix.']
  ] as const;

  function adjust(patch: Partial<PickupSettings>, preview=false) {
    if (e) update({electronics:{...e,...patch}},preview);
  }
</script>

<div class="resonance">
  <div class="switches">
    <div>
      <label><input type="checkbox" checked={v.enabled} {disabled}
        onchange={ev=>update({vibration:{...v,enabled:ev.currentTarget.checked}})} /> Evolving harmonics</label>
      <small>Pop lifts the string and Slap drives it toward the frets. Turn off to use Classic.</small>
    </div>
    {#if family === 'bass' || family === 'electric'}
      <div>
        <label>Pickup preset
          <select {disabled} value={e?.coil ?? ''} onchange={ev=>{
            const coil=ev.currentTarget.value as Coil | '';
            update({electronics:coil ? pickupPreset(coil) : undefined});
          }}>
            <option value="">Original sensing</option>
            {#each PICKUPS as choice}<option value={choice.id}>{choice.label}</option>{/each}
          </select>
        </label>
        <small>Choose how the next string vibration becomes an electric signal.</small>
      </div>
    {/if}
  </div>
  {#if v.enabled}
    <AdvancedControls label="Advanced string coupling">
      <div class="knobs">
        <SoundKnob label="Bridge coupling" value={v.coupling} defaultValue={initial.coupling} min={0} max={100} unit="%" {disabled}
          help="Share more motion with the body and other ringing strings."
          onPreview={n=>update({vibration:{...v,coupling:n}},true)} onChange={n=>update({vibration:{...v,coupling:n}})} />
        {#if v.coupling}
          <SoundKnob label="Body tuning" value={v.body} defaultValue={initial.body} min={0} max={100} unit="%" {disabled}
            help="Raise the pitch that resonates most through the bridge."
            onPreview={n=>update({vibration:{...v,body:n}},true)} onChange={n=>update({vibration:{...v,body:n}})} />
        {/if}
      </div>
    </AdvancedControls>
  {/if}
  {#if e && (family === 'bass' || family === 'electric')}
    <AdvancedControls label="Advanced pickup circuit">
      <label><input type="checkbox" checked={e.active} {disabled}
        onchange={ev=>adjust({active:ev.currentTarget.checked})} /> Active electronics</label>
      <small>Buffer the pickup to keep more treble through long cables.</small>
      <div class="knobs">
        {#each controls as [key,label,min,max,step,unit,help]}
          <SoundKnob {label} {help} value={e[key]} defaultValue={defaults[key]} {min} {max} {step} {unit} {disabled}
            onPreview={n=>adjust({[key]:n},true)} onChange={n=>adjust({[key]:n})} />
        {/each}
      </div>
      <small>Neck blend sets how much each pickup contributes. Distance and aperture at 50% follow the common height and sensing width.</small>
      <div class="knobs">
        {#each coilControls as [key,label,help]}
          <SoundKnob {label} {help} value={e[key] ?? pickupDetailDefaults[key]} defaultValue={pickupDetailDefaults[key]}
            min={0} max={100} unit="%" {disabled}
            onPreview={n=>adjust({[key]:n},true)} onChange={n=>adjust({[key]:n})} />
        {/each}
      </div>
    </AdvancedControls>
  {/if}
</div>

<style>
  .resonance{margin:12px 0}
  .switches{display:flex;flex-wrap:wrap;gap:12px}
  .switches>div{flex:1 1 200px}
  label{display:flex;align-items:center;gap:7px;flex-wrap:wrap}
  small{display:block;color:var(--muted,#b9b9b9);margin-top:5px;font-size:12px}
  .knobs { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(118px,100%),1fr)); gap:18px 8px; margin:16px 0 5px; }
  .knobs :global(.knob-label) { display:flex; align-items:end; min-height:2.4em; line-height:1.2; }
</style>
