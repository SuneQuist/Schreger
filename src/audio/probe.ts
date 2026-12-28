import type { BassProbe } from './bass-model';

// Offline only. Streams are kept on one clock, with the same setup lead as the WAV.
// One transferred message per processor, never a message or allocation per sample.
export type Pair = Float32Array[];
export interface ProbeRequest { type:'inspect'; end:number; port: MessagePort }
export interface SynthProbe extends BassProbe {
  samples: Pair;
  mechanical: Pair;
  model: Pair;
  combined: Pair;
  sampleAttacks: number;
}
export interface DynamicsProbe { eq: Pair; compressor: Pair }
export const pair = (frames:number):Pair=>[new Float32Array(frames),new Float32Array(frames)];

export function finishProbe(request:ProbeRequest, buffers:object) {
  const transfers:ArrayBuffer[]=[];
  for(const rows of Object.values(buffers))
    if(Array.isArray(rows)) for(const ch of rows) if(ch instanceof Float32Array) transfers.push(ch.buffer as ArrayBuffer);
  request.port.postMessage(buffers, transfers);
  request.port.close();
}

export class SynthTrace {
  readonly data:SynthProbe;
  constructor(readonly request:ProbeRequest){
    const end=request.end;
    this.data={free:pair(end),vibration:pair(end),pickup:pair(end),circuitIn:pair(end),excitation:[],
      samples:pair(end),mechanical:pair(end),model:pair(end),combined:pair(end),sampleAttacks:0};
  }

  // At this point the synth still owns both dry channels and the effect returns.
  soundfont(output:Pair,offset:number,start:number,count:number){
    for(let c=0;c<2;c++) for(let i=start;i<start+count;i++) this.data.samples[c][offset+i]=output[c][i];
  }

  sum(outputs:Pair[], slots:Set<number>, offset:number, start:number, count:number, final:boolean){
    const p=this.data;
    for(let c=0;c<2;c++) for(let i=start;i<start+count;i++){
      let total=outputs[0][c][i];
      for(const slot of slots) total+=outputs[slot][c][i];
      const j=offset+i;
      if(final){
        p.combined[c][j]=total;
        p.model[c][j]=total-p.mechanical[c][j];
      } else p.mechanical[c][j]=total;
    }
  }
}
