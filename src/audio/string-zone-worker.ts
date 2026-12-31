import type { Patch } from '../core/project';
import { soundFontId } from '../core/soundfont';
import { runChecks, type CheckJob } from './string-checks';

type Zones={type:'zones';bank:Blob;digest:string;patch:Patch;notes:{key:number;velocity:number}[];rate:number};
// One decode for the whole phrase. Subsequent jobs receive only PCM data.
// Terminating this worker also stops an in-progress spectrum sweep.
self.onmessage=async({data}:MessageEvent<Zones|CheckJob>)=>{
  try {
    if(data.type!=='zones'){
      self.postMessage(runChecks(data));
      return;
    }
    // Spectrum-only jobs do not need a synthesizer or a Vorbis decoder.
    const {openPresetSampler}=await import('./preset-sampler');
    const bytes=await data.bank.arrayBuffer();
    if(await soundFontId(bytes)!==data.digest)throw Error('Bank changed.');
    const sampler=await openPresetSampler(bytes,data.rate);
    try {self.postMessage(data.notes.map(n=>sampler.velocityZone(data.patch,n.key,n.velocity)));}
    finally {sampler.close();}
  }catch{self.postMessage(null);}
};
