import type { LinkTrial } from '../core/finish-links';
import type { Clip } from './reference';

// All times are scheduled attack times in seconds relative to the rendered
// excerpt. Work in stereo before matching the playback levels.
type Interval = { at:number; next:number };
type Region = { from:number; to:number };
const median=(values:number[])=>[...values].sort((a,b)=>a-b)[1];

function energy(clip:Clip,start:number,end:number) {
  if(start<0 || end>clip.left.length || end<=start)return NaN;
  let sum=0;
  for(let i=start;i<end;i++) sum+=clip.left[i]**2+clip.right[i]**2;
  const level=10*Math.log10(sum/(2*(end-start)));
  return level> -75?level:NaN;
}

// Vary the assumed scheduling offset by a millisecond on either side.
// An unmeasurable interval cannot win a ranking through a silent attack.
export function endingContrasts(clip:Clip,{at,next}:Interval) {
  const {rate}=clip;
  if(!Number.isFinite(at+next+rate)||rate<8000||at<0||next-at<.06||
    clip.left.length!==clip.right.length)return;
  const values=[.005,.006,.007].map(offset=>{
    const a=Math.round((at+offset)*rate),b=Math.round((next+offset)*rate);
    return energy(clip,b-Math.round(.020*rate),b)-energy(clip,a,a+Math.round(.040*rate));
  });
  return values.every(Number.isFinite)?values:undefined;
}

// This ranking uses no target. Only checked, already validated destinations
// compete. Navigation never adds an approval or removes a proposed change.
export function reviewEndings(clip:Clip,seek:number,choices:LinkTrial['choices'],
    checked:ReadonlySet<string>,windows:Region[]) {
  let best:{id:string;contrast:number;from:number;to:number}|undefined;
  if(windows.length)for(const {id,cue} of choices) {
    if(!cue||!checked.has(id))continue;
    const at=cue.at-seek,next=cue.next-seek;
    const values=endingContrasts(clip,{at,next});
    if(!values)continue;
    const from=Math.round(at*clip.rate),to=Math.round((next+.05)*clip.rate);
    if(to>clip.left.length||!Number.isFinite(energy(clip,Math.round((next+.006)*clip.rate),to)))continue;
    const contrast=median(values);
    if(!best||contrast>best.contrast)best={id,contrast,from,to};
  }
  if(!best)return {windows};
  const {id,from,to}=best;
  // Retain every existing loop, including earlier changes. If this note
  // straddles a boundary, add a short loop containing the next attack too.
  const index=windows.findIndex(w=>w.from<=from&&w.to>=to);
  const first=index>=0?windows[index]:{from:Math.max(0,from-Math.round(.25*clip.rate)),
    to:Math.min(clip.left.length,to+Math.round(.55*clip.rate))};
  return {id,windows:[first,...windows.filter(w=>w!==first)]};
}

// For an externally aligned reference with known matching note identities,
// compare both the destination and the next transition. The two performances
// may have their own measured attack clocks. Callers must rerender the
// combined proposal before accepting it. No user recording is assumed.
type Aligned={clip:Clip;at:number;next:number;following:number};
export function chooseEnding(target:Aligned,candidates:readonly Aligned[]) {
  const rows=[target,...candidates].map(v=>({
    main:endingContrasts(v.clip,v),
    next:endingContrasts(v.clip,{at:v.next,next:v.following})
  }));
  const ref=rows.shift()!;
  if(!candidates.length||!ref.main||!ref.next||rows.some(r=>!r.main||!r.next))return;
  const scores=rows.map(r=>median(r.main!.map((n,i)=>
    Math.abs(n-ref.main![i])+Math.abs(r.next![i]-ref.next![i]))));
  const minimum=Math.min(...scores);
  const index=scores[0]-minimum>=1?scores.indexOf(minimum):0;
  return {index,scores,gain:scores[0]-scores[index]};
}

// A pull-off changes the vibration handed to the following note even when
// the link, pitch and gate in the plan remain identical. Compare what the
// listener hears, including earlier tails and the two whole-take gains.
export function followingAttack(takes:readonly Clip[],gains:readonly number[],at:number,until:number) {
  if(takes.length!==2||gains.length!==2||gains.some(x=>!(x>0&&Number.isFinite(x)))||
      !Number.isFinite(at+until)||at<0||until-at<.05)return;
  const [a,b]=takes,{rate}=a;
  if(rate!==b.rate||rate<8000||takes.some(x=>x.left.length!==x.right.length))return;
  const changes=[.005,.006,.007].map(offset=>{
    const start=Math.round((at+offset)*rate),end=start+Math.round(.04*rate);
    return energy(b,start,end)-energy(a,start,end)+20*Math.log10(gains[1]/gains[0]);
  });
  // Only surface a consistent direction. This is a listening cue, never
  // used to select a turn. A third take needs its own native check.
  if(changes.every(Number.isFinite)&&(changes.every(d=>d>=1)||changes.every(d=>d<=-1)))return median(changes);
}

// A cue alone is insufficient. Verify the extra native render on the
// source track at matched levels, with the same scheduling uncertainty.
// Include the next attack even when it falls outside the user's selection.
export function supportImproves(takes:readonly Clip[],gains:readonly number[],at:number,next:number,db:number) {
  if(takes.length!==3||gains.length!==3||!Number.isFinite(at+db)||at<0||db<1.5||db>3||
      !(next-at>=.08-1e-9)||gains.some(x=>!(x>0&&Number.isFinite(x))))return false;
  const {rate,left}=takes[0];
  if(rate<8000||takes.some(x=>x.rate!==rate||x.left.length!==left.length||x.right.length!==left.length))return false;
  const level=(i:number,time:number,ms:number)=>{
    const start=Math.round(time*rate);
    return energy(takes[i],start,start+Math.round(.001*ms*rate))+20*Math.log10(gains[i]);
  };
  return [.005,.006,.007].every(offset=>{
    const t=at+offset;
    const finish=level(0,t,40),plain=level(1,t,40),supported=level(2,t,40);
    // Require a clearly audible hammer and an effect consistent with this
    // voice carrying the attack. Background spill must not drive the fit.
    if(!(plain> -54&&finish-plain>=2.8&&supported<=finish&&
        supported-plain>=.6*db&&supported-plain<=db+.5))return false;
    for(const delta of [.04,.05,.06,.07]){
      const change=level(2,t+delta,10)-level(1,t+delta,10);
      if(!(change>=-.15&&change<=db+.5))return false;
    }
    return next===Infinity||Math.abs(level(2,next+offset,40)-level(1,next+offset,40))<=.15;
  });
}
