import { layerContext,readRecovery,type Recovery } from '../core/layer-recovery';
import type { Track } from '../core/project';
import type { Gesture } from './layer-session';

// Per-tab, bounded and disposable. Do not retain decoded audio, project
// metadata, preset names or authored notes. A missing cache is always safe.
const storageKey='schreger.blend.fits.1';
const capacity=32;
type Entry=[string,Recovery|null];
function records():Entry[]{
  const rows=JSON.parse(sessionStorage.getItem(storageKey)??'[]');
  return Array.isArray(rows)?rows.slice(-capacity).filter(row=>
    Array.isArray(row)&&row.length===2&&typeof row[0]==='string'):[];
}

export function recallFit(key:string,t:Track,kind:Gesture,center:number,zones:number[][]){
  try{
    const hit=records().find(([id])=>id===key);
    if(!hit)return;
    if(hit[1]===null)return {cached:true,recovery:undefined};
    const r=readRecovery(hit[1]);
    if(r.context===layerContext(t)&&r.kind===kind&&r.center===center&&r.partials&&
        JSON.stringify(r.partials.zones)===JSON.stringify(zones))return {cached:true,recovery:r};
  }catch{/* Corrupt or unavailable storage. Measure the live preset. */}
}
export function rememberFit(key:string,value?:Recovery){
  try{
    const rows=records().filter(([id])=>id!==key);
    rows.push([key,value?readRecovery(value):null]);
    sessionStorage.setItem(storageKey,JSON.stringify(rows.slice(-capacity)));
  }catch{/* Storage is optional. */}
}
export function forgetFits(){
  try{sessionStorage.removeItem(storageKey);}catch{/* Nothing accessible. */}
}
