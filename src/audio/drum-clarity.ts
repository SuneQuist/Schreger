// Only the two GM bass drums and two snares. The neighbouring side stick,
// clap and the rest of the kit must retain the bank's original response.
export function drumHit(key:number) {
  if (key===35 || key===36) return 'kick';
  if (key===38 || key===40) return 'snare';
}

export interface DrumClarity {
  amount:number;
  send:number;
}

export function drumClarity(value:number, direct=1):DrumClarity {
  const amount=Math.max(0,Math.min(1,value/100));
  // The shared synth reverb bypasses the Recording Space. At a distant
  // microphone it can overpower the delayed dry hit. Scale only the voice's
  // send, retaining the bank's per-key send, CC91 and its automation.
  const level=Math.max(0,Math.min(1,direct));
  return {amount,send:(1-.18*amount)*level**(2*amount)};
}

// A short presence lift driven by the sample itself. Two high-pass poles
// keep the fundamental out of the boost. Process *before* the original SF
// filter and volume envelope, so intentional dull or soft attacks still work.
export class DrumAttack {
  private age=0;
  private low=0;
  private smooth=0;
  private pole:number;
  private hold:number;
  private decay:number;
  private lift:number;
  private send:number;

  constructor(rate:number,key:number,settings:DrumClarity) {
    const kick=drumHit(key)==='kick';
    this.pole=1-Math.exp(-2*Math.PI*(kick?900:1550)/rate);
    this.hold=.004*rate;
    this.decay=1/((kick ? .022 : .015)*rate);
    this.lift=settings.amount*(kick ? 1.7 : .85);
    this.send=settings.send;
  }
  process(voice:{reverbGain?:number},count:number,buffer:Float32Array) {
    // SpessaSynth 4.4 initializes reverbGain *after* assignVoice, then
    // reads it after the oscillator. Apply exactly once per assignment.
    if (this.send!==1 && typeof voice.reverbGain==='number') {
      voice.reverbGain*=this.send;
      this.send=1;
    }
    for (let i=0;i<count;i++) {
      const sample=buffer[i];
      if (!this.age && Math.abs(sample)<.0001) continue;
      const remaining=1-Math.max(0,this.age++-this.hold)*this.decay;
      if (remaining<=0) return false;
      this.low+=this.pole*(sample-this.low);
      const edge=sample-this.low;
      this.smooth+=this.pole*(edge-this.smooth);
      buffer[i]+=this.lift*remaining*remaining*(edge-this.smooth);
    }
    return true;
  }
}
