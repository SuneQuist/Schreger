import { patchId, type Patch } from '../core/project';
import { FAMILIES, isFretted, suggestedFamily } from '../core/families';
import type { Contour } from '../core/contour';
import { SharedProbes } from './shared-probes';
import { readProfiles } from '../storage/preset-cache';
import { PROFILE_VERSION, profileKey, validProfile, type BankSource, type BankReply, type Probe, type PresetProfile } from './preset-profile';

type Complete=Extract<BankReply,{kind:'complete'}>;
type Analyzer=(bank:BankSource,probes:Probe[],signal:AbortSignal,progress:(msg:string)=>void)=>Promise<Complete>;
export interface EnhancementProfile {
  zones?:number[][];
  bank:string;digest:string;patch:string;family:string;summary:string;confidence:number;
  contour:Contour;variation:number;
  rendered:number;cached:number;failed:number;stored:boolean;
  metrics:Record<string,number>;
}

// Family-specific registers, two neighbouring keys and two wider intervals.
// The first six probes use the existing dry, held profile format. Keep the
// detailed probes in a separate cache namespace because they have a note-off.
export function enhancementProbes(patch:Patch):Probe[]{
  const family=suggestedFamily(patch);
  const key=patch.isDrum?38:family==='bass'?45:isFretted(family)?55:
    family==='flute'?72:family==='bowed'?62:60;
  const held=(k:number,v:number)=>({key:k,velocity:v,durationMs:420});
  const detail=(k:number)=>({key:k,velocity:88,durationMs:800,releaseMs:560});
  return [held(key,48),held(key,88),held(key,116),held(key+1,88),held(key-7,88),held(key+7,88),
    detail(key),detail(key+7)];
}

const median=(x:number[])=>{
  const v=[...x].sort((a,b)=>a-b),n=v.length;
  return n?(v[Math.floor(n/2)]+v[Math.floor((n-1)/2)])/2:0;
};
const distance=(a:number[],b:number[])=>Math.sqrt(.5*a.reduce((s,x,i)=>s+(x-b[i])**2,0));
const unit=(x:number)=>Math.min(1,Math.max(0,x));
const tenth=(x:number)=>Math.round(x*10)/10;
const hundredth=(x:number)=>Math.round(x*100)/100;

// This rule also gates the first audition once the live bank is verified.
// Full analysis still reports all available metrics, even for these presets.
export function preservesOriginal(patch:Patch){
  const kind=suggestedFamily(patch);
  // A familiar GM number in an arbitrary bank is insufficient. Also avoid
  // imposing acoustic behaviour on deliberately processed hybrids.
  const acoustic=isFretted(kind)||['piano','bowed','reed','brass','flute'].includes(kind);
  const special=/dark|warm|muted?|synth|analog|analogue|electro|saw|square|sci.fi|distort|overdriv|reverse|pad\b|lead\b|fx\b|808|303/i;
  return !acoustic||patch.isDrum||special.test(patch.name);
}

export function recommendEnhancement(patch:Patch,rows:(PresetProfile|null)[]){
  const kind=suggestedFamily(patch),family=FAMILIES.find(f=>f.id===kind)!.label;
  const contour:Contour={},metrics:Record<string,number>={};
  const result=(summary:string,confidence=0,variation=0)=>({family,contour,summary,confidence,variation,metrics});
  const profiles=rows.map(p=>p&&validProfile(p)?p:null);
  const [soft,mid,loud,adjacent]=profiles;
  const active=profiles.slice(0,6).filter((p):p is PresetProfile=>!!p&&p.frames.length>=4);
  const details=profiles.slice(6).flatMap(p=>p?.detail?[p.detail]:[]);
  if(active.length<5||!soft||!mid||!loud||!adjacent||!details.length)
    return result('Too few audible samples for a reliable change.');
  const late=active.filter(p=>p.frames[3].level>-42);
  const timbre=(a:PresetProfile,b:PresetProfile)=>distance(a.frames[1].bands,b.frames[1].bands);
  if([soft,mid,loud,adjacent].some(p=>p.frames.length<2))return result('Too little sustained sound to adjust.');
  const attackMs=median(active.map(p=>p.attack));
  const motion=median(late.map(p=>distance(p.frames[1].harmonics,p.frames[3].harmonics)));
  const decay=median(late.map(p=>p.frames[3].level-p.frames[1].level));
  const upper=median(late.map(p=>p.frames[3].bands.slice(8).reduce((s,x)=>s+x*x,0)));
  const noise=median(late.map(p=>p.frames[3].texture));
  const tone=median(late.map(p=>p.frames[3].harmonics.reduce((s,x)=>s+x*x,0)));
  const shifts=median(details.map(d=>d.changes));
  const looping=median(details.map(d=>d.loops/Math.max(1,d.voices)));
  const repeat=Math.min(...details.map(d=>d.repeat));
  const touch=Math.max(timbre(soft,mid),timbre(mid,loud));
  const neighbor=timbre(mid,adjacent);
  const width=median(active.map(p=>p.frames[1].width));
  const phase=median(details.map(d=>d.phase));
  const range=loud.level-soft.level;
  Object.assign(metrics,{attackMs,decayDb:decay,harmonicMotion:motion,harmonicPower:tone,upperPower:upper,
    texture:noise,velocityDistance:touch,dynamicRangeDb:range,crestDb:median(active.map(p=>p.crest)),
    adjacentDistance:neighbor,adjacentChanges:details.filter(d=>!d.adjacent).length,
    loopFraction:looping,sampleSetChanges:shifts,repeatCorrelation:repeat,stereoWidth:width,stereoCorrelation:phase,
    releaseDb:median(details.map(d=>d.releaseDb)),audibleProbes:active.length,detailProbes:details.length});
  if(preservesOriginal(patch))
    return result('Original character preserved for this instrument.');
  if(late.length<4||phase<.2||tone<.12||noise>.75||range<1||neighbor>.36)
    return result('Insufficient consistent tonal energy. No adjustment.');
  const coverage=(active.length/6)*(details.length/2);
  // Keep the samples intact when they already change noticeably with touch,
  // position or time. Width and release are measured but never synthesized.
  if(touch>.27||shifts>=3||motion>.26||repeat<.985)
    return result('The samples already vary with touch or time.',coverage);
  const restraint=unit(1.2-2*touch-.17*shifts-.8*neighbor);
  const confidence=hundredth(coverage*restraint);
  if(confidence<.45)return result('The measured regions differ. Original sound retained.',confidence);
  const repeated=unit((repeat-.995)/.005)*unit(1-touch/.23)*confidence;
  const variation=hundredth(.52*repeated);
  const staticTone=unit(1-motion/.18)*unit((decay+14)/10)*confidence;
  const movement=staticTone*(.55+.45*looping);
  const trim=(key:string,value:number)=>{
    const delta=tenth(Math.max(-1.2,Math.min(1.2,value)));
    if(Math.abs(delta)>=.2)contour[key]=delta;
  };
  if(movement>.18){
    // Adjust only partials present in the sustained voice. Let later
    // overtones soften progressively without raising overall brightness.
    const strength=(h:number)=>unit(median(late.map(p=>p.frames[3].harmonics[h-1]))/.15);
    trim('arcBody2',.4*movement*strength(2));
    trim('arcEnd2',-.6*movement*strength(2));
    trim('arcEnd3',-.85*movement*strength(3));
    trim('arcEnd4',-1.1*movement*strength(4));
  }
  if(isFretted(kind)&&attackMs>=15&&attackMs<=50&&noise<.48)
    trim('impactTrim',.65*unit((attackMs-10)/20)*confidence);
  if(upper>.14&&decay>-8){
    const damping=unit((upper-.14)/.18)*confidence;
    trim('brillianceLate',-.8*damping);
    trim('sheenLate',-1.2*damping);
  }
  const changes:string[]=[];
  if(Object.keys(contour).some(k=>k.startsWith('arc')))changes.push('gentle harmonic decay');
  if(contour.impactTrim)changes.push('a clearer attack');
  if(contour.brillianceLate||contour.sheenLate)changes.push('softer sustained treble');
  if(variation)changes.push('slight variation on repeats');
  return result(changes.length?'Suggested '+changes.join(' and ')+'.':'Original sound retained.',confidence,variation);
}

// The playback engine has already hashed its own immutable file. Do not
// transfer that trust to a library copy, or to a name from a saved project.
export type LiveBank={bank:BankSource;digest:string;workerUrl:string};
export function verifiedPreset(input:BankSource,patch:Patch,live?:LiveBank){
  if(!live||live.bank.data!==input.data||live.bank.id!==input.id||
     input.id!==(patch.bankId??'generaluser')||!/^[a-f0-9]{64}$/.test(live.digest)||
     (input.id!=='generaluser'&&input.id!==live.digest))return;
  return live.bank.presets.find(p=>patchId(p)===patchId(patch));
}

// The worker adds its emitted filename to PROFILE_VERSION. Development and
// unfamiliar bundle URLs take the normal worker path. A partial lookup also
// falls back so the worker can fill just the missing measurements.
async function fromDisk(live:LiveBank,patch:Patch,probes:Probe[]):Promise<Complete|undefined>{
  const file=live.workerUrl.split('/').pop();
  if(!file||!/^preset-worker-[a-zA-Z0-9_-]{8,}\.js$/.test(file))return;
  const keys=probes.map(p=>profileKey(live.digest,patch,p,PROFILE_VERSION+'/'+file));
  const hits=await readProfiles(keys);
  const profiles:PresetProfile[]=[];
  for(const [i,key] of keys.entries()){
    const row=hits.get(key);
    if(!row||!validProfile(row)||(probes[i].releaseMs!==undefined&&!row.detail))return;
    profiles.push(row);
  }
  return {kind:'complete',rows:[{patch,profiles}],cached:profiles.length,rendered:0,
    failed:0,stored:true,digest:live.digest};
}

// Only complete measurements stay in memory.
type DryCache={values:Map<string,Complete>;pending:SharedProbes<Complete>};
let memory=new WeakMap<Blob,DryCache>();
export function clearDryMeasurements(){memory=new WeakMap();}
export async function analyzeEnhancement(banks:readonly BankSource[],patch:Patch,signal:AbortSignal,
  progress:(msg:string)=>void,analyze:Analyzer,live?:LiveBank):Promise<EnhancementProfile>{
  signal.throwIfAborted();
  const id=patchId(patch);
  const bank=banks.find(b=>b.id===(patch.bankId??'generaluser'));
  const verified=bank&&verifiedPreset(bank,patch,live);
  const selected=verified??bank?.presets.find(p=>patchId(p)===id);
  if(!bank||!selected)throw Error('Load the SoundFont and select an available preset.');
  const probes=enhancementProbes(selected);
  const key=JSON.stringify([PROFILE_VERSION,id,probes,verified&&live?.digest,verified&&live?.workerUrl]);
  let cache=memory.get(bank.data);
  if(!cache){
    cache={values:new Map(),pending:new SharedProbes()};
    memory.set(bank.data,cache);
  }
  const hit=cache.values.get(key);
  const complete=hit??await cache.pending.run(key,signal,async(stop,notify)=>{
    if(verified&&live){
      const recorded=await fromDisk(live,verified,probes).catch(()=>undefined);
      stop.throwIfAborted();
      if(recorded)return recorded;
    }
    return analyze({...bank,presets:[selected]},probes,stop,notify);
  },progress);
  signal.throwIfAborted();
  const row=complete.rows[0];
  if(verified&&complete.digest!==live?.digest)throw Error('The SoundFont changed during analysis.');
  if(!row||patchId(row.patch)!==id||row.profiles.length!==probes.length||
    complete.rows.length!==1||complete.failed===probes.length)throw Error('Could not measure the selected preset.');
  if(!hit&&!complete.failed&&complete.digest){
    if(cache.values.size>=32)cache.values.delete(cache.values.keys().next().value!);
    cache.values.set(key,complete);
  }
  const zones=row.profiles[6]?.detail?.zones;
  return {...recommendEnhancement(selected,row.profiles),...(zones?.length===8&&{zones}),patch:id,bank:bank.id,digest:complete.digest,
    failed:complete.failed,stored:complete.stored,rendered:hit?0:complete.rendered,cached:hit?probes.length:complete.cached};
}
