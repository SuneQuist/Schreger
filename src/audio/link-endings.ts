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
