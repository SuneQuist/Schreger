import { GeneratorTypes, Modulator, BasicSoundBank, SoundBankLoader, SpessaSynthProcessor, type BasicPreset } from 'spessasynth_core';
import { installSampleContours } from './sample-contour';
import type { Contour } from '../core/contour';
import type { Patch } from '../core/project';
import { validateSoundFont } from '../core/soundfont';

type Address = Pick<Patch, 'bankMSB' | 'bankLSB' | 'program' | 'isDrum'>;
const address = (patch: Address) =>
  [patch.bankMSB, patch.bankLSB, patch.program, patch.isDrum].join('/');
const midi = (value: number) => Number.isInteger(value) && value >= 0 && value <= 127;

// Own one processor per bank in the analysis worker. Reuse its decoded samples
// across probes but never connect it to the live engine or an audio device.
export async function openPresetSampler(buffer: ArrayBuffer, rate: number) {
  validateSoundFont(buffer);
  if (!Number.isInteger(rate) || rate < 8000 || rate > 192000)
    throw Error('Unsupported preset analysis sample rate.');

  // Wait for the Vorbis decoder before accessing any compressed SF3 sample.
  await BasicSoundBank.ready;
  const synth = new SpessaSynthProcessor(rate, {
    eventsEnabled: false, effectsEnabled: false, decodedSampleBudget: 32 * 1024 * 1024
  });
  const patches = new Map<string, BasicPreset>();
  let closed = false;

  function close() {
    if (closed) return;
    closed = true;
    patches.clear();
    synth.destroy();
  }

  try {
    await synth.ready;
    const bank = SoundBankLoader.fromArrayBuffer(buffer);
    synth.soundBankManager.addSoundBank(bank, 'probe');
    // Match catalogOptions' first-entry rule for duplicate addresses. Program
    // change alone can substitute a bank-zero fallback for an absent address.
    for (const preset of bank.presets) {
      const id = address(preset);
      if (!patches.has(id)) patches.set(id, preset);
    }
    if (!patches.size) throw Error('SoundFont contains no presets.');
  } catch (error) {
    close();
    throw error;
  }

  // Inspect the actual selected zones. A change in the sample set is evidence
  // of a region boundary, not a claim about a discontinuity in its sound.
  function regions(patch: Patch, key: number, velocity: number) {
    const preset=patches.get(address(patch));
    if(!preset)throw Error('Preset address is absent from this SoundFont.');
    const voices=preset.getVoiceParameters(key,velocity);
    const samples=(k:number,v:number)=>preset.getVoiceParameters(k,v).map(p=>p.sample);
    const same=(a:typeof samplesAtKey,b:typeof samplesAtKey)=>a.length===b.length&&a.every(x=>b.includes(x));
    const samplesAtKey=voices.map(p=>p.sample);
    const adjacent=same(samplesAtKey,samples(key===127?126:key+1,velocity));
    let last=samples(key,32),changes=0;
    for(let v=36;v<=124;v+=4){
      const next=samples(key,v);
      if(!same(last,next))changes++;
      last=next;
    }
    const loops=voices.filter(p=>[1,3,4].includes(p.generators[GeneratorTypes.sampleModes]));
    // Exact local key and touch limits. Store region numbers only. A
    // different or empty set of actual samples is an interpolation barrier.
    const zones:number[][]=[];
    if(key>=4&&key<=124){
      let prior= samplesAtKey, group=-1;
      for(let k=key-4;k<=key+3;k++){
        const center=samples(k,96);
        if(k===key-4 || !same(prior,center))group++;
        prior=center;
        let lo=96,hi=96;
        if(center.length){
          while(lo>64&&same(center,samples(k,lo-1)))lo--;
          while(hi<120&&same(center,samples(k,hi+1)))hi++;
        }
        zones.push([group,lo,hi]);
      }
    }
    return {voices:voices.length,loops:loops.length,adjacent,changes,zones};
  }

  let active:{key:number;velocity:number;settings:Contour}|undefined;
  let installed=false;
  function render(patch: Patch, key: number, velocity: number, durationMs: number, releaseMs?:number, settings?:Contour) {
    if (closed) throw Error('Preset sampler is closed.');
    const frames = Math.round(rate * durationMs / 1000);
    if (!midi(key) || !midi(velocity) || !velocity || !Number.isSafeInteger(frames) ||
        frames < 1 || durationMs > 5000)
      throw Error('Invalid preset probe.');
    const preset = patches.get(address(patch));
    if (!preset) throw Error('Preset address is absent from this SoundFont.');

    const off=releaseMs===undefined?frames:Math.round(releaseMs*rate/1000);
    if(!Number.isSafeInteger(off)||off<=0||off>frames)throw Error('Invalid preset release.');
    const left = new Float32Array(frames);
    const right = new Float32Array(frames);
    const channel = patch.isDrum ? 9 : 0;
    const part = synth.midiChannels[channel];
    part.setDrums(patch.isDrum);
    part.preset = preset;

    // SpessaSynth 4.4 accumulates floating-point time even across reset().
    // A shifted time origin changes envelope and LFO boundaries. Its public
    // clock is read-only in TS but writable on the isolated processor in 4.4.
    // No MIDI events are queued here. Refuse an incompatible sampler version
    // rather than persist a profile that changes with probe order.
    if (synth.currentTime !== 0 && !Reflect.set(synth, 'currentTime', 0))
      throw Error('Cannot reset the preset analysis clock.');

    try {
      if(settings) {
        if(!installed) {
          installSampleContours(synth,rate,()=>active);
          installed=true;
        }
        active={key,velocity,settings};
      }
      synth.noteOn(channel, key, velocity);
      for(let offset=0;offset<frames;){
        if(offset===off)synth.noteOff(channel,key);
        const length=Math.min(128,(offset<off?off:frames)-offset);
        synth.process(left,right,offset,length);
        offset+=length;
      }
    } finally {
      // Silencing the voice instead of releasing it excludes release tails
      // from the next measurement. No effect or controller state is shared.
      active=undefined;
      part.stopAllNotes(true);
    }
    return { left, right };
  }

  // Contiguous velocity interval at this exact key. Compare both the
  // resolved samples and the zone generators, including coincident layers.
  function velocityZone(patch:Patch,key:number,velocity:number) {
    const preset=patches.get(address(patch));
    if(closed||!preset||!midi(key)||!midi(velocity)||!velocity)return;
    const at=preset.getVoiceParameters(key,velocity);
    if(!at.length)return;
    const same=(v:number)=>{
      const other=preset.getVoiceParameters(key,v);
      return other.length===at.length&&at.every((a,i)=>a.sample===other[i].sample&&
        a.generators.every((value,j)=>value===other[i].generators[j]));
    };
    let low=velocity,high=velocity;
    while(low>1&&same(low-1))low--;
    while(high<127&&same(high+1))high++;
    return {low,high};
  }
  // The velocity interval in a neighboring key may contain another
  // layer, even with identical endpoints. Verify its entire local rectangle.
  function zoneAt(patch:Patch,key:number,velocity:number) {
    const preset=patches.get(address(patch));
    if(closed||!preset||!midi(key)||!midi(velocity)||!velocity)return;
    const at=preset.getVoiceParameters(key,velocity);
    if(!at.length)return;
    const same=(k:number,v:number)=>{
      const other=preset.getVoiceParameters(k,v);
      return other.length===at.length&&at.every((a,i)=>{
        const b=other[i];
        return a.sample===b.sample&&a.generators.every((x,j)=>x===b.generators[j])&&
          a.modulators.length===b.modulators.length&&a.modulators.every((m,j)=>Modulator.isIdentical(m,b.modulators[j],true));
      });
    };
    let low=velocity,high=velocity,firstKey=key,lastKey=key;
    while(low>1&&same(key,low-1))low--;
    while(high<127&&same(key,high+1))high++;
    function covered(k:number) {
      if(!midi(k)||patch.isDrum||!same(k,velocity))return false;
      for(let v=low;v<=high;v++)if(v!==velocity&&!same(k,v))return false;
      return true;
    }
    while(firstKey>key-4&&covered(firstKey-1))firstKey--;
    while(lastKey<key+4&&covered(lastKey+1))lastKey++;
    const roots=at.map(p=>{
      const override=p.generators[GeneratorTypes.overridingRootKey];
      const root=override<0?p.sample.originalKey:override;
      return midi(root)?root:-1;
    });
    const root=roots.every(v=>v===roots[0])?roots[0]:-1;
    const stretch=Math.max(...roots.map(v=>v<0?0:Math.abs(key-v)));
    const loops=at.filter(p=>[1,3,4].includes(p.generators[GeneratorTypes.sampleModes])).length;
    return {key,firstKey,lastKey,velocity,low,high,voices:at.length,loops,root,stretch};
  }
  return { render, regions, velocityZone, zoneAt, close };
}
