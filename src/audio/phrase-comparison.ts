import type { Track } from '../core/project';
import { phrase, phraseLength, readProbe, type ProbeRenderer } from './layer-analysis';

type Take=Awaited<ReturnType<typeof readProbe>>;
export function matchedGains(a:number,b:number) {
  if(!(Math.min(a,b)>1e-6&&Number.isFinite(a+b)))throw Error('This preset is silent in the test register.');
  return [Math.min(1,b/a),Math.min(1,a/b)];
}
export async function renderComparison(track:Track,render:ProbeRenderer,signal:AbortSignal){
  signal.throwIfAborted();
  const session=phrase(track,true),instrument=session.tracks[0];
  const plain={...instrument};
  delete plain.enhancement;
  const one=async(score:typeof session)=>{
    const clip=await render(score,signal,phraseLength);
    signal.throwIfAborted();
    const take=await readProbe(clip);
    signal.throwIfAborted();
    return take;
  };
  // Serial renders bound decoded bank memory. Both use the normal scheduler.
  const e=instrument.enhancement;
  const originalOnly=!e?.enabled||!e.amount||(!e.recovery&&!e.variation&&!Object.keys(e.contour).length);
  const a=await one({...session,tracks:[plain]}),b=originalOnly?a:await one(session);
  if(a.rate!==b.rate||a.left.length!==b.left.length)throw Error('The playback device changed. Try again.');
  const identical=a===b||a.left.every((x,i)=>x===b.left[i]&&a.right[i]===b.right[i]);
  const ending=instrument.notes[0].protected?instrument.notes.at(-1)?.key:undefined;
  return {takes:[a,b],gains:matchedGains(a.rms,b.rms),identical,ending};
}
export type Comparison=Awaited<ReturnType<typeof renderComparison>>;
export function startComparison(ctx:AudioContext,pair:Comparison,enhanced:boolean,done:()=>void,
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
    gain.gain.value=(i===1)===enhanced ? pair.gains[i]:0;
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
  return {close,select(useEnhanced:boolean){
    // Phase-aligned sources share a clock. A short complementary fade avoids
    // clicks and never changes the playback position or the saved preset.
    for(const [i,{gain}] of tracks.entries()){
      const level=gain.gain,now=ctx.currentTime;
      level.cancelScheduledValues(now);
      level.setValueAtTime(level.value,now);
      level.linearRampToValueAtTime((i===1)===useEnhanced?pair.gains[i]:0,now+.012);
    }
  }};
}
