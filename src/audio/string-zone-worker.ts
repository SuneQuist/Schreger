import type { Patch } from '../core/project';
import { soundFontId } from '../core/soundfont';
import { openPresetSampler } from './preset-sampler';

type Zones={type:'zones';bank:Blob;digest:string;patch:Patch;notes:{key:number;velocity:number}[];rate:number};
// One decode for the whole phrase. Keep each worker a single bundle for
// IIFE builds. PCM analysis runs separately without importing the sampler.
self.onmessage=async({data}:MessageEvent<Zones>)=>{
  try {
    if(data.type!=='zones')throw Error('Expected a SoundFont zone request.');
    const bytes=await data.bank.arrayBuffer();
    if(await soundFontId(bytes)!==data.digest)throw Error('Bank changed.');
    const sampler=await openPresetSampler(bytes,data.rate);
    try {self.postMessage(data.notes.map(n=>sampler.velocityZone(data.patch,n.key,n.velocity)));}
    finally {sampler.close();}
  }catch{self.postMessage(null);}
};
