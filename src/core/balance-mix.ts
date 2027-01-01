import { hasEffects, MAX_VOLUME } from './mix';
import type { Project, Track } from './project';
import type { PerformanceRole } from './reconstruct-score';

export const balanceRoles:readonly PerformanceRole[]=['melody','bass','percussion','accompaniment','harmony'];
export interface BalanceState {
  version:1;
  original:number;
  applied:number;
  role:PerformanceRole;
}
export interface BalanceLevel {
  /** K-weighted gated stereo level and estimated true peak, in dB. */
  lufs:number;
  peak:number;
  bass:number;
  presence:number;
  side:number;
}
export interface BalanceRow {
  id:string;
  name:string;
  role:PerformanceRole;
  level?:BalanceLevel;
  from:number;
  to:number;
  reason:string;
  locked:boolean;
}
export interface BalanceOptions {
  roles?:ReadonlyMap<string,PerformanceRole>;
  hold?:ReadonlySet<string>;
  includeCustom?:ReadonlySet<string>;
  seek?:number;
  seconds?:number;
}
export function readBalanceState(input:unknown):BalanceState|undefined{
  const x=input as BalanceState;
  if(!x||x.version!==1||!balanceRoles.includes(x.role)||
     ![x.original,x.applied].every(v=>Number.isFinite(v)&&v>0&&v<=MAX_VOLUME)||
     Math.abs(20*Math.log10(x.applied/x.original))>4.01)return;
  return {version:1,original:x.original,applied:x.applied,role:x.role};
}
export function managedFader(track:Track){
  return track.balance?.applied===track.sound.volume ? track.balance : undefined;
}
export function customFader(track:Track){
  return !managedFader(track)&&track.sound.volume!==80;
}
export function holdReason(t:Track,opt:BalanceOptions){
  if(t.muted||t.sound.volume<=0)return 'Muted or silent';
  if(opt.hold?.has(t.id))return 'Locked';
  if(t.sections?.some(s=>s.sound))return 'Section mix';
  if(t.automation?.some(p=>p.parameter==='volume'||p.parameter==='expression')||
    t.sections?.some(s=>s.automation?.some(p=>p.parameter==='volume'||p.parameter==='expression')))return 'Written automation';
  if(hasEffects(t.mixEffects))return 'Authored inserts';
  if(customFader(t)&&!opt.includeCustom?.has(t.id))return 'Custom fader';
  return '';
}
export function restoreBalance(p:Project):Project{
  let changed=false;
  const tracks=p.tracks.map(t=>{
    const b=managedFader(t);
    if(!b)return t;
    changed=true;
    const {balance,...rest}=t;
    return {...rest,sound:{...t.sound,volume:b.original}};
  });
  return changed?{...p,tracks}:p;
}
export function applyBalance(p:Project,rows:readonly BalanceRow[]):Project{
  const byId=new Map(rows.map(r=>[r.id,r]));
  let changed=false;
  const tracks=p.tracks.map(t=>{
    const row=byId.get(t.id);
    if(!row||row.locked||t.sound.volume!==row.from||row.from===row.to)return t;
    const balance=readBalanceState({version:1,original:managedFader(t)?.original??row.from,applied:row.to,role:row.role});
    if(!balance)return t;
    changed=true;
    return {...t,sound:{...t.sound,volume:row.to},balance};
  });
  return changed?{...p,tracks}:p;
}

// A conservative starting point. Use a robust centre, so a hot keyboard or
// near-silent pad cannot dictate the level of the entire ensemble.
const offset:Record<PerformanceRole,number>={melody:1.75,percussion:.2,bass:-.6,harmony:-1.6,accompaniment:-2.3};
function bounded(x:number,min:number,max:number){return Math.max(min,Math.min(max,x));}
function median(values:number[]){
  const sorted=values.sort((a,b)=>a-b),mid=sorted.length>>1;
  return sorted.length%2?sorted[mid]:(sorted[mid-1]+sorted[mid])/2;
}
export function balanceProposal(rows:BalanceRow[],tracks:readonly Track[],mix:BalanceLevel,cutOnly=false):BalanceRow[]{
  const usable=rows.filter(r=>r.level&&r.level.lufs>-64);
  if(usable.length<2)return rows.map(r=>({...r,locked:true,reason:r.reason||'Need two sounding parts'}));
  const centre=median(usable.map(r=>r.level!.lufs-offset[r.role]));
  const leads=usable.filter(r=>r.role==='melody'),rhythm=usable.filter(r=>r.role==='percussion');
  const originals=new Map(tracks.map(t=>[t.id,managedFader(t)?.original??t.sound.volume]));
  return rows.map(row=>{
    const level=row.level;
    if(row.locked||!level||level.lufs<=-64)return {...row,locked:true,reason:row.reason||'Too quiet to measure'};
    const supporting=row.role==='accompaniment'||row.role==='harmony';
    const masks=supporting&&leads.some(r=>level.lufs>=r.level!.lufs-2&&
      level.presence>.11&&r.level!.presence>.11&&Math.abs(level.side-r.level!.side)<.35);
    const bottom=row.role==='bass'&&level.bass>.38&&rhythm.some(r=>r.level!.bass>.25&&level.lufs>=r.level!.lufs);
    const aim=centre+offset[row.role]-(masks?.85:bottom?.6:0);
    // Primary faders stay independent of MIDI expression, pan, space and master.
    // Previously approved trims are bounded against their original faders.
    const delta=aim-level.lufs;
    const db=bounded(delta*.56-Math.max(0,mix.peak+1.5),-3.5,
      cutOnly?0:Math.max(0,Math.min(2,-mix.peak-2,-level.peak-2)));
    const base=originals.get(row.id)!;
    const target=bounded(row.from*10**(db/20),base*10**(-3.5/20),Math.min(MAX_VOLUME,base*10**(.1)));
    const to=Math.abs(db)<.45?row.from:Math.max(.01,Math.round(target*100)/100);
    return {...row,to,reason:to===row.from?'Keep level':to>row.from?'Bring forward':
      masks?'Make room for melody':bottom?'Share low end with drums':mix.peak>-1.5?'Leave peak headroom':'Ease level'};
  });
}
