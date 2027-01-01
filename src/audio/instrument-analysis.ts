import { INSTRUMENT_REVISION, readInstrumentProfile, type InstrumentProfile } from '../core/instrument-profile';
import { familyOf } from '../core/modelling';
import { patchId, type Patch, type Track } from '../core/project';
import type { Family } from '../core/families';
import { profileEpoch, readInstrumentCache, storeProfiles } from '../storage/preset-cache';
import { SharedProbes } from './shared-probes';

type Bank={id:string;data:Blob;presets?:readonly Patch[]};
export interface InstrumentDevice {
  profileBanks:readonly Bank[];
  generalDigest:string;
  voiceContext:{sampleRate:number};
}
export interface InstrumentProgress {
  stage:'cache'|'sampling'|'refining'|'complete';
  done:number;total:number;cached:boolean;
}
export interface InstrumentJob {
  data:Blob;patch:Patch;digest:string;family:Family;rate:number;
}
export type InstrumentReply={progress:InstrumentProgress}|{profile?:InstrumentProfile}|{error:string};
type Report=(event:InstrumentProgress)=>void;

function runWorker(url:string,job:InstrumentJob,signal:AbortSignal,progress:Report) {
  signal.throwIfAborted();
  return new Promise<InstrumentProfile|undefined>((resolve,reject)=>{
    const worker=new Worker(url,{type:'module'});
    function stop() {
      signal.removeEventListener('abort',cancel);
      worker.terminate();
    }
    function cancel(){stop();reject(signal.reason);}
    signal.addEventListener('abort',cancel,{once:true});
    worker.onmessage=({data}:MessageEvent<InstrumentReply>)=>{
      if('progress' in data){progress(data.progress);return;}
      stop();
      if('error' in data)reject(Error(data.error));
      else resolve(data.profile);
    };
    worker.onerror=worker.onmessageerror=()=>{
      stop();reject(Error('Instrument analysis worker unavailable.'));
    };
    try{worker.postMessage(job);}
    catch(e){stop();reject(e);}
  });
}

type BankCache={
  values:Map<string,InstrumentProfile>;
  pending:SharedProbes<InstrumentProfile|undefined>;
  epoch:number;
};
const memory=new WeakMap<Blob,BankCache>();

// The engine authenticates each immutable bank on load. The digest covers
// sample data, zone ranges, roots, generators, modulators and their ordering.
// A resolved dry patch has no dependencies on mutable track or mixer effects.
export function instrumentCacheKey(job:InstrumentJob,url:string) {
  const {patch,rate,family,digest}=job;
  const worker=url.split('/').pop();
  return JSON.stringify(['instrument',INSTRUMENT_REVISION,digest,patchId(patch),patch.name,family,rate,worker]);
}

export async function analyzeInstrument(track:Track,device:InstrumentDevice,workerUrl:string,
  signal:AbortSignal,onProgress?:Report):Promise<InstrumentProfile|undefined> {
  signal.throwIfAborted();
  const bank=track.instrument.bankId??'generaluser';
  const source=device.profileBanks.find(b=>b.id===bank);
  const digest=bank==='generaluser'?device.generalDigest:bank;
  const id=patchId(track.instrument);
  const patch=source?.presets?source.presets.find(p=>patchId(p)===id):track.instrument;
  const rate=device.voiceContext.sampleRate;
  if(!source||!patch||!/^[a-f0-9]{64}$/.test(digest)||!Number.isInteger(rate)||rate<8000||rate>192000)return;
  const epoch=profileEpoch();
  const family=familyOf(track),data=source.data;
  const job={data,patch:{...patch},digest,rate,family};
  const key=instrumentCacheKey(job,workerUrl);
  const disk=/^instrument-worker-[\w-]{8,}\.js$/.test(workerUrl.split('/').pop()??'');
  function valid(raw:unknown) {
    const p=readInstrumentProfile(raw);
    if(p&&p.digest===digest&&p.rate===rate&&p.patch===id&&p.family===family)return p;
  }
  let cache=memory.get(data);
  if(!cache||cache.epoch!==epoch) {
    cache?.pending.clear();
    cache={values:new Map(),pending:new SharedProbes(),epoch};
    memory.set(data,cache);
  }
  const hit=cache.values.get(key);
  let cached=true;
  onProgress?.({stage:'cache',done:0,total:1,cached:!!hit});
  const result=hit??await cache.pending.run(key,signal,async(stop,notify)=>{
    if(disk){
      const p=valid(await readInstrumentCache(key).catch(()=>undefined));
      stop.throwIfAborted();
      if(p)return p;
    }
    const p=valid(await runWorker(workerUrl,job,stop,e=>notify(JSON.stringify(e))));
    stop.throwIfAborted();
    if(p&&disk&&epoch===profileEpoch()){
      await storeProfiles([{id:key,bank,created:Date.now(),value:p}],epoch).catch(()=>undefined);
    }
    return p;
  },message=>{
    cached=false;
    onProgress?.(JSON.parse(message) as InstrumentProgress);
  });
  signal.throwIfAborted();
  if(!result||epoch!==profileEpoch()||patchId(track.instrument)!==id||familyOf(track)!==family||
    device.voiceContext.sampleRate!==rate||device.profileBanks.find(b=>b.id===bank)?.data!==data||
    bank==='generaluser'&&device.generalDigest!==digest)return;
  if(!hit){
    if(cache.values.size>=32)cache.values.delete(cache.values.keys().next().value!);
    cache.values.set(key,result);
  }
  const n=result.regions.length;
  onProgress?.({stage:'complete',done:n,total:n,cached});
  // A mutable project object is never the cache's copy.
  return valid(result);
}
