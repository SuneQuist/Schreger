import type { Track } from '../core/project';
import { phrase, measurementRevision, type ProbeRenderer } from './layer-analysis';
import { renderComparison, type PhraseControl } from './phrase-comparison';

type Device = {
  readonly voiceContext:{readonly sampleRate:number, readonly state?:string};
  readonly generalDigest:string;
  readonly profileBanks:readonly {id:string, data:Blob}[];
  renderProbe:(...args:[...Parameters<ProbeRenderer>,seek?:number,normal?:boolean,clock?:'matched'])=>Promise<Blob>;
};
type Memo = {clips:Map<string,Blob>, bytes:number};
const memos=new WeakMap<Device,Memo>();
const ids=new WeakMap<object,number>();
let lastId=0;
function id(x:object){
  if(!ids.has(x))ids.set(x,++lastId);
  return ids.get(x)!;
}
function identity(device:Device){
  const ctx=device.voiceContext;
  if(ctx.state==='closed')throw Error('The playback device closed. Try again.');
  return JSON.stringify([measurementRevision(),id(ctx),ctx.sampleRate,device.generalDigest,
    device.profileBanks.map(b=>[b.id,id(b.data)])]);
}
const MAX_BYTES=3*1024*1024, MAX_KEYS=6;
export function previewUsage(device:Device){
  const memo=memos.get(device);
  return {clips:memo?.clips.size??0,bytes:memo?.bytes??0};
}

// Each key covers the actual generated score, including any adapted ending.
// Keep only immutable output WAVs. No cloned bank, context, player or PCM view.
export async function renderRemembered(track:Track,device:Device,signal:AbortSignal,control:PhraseControl='enhance'){
  signal.throwIfAborted();
  const stamp=identity(device), initial=JSON.stringify(phrase(track,true));
  const pending=new Map<string,Blob>();
  const pair=await renderComparison(track,async (score,abort,seconds)=>{
    abort.throwIfAborted();
    if(stamp!==identity(device))throw Error('The playback device or bank changed. Try again.');
    const key=JSON.stringify([stamp,control,seconds,score]);
    const clip=memos.get(device)?.clips.get(key)??await (control==='strings'
      ?device.renderProbe(score,abort,seconds,0,false,'matched')
      :device.renderProbe(score,abort,seconds));
    if(clip.size<=MAX_BYTES&&key.length<=50000)pending.set(key,clip);
    return clip;
  },signal,control);
  signal.throwIfAborted();
  if(stamp!==identity(device)||initial!==JSON.stringify(phrase(track,true)))
    throw Error('The instrument changed. Try again.');
  // Never publish a failed, silent, aborted or mixed-device comparison.
  const memo=memos.get(device)??{clips:new Map<string,Blob>(),bytes:0};
  for(const [key,clip] of pending){
    memo.bytes-=memo.clips.get(key)?.size??0;
    memo.clips.delete(key);
    memo.clips.set(key,clip);
    memo.bytes+=clip.size;
    while(memo.bytes>MAX_BYTES||memo.clips.size>MAX_KEYS){
      const oldest=memo.clips.keys().next().value!;
      memo.bytes-=memo.clips.get(oldest)!.size;
      memo.clips.delete(oldest);
    }
  }
  memos.set(device,memo);
  return pair;
}
