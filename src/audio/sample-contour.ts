import { GestureVoice } from './gesture-voice';
import { ContourBlock, ContourVoice } from './contour-voice';
import { DrumAttack, type DrumClarity } from './drum-clarity';
import type { Touch } from './feel';

interface Oscillator {
  process(count:number, tuningRatio:number, buffer:Float32Array):boolean;
}
interface SampleVoice {
  oscillators:Record<string,Oscillator> | Oscillator[];
  reverbGain?:number;
}
interface VoicePool { assignVoice():SampleVoice }
interface ActiveContour { gesture?:Touch['gesture']; key:number; settings?:Touch['contour']; fingerprint?:Touch['fingerprint']; velocity?:number; excitation?:Touch['excitation']; drums?:DrumClarity; offsetFrames?:number }
interface VoiceState { gesture?:GestureVoice; contour?:ContourVoice; attack?:DrumAttack }

// SpessaSynth 4.4 assigns a pooled voice before selecting its interpolation
// oscillator. Wrap its oscillators once, sharing one clock for that voice.
// Nothing is attached to a preset, sample data or a channel-wide effect.
export function installSampleContours(synth:unknown, rate:number, current:()=>ActiveContour|undefined) {
  const pool=synth as Partial<VoicePool>;
  if (typeof pool.assignVoice!=='function') return;
  const scratch=new ContourBlock();
  const moving=new Float32Array(128);
  const assign=pool.assignVoice.bind(pool);
  const states=new WeakMap<SampleVoice,VoiceState>();
  pool.assignVoice=()=>{
    const voice=assign();
    const active=current();
    let state=states.get(voice);
    if (!active) {
      if (state) state.gesture=state.contour=state.attack=undefined;
      return voice;
    }
    if (!state) {
      if (!voice.oscillators) return voice;
      const slot:VoiceState={};
      states.set(voice,slot);
      state=slot;
      for (const oscillator of new Set(Object.values(voice.oscillators))) {
        if (typeof oscillator?.process!=='function') continue;
        const process=oscillator.process.bind(oscillator);
        oscillator.process=(count,ratio,buffer)=>{
          const running=slot.gesture ? slot.gesture.render(count,ratio,buffer,process,moving) : process(count,ratio,buffer);
          if (slot.attack && !slot.attack.process(voice,count,buffer)) slot.attack=undefined;
          const contour=slot.contour;
          if (contour) {
            const data=scratch.data;
            for(let at=0;at<count;at+=data.length){
              const n=Math.min(data.length,count-at);
              if(n<16){
                for(let i=0;i<n;i++)buffer[at+i]=contour.process(buffer[at+i]);
                continue;
              }
              for(let i=0;i<n;i++)data[i]=buffer[at+i];
              contour.processBlock(scratch,n);
              for(let i=0;i<n;i++)buffer[at+i]=data[i];
            }
          }
          return running;
        };
      }
    }
    state.gesture=active.gesture ? new GestureVoice(active.gesture,rate,active.key) : undefined;
    state.attack=active.drums ? new DrumAttack(rate,active.key,active.drums) : undefined;
    state.contour=active.settings || active.fingerprint || active.excitation
      ? new ContourVoice(rate,active.key,active.settings,active.fingerprint,active.velocity,active.excitation,'sample',active.key,active.offsetFrames) : undefined;
    return voice;
  };
}
