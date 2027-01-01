import { soundFontId } from '../core/soundfont';
import type { InstrumentJob, InstrumentReply } from './instrument-analysis';
import { probeInstrument } from './instrument-probes';
import { openPresetSampler } from './preset-sampler';

const send=(event:InstrumentReply)=>self.postMessage(event);
self.onmessage=async({data}:MessageEvent<InstrumentJob>)=>{
  try{
    const buffer=await data.data.arrayBuffer();
    if(await soundFontId(buffer)!==data.digest)throw Error('SoundFont contents changed.');
    const sampler=await openPresetSampler(buffer,data.rate);
    try {
      const profile=probeInstrument(sampler,data.patch,data.family,data.digest,data.rate,
        (stage,done,total)=>send({progress:{stage,done,total,cached:false}}));
      send({profile});
    } finally {sampler.close();}
  }catch(e){send({error:e instanceof Error?e.message:'Instrument analysis failed.'});}
};
