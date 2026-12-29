import { AUTOMATION_PARAMETERS, baseValue, hasAutomation } from '../core/automation';
import { cleanMix } from '../core/mix';
import type { Track } from '../core/project';
import type { MatchField } from './match-fields';

// Only instrument controls. Reference can listen through the master bus and
// Recording Space without granting the matcher permission to rewrite either.
export function effectControls(track: Track): MatchField[] {
  const fields: MatchField[] = [];
  const sound = ['tone','resonance','attack','decay','release','reverb','chorus','echo'] as const;
  for (const key of sound) {
    if (hasAutomation(track,key)) continue;
    const { label, min, max, step, unit } = AUTOMATION_PARAMETERS[key];
    const panel = key === 'reverb' || key === 'chorus' || key === 'echo' ? 'Sound' : 'Shaping';
    fields.push({
      id:key === 'tone' ? key : 'sound.'+key, label, panel, stage:'shaping', note:false,
      value:baseValue(track.sound,key), min, max, step, unit,
      set:(t,value)=>({...t,sound:{...t.sound,[key]:value}})
    });
  }

  const fx = track.mixEffects ?? cleanMix;
  // Do not turn Clean into Tape or Amp. Body and harmonic saturation have
  // separate paths that are still audible in Clean. List the noise controls
  // even at zero level so the user can lock them before trying any changes.
  const inserts = [
    ['blend','Blend'], ['drive','Drive'], ['body','Body'], ['harmonics','Harmonic saturation'],
    ['cabinet','Cabinet'], ['room','Room'], ['noise','Noise level'],
    ['brightness','Noise brightness'], ['tail','Noise tail'],
    ['transformer','Transformer'], ['grain','Tape texture'], ['drift','Level drift']
  ] as const;
  for (const [key,label] of inserts) {
    if ((key === 'drive' || key === 'blend') && fx.model === 'clean') continue;
    // Analogue texture is opt-in, independently for each knob.
    if ((key === 'transformer' || key === 'grain' || key === 'drift') && !fx[key]) continue;
    const fallback = key === 'brightness' || key === 'tail' ? 50 : 0;
    fields.push({
      id:'effects.'+key, label, panel:'Effects', stage:'effects', note:false,
      value:fx[key] ?? fallback, min:0, max:100, step:1, unit:'%',
      set:(t,value)=>({...t,mixEffects:{...(t.mixEffects ?? cleanMix),[key]:value}})
    });
  }

  const processing = fx.processing;
  if (!processing) return fields;

  // Make a flat bell/shelf audible before probing frequency and bandwidth.
  // High-pass, low-pass and notch filters never use their stored gain.
  const bandControls = [
    ['gain','Gain',-18,18,.1,' dB'], ['frequency','Frequency',20,20000,1,' Hz'], ['q','Q',.1,18,.01,'']
  ] as const;
  if (processing.eq.enabled) {
    for (const [index,band] of processing.eq.bands.entries()) {
      if (!band.enabled) continue;
      for (const [key,label,min,max,step,unit] of bandControls) {
        if (key === 'gain' && band.type !== 'bell' && !band.type.endsWith('shelf')) continue;
        fields.push({
          id:'eq.'+(index+1)+'.'+key, label:'Band '+(index+1)+' · '+label, panel:'EQ', stage:'mix', note:false,
          value:band[key], min, max, step, unit, log:key !== 'gain',
          set:(t,value)=>{
            const current = t.mixEffects?.processing;
            if (!current?.eq.enabled || !current.eq.bands[index]?.enabled) return t;
            const bands = current.eq.bands.map((b,i)=>i === index ? {...b,[key]:value} : b);
            const eq = {...current.eq,bands};
            return {...t,mixEffects:{...t.mixEffects!,processing:{...current,eq}}};
          }
        });
      }
    }
  }

  // Preserve the user's makeup, auto gain and bypass choices.
  const dynamics = [
    ['threshold','Threshold',-60,0,.1,' dBFS',false], ['ratio','Ratio',1,30,.1,':1',true],
    ['attack','Attack',.1,200,.1,' ms',true], ['release','Release',5,2000,1,' ms',true],
    ['knee','Knee',0,30,.1,' dB',false], ['mix','Wet mix',0,100,1,'%',false],
    ['sidechain','Sidechain HP',0,1000,1,' Hz',false]
  ] as const;
  if (processing.compressor.enabled) {
    for (const [key,label,min,max,step,unit,log] of dynamics) {
      fields.push({
        id:'compressor.'+key, label, panel:'Dynamics', stage:'mix', note:false,
        value:processing.compressor[key], min, max, step, unit, log,
        set:(t,value)=>{
          const current = t.mixEffects?.processing;
          if (!current?.compressor.enabled) return t;
          const compressor = {...current.compressor,[key]:value};
          return {...t,mixEffects:{...t.mixEffects!,processing:{...current,compressor}}};
        }
      });
    }
  }
  return fields;
}
