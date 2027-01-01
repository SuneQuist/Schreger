import { validProfile, type PresetProfile } from '../audio/preset-profile';

import type { InstrumentProfile } from '../core/instrument-profile';

let epoch=0;
export const profileEpoch=()=>epoch;

const DB='schreger-preset-profiles';
const STORE='profiles';
const LIMIT=6000;
export type ProfileRecord={id:string;bank:string;created:number;value:PresetProfile|null};
function open():Promise<IDBDatabase>{
  return new Promise((resolve,reject)=>{
    const req=indexedDB.open(DB,1);
    let blocked=false;
    req.onupgradeneeded=()=>{
      const store=req.result.createObjectStore(STORE,{keyPath:'id'});
      store.createIndex('bank','bank');
      store.createIndex('created','created');
    };
    req.onblocked=()=>{blocked=true;reject(Error('Preset storage is busy.'));};
    req.onerror=()=>reject(req.error);
    req.onsuccess=()=>{
      const db=req.result;
      if(blocked){db.close();return;}
      db.onversionchange=()=>db.close();
      resolve(db);
    };
  });
}
async function request(mode:IDBTransactionMode,run:(s:IDBObjectStore)=>void){
  const db=await open();
  try{
    await new Promise<void>((resolve,reject)=>{
      const tx=db.transaction(STORE,mode);
      tx.oncomplete=()=>resolve();
      tx.onabort=()=>reject(tx.error??Error('Preset storage unavailable.'));
      tx.onerror=()=>reject(tx.error);
      try{run(tx.objectStore(STORE));}catch(e){tx.abort();reject(e);}
    });
  }finally{db.close();}
}
export async function readProfiles(keys:string[]){
  const found=new Map<string,PresetProfile|null>();
  await request('readonly',store=>{
    for(const key of keys){
      const req=store.get(key);
      req.onsuccess=()=>{
        const row=req.result as ProfileRecord|undefined;
        if(row?.id===key&&validProfile(row.value))found.set(key,row.value);
      };
    }
  });
  return found;
}
export async function readInstrumentCache(id:string):Promise<unknown>{
  let value:unknown;
  await request('readonly',store=>{
    const row=store.get(id);
    row.onsuccess=()=>{if(row.result?.id===id)value=row.result.value;};
  });
  return value;
}

type InstrumentRow={id:string;bank:string;created:number;value:InstrumentProfile};
export async function storeProfiles(rows:(ProfileRecord|InstrumentRow)[],expectedEpoch=epoch){
  if(!rows.length)return;
  await request('readwrite',store=>{
    if(epoch!==expectedEpoch)return;
    for(const row of rows)store.put(row);
    const count=store.count();
    count.onsuccess=()=>{
      let remove=count.result-LIMIT;
      if(remove<=0)return;
      const oldest=store.index('created').openKeyCursor();
      oldest.onsuccess=()=>{
        const cur=oldest.result;
        if(cur&&remove-- >0){store.delete(cur.primaryKey);cur.continue();}
      };
    };
  });
}
export async function clearProfiles(bank?:string){
  epoch++;
  await request('readwrite',store=>{
    if(!bank){store.clear();return;}
    const keys=store.index('bank').openKeyCursor(IDBKeyRange.only(bank));
    keys.onsuccess=()=>{
      const cur=keys.result;
      if(cur){store.delete(cur.primaryKey);cur.continue();}
    };
  });
}
