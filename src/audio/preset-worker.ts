import { soundFontId, validateSoundFont } from '../core/soundfont';
import { readProfiles, storeProfiles, type ProfileRecord } from '../storage/preset-cache';
import { openPresetSampler } from './preset-sampler';
import { PROFILE_VERSION, PROBE_RATE, profileKey, profileSignal, presetDetail, type BankJob, type BankReply, type ProfileRow } from './preset-profile';

// The production worker's content fingerprint also invalidates the schema
// when the sampler, its dependencies or the feature implementation change.
const version=PROFILE_VERSION+'/'+self.location.pathname.split('/').pop();
const send=(event:BankReply)=>self.postMessage(event);
async function run({bank,probes,refresh}:BankJob){
  const bytes=await bank.data.arrayBuffer();
  validateSoundFont(bytes);
  const digest=crypto.subtle?await soundFontId(bytes):'';
  if(bank.id!=='generaluser'&&bank.id!==digest)throw Error('SoundFont contents changed. Reimport this library.');
  let stored=!!digest;
  const rows:ProfileRow[]=bank.presets.map(patch=>({patch,profiles:[]}));
  const total=rows.length*probes.length;
  let cached=0,rendered=0,failed=0,done=0;
  let synth:Awaited<ReturnType<typeof openPresetSampler>>|undefined;
  try{
    // Bounded batches permit partial reuse after cancellation. A failing
    // storage API must never make audition or ranking depend on disk access.
    for(let start=0;start<rows.length;start+=20){
      const chunk=rows.slice(start,start+20);
      const tasks=chunk.flatMap(row=>probes.map((p,i)=>({row,p,i,id:profileKey(digest,row.patch,p,version)})));
      const hits=stored&&!refresh ? await readProfiles(tasks.map(t=>t.id)).catch(()=>{stored=false;return undefined;}) : undefined;
      const batch:ProfileRecord[]=[];
      for(const {row,p,i,id} of tasks){
        const hit=hits?.get(id);
        if(hit!==undefined&&(p.releaseMs===undefined||!hit||hit.detail)){row.profiles[i]=hit;cached++;}
        else {
          synth??=await openPresetSampler(bytes,PROBE_RATE);
          try{
            const sample=synth.render(row.patch,p.key,p.velocity,p.durationMs,p.releaseMs);
            const value=profileSignal({...sample,rate:PROBE_RATE},p.key);
            if(value&&p.releaseMs!==undefined){
              const repeat=synth.render(row.patch,p.key,p.velocity,150);
              value.detail=presetDetail({...sample,rate:PROBE_RATE},{...repeat,rate:PROBE_RATE},
                p.releaseMs,synth.regions(row.patch,p.key,p.velocity));
            }
            row.profiles[i]=value;
            // Silence at a valid address is a repeatable coverage gap.
            batch.push({id,bank:bank.id,created:Date.now(),value});
            rendered++;
          }catch{
            row.profiles[i]=null;
            failed++;
          }
        }
        if(++done%12===0 || done===total)send({kind:'progress',done,total});
      }
      if(stored)await storeProfiles(batch).catch(()=>{stored=false;});
    }
    send({kind:'complete',rows,rendered,cached,stored,digest,failed});
  }finally{synth?.close();}
}
self.onmessage=(event:MessageEvent<BankJob>)=>{
  void run(event.data).catch(e=>send({kind:'error',message:e instanceof Error?e.message:'Could not analyze this library.'}));
};
