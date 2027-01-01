import { audibleTracks, type Project, type Track } from '../core/project';
import { renderTrackSections } from '../core/arrangement-render';
import { TempoMap } from '../core/tempo';
import { inferRole } from '../core/reconstruct-score';
import { applyBalance, balanceProposal, holdReason, managedFader,
  type BalanceLevel, type BalanceOptions, type BalanceRow } from '../core/balance-mix';
import { KWeight, Loudness, Peak4x, db } from './levels';
import { readProbe } from './layer-analysis';
import { matched } from './phrase-comparison';

type Take=Awaited<ReturnType<typeof readProbe>>;
export interface BalanceDevice {
  renderProbe:(p:Project,s:AbortSignal,seconds:number,seek:number)=>Promise<Blob>;
}
export function balanceLevel({left,right,rate}:Take,interpolate=true):BalanceLevel{
  const weighting=new KWeight(rate),meter=new Loudness(rate),peak4=new Peak4x();
  const low=1-Math.exp(-2*Math.PI*180/rate),mid=1-Math.exp(-2*Math.PI*1100/rate),
    high=1-Math.exp(-2*Math.PI*4300/rate);
  let peak=0,l=0,r=0,b=0,p=0,bl=0,br=0,ml=0,mr=0,hl=0,hr=0;
  for(let i=0;i<left.length;i++){
    const x=left[i],y=right[i];
    meter.add(weighting.power(x,y));
    peak=Math.max(peak,interpolate?peak4.next(x,y):Math.max(Math.abs(x),Math.abs(y)));
    l+=x*x;r+=y*y;
    bl+=low*(x-bl);br+=low*(y-br);
    ml+=mid*(x-ml);mr+=mid*(y-mr);
    hl+=high*(x-hl);hr+=high*(y-hr);
    b+=bl*bl+br*br;p+=(hl-ml)**2+(hr-mr)**2;
  }
  if(interpolate)for(let i=0;i<16;i++)peak=Math.max(peak,peak4.next(0,0));
  const power=Math.max(l+r,1e-12);
  return {lufs:Math.max(-120,meter.integrated()),peak:Math.max(-120,db(peak)),
    bass:b/power,presence:p/power,side:(r-l)/power};
}
export function mixWindow(p:Project,seconds:number,focus?:Track,ids?:ReadonlySet<string>){
  const tempo=new TempoMap(p);
  const clipSeconds=Math.min(12,Math.max(1,seconds));
  const step=Math.max(.5,clipSeconds/3);
  const counts=new Map<number,number>();
  const tracks=focus?[focus]:audibleTracks(p);
  for(const t of tracks){
    const hits=new Map<number,number>();
    for(const run of renderTrackSections(t))for(const n of run.track.notes){
      if(n.velocity<=0||(ids?.size&&!ids.has(n.id)))continue;
      const start=tempo.secondsAt(n.start);
      if(start>=tempo.duration)continue;
      const at=Math.floor(start/step);
      for(let j=Math.max(0,at-2);j<=at;j++)hits.set(j,(hits.get(j)??0)+1);
    }
    for(const [j,count] of hits)counts.set(j,(counts.get(j)??0)+1+Math.min(count/48,.35));
  }
  let best=-1,winner=0;
  for(const [j,score] of counts)if(score>best||(score===best&&j<winner)){winner=j;best=score;}
  if(best<0)throw Error(ids?.size?'Place the selected notes in Arrangement first.':'Place sounding notes in Arrangement first.');
  return {seconds:clipSeconds,seek:Math.max(0,Math.min(winner*step-.06,tempo.duration-clipSeconds))};
}

export async function levelTake(engine:BalanceDevice,p:Project,signal:AbortSignal,seconds:number,seek:number){
  signal.throwIfAborted();
  const blob=await engine.renderProbe(p,signal,seconds,seek);
  signal.throwIfAborted();
  const take=await readProbe(blob);
  signal.throwIfAborted();
  return take;
}
export function compareLevels(takes:Take[],levels:BalanceLevel[]){
  const pair=matched(takes);
  const target=Math.min(...levels.map(l=>l.lufs));
  if(target>-70)pair.gains=levels.map(l=>10**((target-l.lufs)/20));
  return pair;
}

// Only the excerpt is rendered. The complete project goes through the normal
// planner before the seek, preserving decisions, sections and controller chase.
// Each solo stem keeps the authored room path but removes ambient recordings.
export async function analyzeBalance(p:Project,engine:BalanceDevice,signal:AbortSignal,
    progress:(message:string)=>void=()=>{},opt:BalanceOptions={}){
  signal.throwIfAborted();
  const tempo=new TempoMap(p);
  const auto=mixWindow(p,opt.seconds??6);
  const {seconds}=auto,seek=opt.seek??auto.seek;
  if(!Number.isFinite(seconds)||!Number.isFinite(seek)||seek<0||seek>=tempo.duration)
    throw Error('Choose a passage inside the song.');
  const busyAudio=p.audioTracks?.some(t=>t.solo&&!t.muted);
  const parts=audibleTracks(p).filter(t=>!busyAudio||t.solo);
  const active=new Set(parts.filter(t=>renderTrackSections(t).some(run=>run.track.notes.some(n=>
    n.velocity>0&&tempo.secondsAt(n.start)<seek+seconds&&tempo.secondsAt(n.start+n.duration)>seek))).map(t=>t.id));
  if(active.size<2)throw Error('Choose a passage with at least two audible instruments. Check mute and solo.');
  progress('Measuring the current mix…');
  const a=await levelTake(engine,p,signal,seconds,seek),before=balanceLevel(a);
  if(before.lufs<=-70)throw Error('The mix is too quiet to assess. Check master volume.');
  const rows:BalanceRow[]=[];
  let i=0;
  for(const t of parts){
    const volume=t.sound.volume;
    const reason=active.has(t.id)?holdReason(t,opt):'Outside passage';
    const row:BalanceRow={id:t.id,name:t.name,role:opt.roles?.get(t.id)??managedFader(t)?.role??inferRole(t),
      from:volume,to:volume,locked:!!reason,reason};
    rows.push(row);
    if(!active.has(t.id))continue;
    progress('Measuring '+(++i)+' of '+active.size+' · '+t.name);
    const stem:Project={...p,audioTracks:undefined,tracks:p.tracks.map(o=>o===t?o:{...o,muted:true}),
      space:p.space?{...p.space,ambience:undefined}:undefined,mixEffects:undefined};
    row.level=balanceLevel(await levelTake(engine,stem,signal,seconds,seek),false);
  }
  let proposed=balanceProposal(rows,p.tracks,before);
  let project=applyBalance(p,proposed);
  progress('Checking combined peak and loudness…');
  let b=project===p?a:await levelTake(engine,project,signal,seconds,seek),after=b===a?before:balanceLevel(b);
  // A nonlinear master or a cancellation between channels may invalidate
  // a gain prediction. Verify the actual sum, then try cuts only.
  const risky=()=>after.peak>Math.max(-1,before.peak+.05)||after.lufs<=-70;
  if(project!==p&&risky()){
    progress('Rechecking headroom with cuts only…');
    proposed=balanceProposal(rows,p.tracks,before,true);
    project=applyBalance(p,proposed);
    b=project===p?a:await levelTake(engine,project,signal,seconds,seek);
    after=b===a?before:balanceLevel(b);
    if(risky()){
      proposed=rows.map(r=>({...r,locked:true,reason:r.reason||'Peak check held'}));
      project=p;b=a;after=before;
    }
  }
  signal.throwIfAborted();
  return {project,rows:proposed,before,after,seek,seconds,pair:compareLevels([a,b],[before,after])};
}
