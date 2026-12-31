// A transfer check for a proposed shared adjustment. Keep this out of the
// ranking and never pass a check-only recording into the matching objective.
import type { MatchPatch } from './match-reference';
import { PPQ, type Project, type Track, clamp } from '../core/project';
import { strokeKind } from './articulation';
import { example, single } from './layer-session';
import { auditionProject, type Clip, type Excerpt } from './reference';

export function sharedAdjustment(patch:MatchPatch,gesture:boolean) {
  return !!(gesture||patch.preset||patch.stringChoice||patch.instrument||patch.prints?.shared);
}

export function matchPhrase(score:Project,source:Track,updated:Track,excerpt:Excerpt) {
  // Retain the performed attack of the first audible note, including Auto
  // Performance. Deliberately omit note offsets and private fingerprints.
  // The target here is the setting other notes will inherit.
  const part=auditionProject(score,source,{...excerpt,path:'current'}).tracks[0];
  const note=part.notes.filter(n=>n.velocity>0).sort((a,b)=>a.start-b.start)[0];
  if(!note)throw Error('Choose an audible note for the phrase check.');
  const first=clamp(note.key-2,0,123);
  const keys=Array.from({length:5},(_,i)=>first+i);
  const kind=strokeKind(note);
  const track=(t:Track)=>{
    const part=single(t);
    delete part.autoPerformance;
    delete part.feel;
    part.notes=keys.map((key,i)=>({
      id:'comparison-'+i,key,start:PPQ*i,duration:Math.round(PPQ*.625),velocity:note.velocity,
      ...(kind!=='normal'&&{articulation:kind}),
    }));
    return {...example([part]),seed:score.seed};
  };
  return {original:track(source),adjusted:track(updated),keys,velocity:note.velocity,kind,seconds:2.8};
}

function rms(x:Clip,from=0,to=x.left.length) {
  let total=0;
  for(let i=from;i<to;i++)total+=x.left[i]**2+x.right[i]**2;
  return Math.sqrt(total/(2*(to-from)));
}

export function phraseLevels(keys:readonly number[],a:Clip,b:Clip) {
  const size=a.left.length;
  if(!keys.length || a.rate!==b.rate || size!==a.right.length || size!==b.left.length || size!==b.right.length ||
      size<Math.round(((keys.length-1)*.5+.18)*a.rate))throw Error('Render both phrases on the same clock.');
  const original=rms(a),adjusted=rms(b);
  if(!(Math.min(original,adjusted)>1e-6&&Number.isFinite(original+adjusted)))
    throw Error('The comparison was silent. Try an audible register.');
  const target=Math.min(original,adjusted);
  const gains=[target/original,target/adjusted];
  const db=(x:number)=>20*Math.log10(Math.max(1e-7,x));
  const rows=keys.map((key,i)=>{
    const at=i*.5;
    const window=(start:number,end:number)=>[a,b].map((clip,j)=>db(gains[j]*rms(clip,
      Math.round((at+start)*a.rate),Math.round((at+end)*a.rate))));
    return {key,attack:window(0,.04),early:window(.04,.08),sustain:window(.08,.18)};
  });
  const reversals=rows.slice(1).flatMap((row,i)=>{
    const previous=rows[i];
    return (['attack','early','sustain'] as const).flatMap(stage=>{
      const levels=row[stage],last=previous[stage];
      const before=levels[0]-last[0],after=levels[1]-last[1];
      // Report direction separately from size. Do not flag noise below the
      // audible range or call a tiny sign flip a large reversal.
      if(Math.min(...levels,...last)<-85||before*after>=0)return [];
      return [{stage,from:previous.key,to:row.key,before,after,large:Math.abs(after-before)>=3}];
    });
  });
  return {gains,rows,reversals};
}

export async function renderMatchPhrase(plan:ReturnType<typeof matchPhrase>,signal:AbortSignal,
    render:(project:Project,seconds:number)=>Promise<Clip>) {
  signal.throwIfAborted();
  const a=await render(plan.original,plan.seconds);
  signal.throwIfAborted();
  const b=await render(plan.adjusted,plan.seconds);
  signal.throwIfAborted();
  const levels=phraseLevels(plan.keys,a,b);
  return {clips:[a,b],summary:{...levels,velocity:plan.velocity,kind:plan.kind}};
}

// One source makes the completed A/B sequence distinguishable from a
// cancelled render, a stopped preview or a single audition of the result.
export function phrasePlayer(ctx:AudioContext,pair:Awaited<ReturnType<typeof renderMatchPhrase>>) {
  const {clips,summary}=pair;
  const rate=clips[0].rate,frames=clips[0].left.length;
  const gap=Math.round(.25*rate);
  const buffer=ctx.createBuffer(2,2*frames+gap,rate);
  for(const [j,clip] of clips.entries())for(let c=0;c<2;c++) {
    const out=buffer.getChannelData(c),input=c?clip.right:clip.left;
    for(let i=0;i<frames;i++)out[j*(frames+gap)+i]=input[i]*summary.gains[j];
  }
  const player=ctx.createBufferSource();
  player.buffer=buffer;
  player.connect(ctx.destination);
  return player;
}
