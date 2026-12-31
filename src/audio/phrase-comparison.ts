import { canCompareStrings, chooseStrings, physicalTrack } from './string-choice';
import { bareProject } from './soundfont-comparison';
export { physicalTrack } from './string-choice';
import type { Track } from '../core/project';
import { phrase, phraseLength, readProbe, type ProbeRenderer } from './layer-analysis';

type Take=Awaited<ReturnType<typeof readProbe>>;
export function matchedGains(a:number,b:number) {
  if(!(Math.min(a,b)>1e-6&&Number.isFinite(a+b)))throw Error('This preset is silent in the test register.');
  return [Math.min(1,b/a),Math.min(1,a/b)];
}
export type PhraseControl='enhance'|'strings';
function same(a:Take,b:Take){
  return a===b||a.left.every((x,i)=>x===b.left[i]&&a.right[i]===b.right[i]);
}
export function matched(takes:Take[],ending?:number){
  const first=takes[0],lowest=Math.min(...takes.map(t=>t.rms));
  if(takes.some(t=>t.rate!==first.rate||t.left.length!==first.left.length))
    throw Error('Both takes need the same playback clock.');
  if(!(lowest>1e-6&&Number.isFinite(lowest)))throw Error('One take is silent. Check the volume and selected notes.');
  return {takes,gains:takes.map(t=>lowest/t.rms),identical:takes.every(t=>same(first,t)),ending};
}
export function comparisonPair(set:Comparison,index:number):Comparison {
  const takes=[set.takes[0],set.takes[index]];
  return {takes,gains:[set.gains[0],set.gains[index]],identical:same(takes[0],takes[1]),ending:set.ending};
}
export async function renderComparison(track:Track,render:ProbeRenderer,signal:AbortSignal,control:PhraseControl='enhance'){
  signal.throwIfAborted();
  // Compare just the physical switch. Disable enhancement on both sides
  // before choosing the exercise, since a recovery fit depends on the blend.
  const strings=control==='strings';
  const session=phrase(strings?physicalTrack({...track,enhancement:undefined},true):track,true);
  const instrument=session.tracks[0];
  const plain=strings?physicalTrack(instrument,false):{...instrument};
  if(!strings)delete plain.enhancement;
  const one=async(score:typeof session)=>{
    const clip=await render(score,signal,phraseLength);
    signal.throwIfAborted();
    const take=await readProbe(clip);
    signal.throwIfAborted();
    return take;
  };
  // Serial renders bound decoded bank memory. The caller supplies the comparison clock.
  if(strings && canCompareStrings(track)){
    // Use the very same five plain notes for all three choices. The usual
    // Enhance demo uses explicit pops or picks that must keep their routing.
    const demo:Track={...instrument,autoPerformance:undefined,
      notes:instrument.notes.map(({id,start,key,duration,velocity})=>({id,start,key,duration,velocity}))};
    const takes:Take[]=[];
    for(const choice of [0,1,2] as const)
      takes.push(await one({...session,tracks:[chooseStrings(demo,choice)]}));
    return matched(takes);
  }
  const e=instrument.enhancement;
  const originalOnly=!strings&&(!e?.enabled||!e.amount||(!e.recovery&&!e.variation&&!Object.keys(e.contour).length));
  const a=await one({...session,tracks:[plain]}),b=originalOnly?a:await one(session);
  if(a.rate!==b.rate||a.left.length!==b.left.length)throw Error('The playback device changed. Try again.');
  const identical=a===b||a.left.every((x,i)=>x===b.left[i]&&a.right[i]===b.right[i]);
  const ending=instrument.notes[0].protected?instrument.notes.at(-1)?.key:undefined;
  return {takes:[a,b],gains:matchedGains(a.rms,b.rms),identical,ending};
}
export type Comparison=Awaited<ReturnType<typeof renderComparison>>;
export function startComparison(ctx:AudioContext,pair:Comparison,enhanced:boolean|number,done:()=>void,
    loop?:{from:number;to:number}){
  const prepare=(take:Take,i:number)=>{
    const from=loop?.from??0,to=loop?.to??take.left.length;
    const buffer=ctx.createBuffer(2,to-from,take.rate);
    for(const [ch,pcm] of [take.left,take.right].entries()){
      const data=buffer.getChannelData(ch);
      data.set(pcm.subarray(from,to));
      if(loop){
        // Taper both ends of a private loop copy. Switching sides uses the
        // full selection gains and never reseeks or restarts either source.
        const n=Math.min(Math.floor(data.length/2),Math.round(.004*take.rate));
        for(let j=0;j<n;j++){
          const g=Math.sin(Math.PI*.5*j/n)**2;
          data[j]*=g;data[data.length-1-j]*=g;
        }
      }
    }
    const player=ctx.createBufferSource(),gain=ctx.createGain();
    player.buffer=buffer;
    player.loop=!!loop;
    gain.gain.value=i===Number(enhanced) ? pair.gains[i]:0;
    player.connect(gain).connect(ctx.destination);
    return {player,gain};
  };
  const tracks=pair.takes.map(prepare);
  let live=true;
  const close=()=>{
    if(!live)return;
    live=false;
    for(const {player,gain} of tracks){
      player.onended=null;
      player.stop();
      player.disconnect();gain.disconnect();
    }
    done();
  };
  tracks[0].player.onended=close;
  const when=ctx.currentTime+.015;
  for(const {player} of tracks)player.start(when);
  return {close,select(useEnhanced:boolean|number){
    // Phase-aligned sources share a clock. A short complementary fade avoids
    // clicks and never changes the playback position or the saved preset.
    for(const [i,{gain}] of tracks.entries()){
      const level=gain.gain,now=ctx.currentTime;
      level.cancelScheduledValues(now);
      level.setValueAtTime(level.value,now);
      level.linearRampToValueAtTime(i===Number(useEnhanced)?pair.gains[i]:0,now+.012);
    }
  }};
}

// Compare an editor window with the same scheduled performance played
// directly by its bank. The engine converts only the private dry-side plan.
export async function renderSoundFontPair(score:import('../core/project').Project,
    device:{
      readonly voiceContext:{readonly state?:string};
      readonly generalDigest:string;
      readonly profileBanks:readonly {id:string;data:Blob}[];
      renderProbe:(score:import('../core/project').Project,signal:AbortSignal,seconds:number,seek:number,normal:boolean)=>Promise<Blob>;
    },
    window:{seconds:number;seek:number}, signal:AbortSignal, progress:(take:number)=>void=()=>{},includeBare=false):Promise<Comparison>{
  const {voiceContext:ctx,generalDigest}=device;
  const profileBanks=device.profileBanks.map(({id,data})=>({id,data}));
  const check=()=>{
    signal.throwIfAborted();
    const banks=device.profileBanks;
    if(ctx!==device.voiceContext||ctx.state==='closed'||generalDigest!==device.generalDigest||
      banks.length!==profileBanks.length||banks.some((b,i)=>b.id!==profileBanks[i].id||b.data!==profileBanks[i].data))
      throw Error('The playback device or bank changed. Try again.');
  };
  const one=async(normal:boolean,bare=false)=>{
    check();
    progress(bare?3:normal?1:2);
    const wav=await device.renderProbe(bare?bareProject(score):score,signal,window.seconds,window.seek,normal);
    check();
    const clip=await readProbe(wav);
    check();
    return clip;
  };
  const a=await one(true),b=await one(false);
  return matched(includeBare?[a,b,await one(false,true)]:[a,b]);
}
