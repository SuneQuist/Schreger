import { trackEditorBars } from '../core/duration';
import type { Project } from '../core/project';
import { TempoMap } from '../core/tempo';
import { readProbe } from './layer-analysis';
import { matched, matchedGains, type Comparison } from './phrase-comparison';
import { listeningProject } from './plan';

type Render = (project:Project, signal:AbortSignal, seconds:number, seek:number)=>Promise<Blob>;
export type PhraseWindow = { seek:number; seconds:number };

// Hear the editor's source track, including its unselected neighbours.
// Retain IDs, original beat coordinates, seed, bank, mixer and automation.
// An arrangement can place the same notes multiple times with different
// overrides, so this audition intentionally uses the source sound.
export function slapSource(project:Project,id:string) {
  const part=project.tracks.find(t=>t.id===id);
  if(!part)throw Error('Choose a bass track.');
  const source=listeningProject(project,'track',id,new Set());
  return {...source,bars:trackEditorBars(project,part),
    tracks:source.tracks.map(t=>t.id===id&&t.sections?{...t,sections:undefined}:t)};
}

// Share the window between A and B. Never cut the tail of a gate extension
// to the old duration. Several overlapping windows cover long selections.
export function phraseWindows(project:Project,trackId:string,selection:readonly string[]):PhraseWindow[] {
  const ids=new Set(selection);
  const score=slapSource(project,trackId);
  const notes=score.tracks.find(t=>t.id===trackId)!.notes.filter(n=>ids.has(n.id)&&n.velocity);
  if(!notes.length)return [];
  const tempo=new TempoMap(score);
  const start=tempo.secondsAt(Math.min(...notes.map(n=>n.start)));
  const end=tempo.secondsAt(Math.max(...notes.map(n=>n.start+n.duration)))+.8;
  const windows:PhraseWindow[]=[];
  // Render the actual export prefix where possible, including queued tails.
  for(let seek=start<=1?0:start-.4; seek<end; seek+=11){
    const seconds=Math.min(12,end-seek);
    windows.push({seek,seconds});
    if(seconds<12||seek+12>=end)break;
  }
  return windows;
}

type Take=Comparison['takes'][number];
type Progress=(take:1|2)=>void;
export function renderSlapPair(original:Project,approved:Project,id:string,window:PhraseWindow,
    render:Render,signal:AbortSignal,progress?:Progress):Promise<Comparison>{
  return renderPair(original,approved,id,window,render,signal,progress);
}

async function renderPair(original:Project,approved:Project,id:string,window:PhraseWindow,
    render:Render,signal:AbortSignal,progress?:Progress,reused?:Take):Promise<Comparison>{
  if(original===approved)throw Error('Choose at least one change to hear.');
  const one=async(p:Project,index:1|2)=>{
    signal.throwIfAborted();
    progress?.(index);
    signal.throwIfAborted();
    const blob=await render(slapSource(p,id),signal,window.seconds,window.seek);
    signal.throwIfAborted();
    const clip=await readProbe(blob);
    signal.throwIfAborted();
    return clip;
  };
  const a=reused??await one(original,1),b=await one(approved,2);
  if(a.rate!==b.rate||a.left.length!==b.left.length)throw Error('The playback device changed. Try again.');
  const identical=a.left.every((x,i)=>x===b.left[i]&&a.right[i]===b.right[i]);
  return {takes:[a,b],gains:matchedGains(a.rms,b.rms),identical,ending:undefined};
}

// Use the unscaled samples. The whole-phrase loudness trim can differ from
// frame zero, even when the first changed attack is several beats later.
export function changeWindow(pair:Comparison){
  const [a,b]=pair.takes;
  const first=a.left.findIndex((v,i)=>v!==b.left[i]||a.right[i]!==b.right[i]);
  if(first<0)return;
  const from=Math.max(0,first-Math.round(.2*a.rate));
  return {from,to:Math.min(a.left.length,from+Math.round(1.9*a.rate))};
}

type Device={
  readonly voiceContext:{readonly sampleRate:number};
  readonly generalDigest:string;
  readonly profileBanks:readonly {id:string;data:Blob}[];
  renderProbe:Render;
};
function sourceKey(device:Device,before:Project,id:string,part:PhraseWindow){
  return {device,context:device.voiceContext,rate:device.voiceContext.sampleRate,
    digest:device.generalDigest,banks:device.profileBanks.map(({id,data})=>({id,data})),
    before,contents:JSON.stringify(before),id,seek:part.seek,seconds:part.seconds};
}
type Key=ReturnType<typeof sourceKey>;
function sameSource(a:Key,b:Key){
  return a.device===b.device&&a.context===b.context&&a.rate===b.rate&&a.digest===b.digest&&
    a.before===b.before&&a.contents===b.contents&&a.id===b.id&&a.seek===b.seek&&a.seconds===b.seconds&&
    a.banks.length===b.banks.length&&a.banks.every((v,i)=>v.id===b.banks[i].id&&v.data===b.banks[i].data);
}

// One dialog owns a decoded pair plus one optional turn trial. Original arrays are shared
// between comparisons. Playback copies them and never changes cached PCM.
export function slapComparisons(){
  let source:{key:Key;take:Take}|undefined;
  let preview:{after:Project;contents:string;pair:Comparison}|undefined;
  let third:{contents:string;set:Comparison}|undefined;
  let generation=0;
  return {
    clear(){generation++;source=undefined;preview=undefined;third=undefined;},
    dropPreview(){generation++;preview=undefined;third=undefined;},
    get retainedBytes(){
      return [source?.take,preview?.pair.takes[1],third?.set.takes[2]].reduce((n,t)=>n+(t?t.left.byteLength+t.right.byteLength:0),0);
    },
    currentTrial(device:Device,before:Project,id:string,part:PhraseWindow,score:Project){
      return !!source&&!!third&&sameSource(source.key,sourceKey(device,before,id,part))&&
        third.contents===JSON.stringify(score);
    },
    async trial(device:Device,before:Project,id:string,part:PhraseWindow,pair:Comparison,
        score:Project,signal:AbortSignal):Promise<Comparison|undefined>{
      signal.throwIfAborted();
      if(!source||preview?.pair!==pair)return;
      const key=source.key,seq=++generation,contents=JSON.stringify(score);
      const check=()=>{
        signal.throwIfAborted();
        if(seq!==generation||!sameSource(key,sourceKey(device,before,id,part))||
            preview?.pair!==pair||preview.contents!==JSON.stringify(preview.after)||contents!==JSON.stringify(score))
          throw new DOMException('The turn changed. Try again.','AbortError');
      };
      check();
      if(third?.contents===contents)return third.set;
      third=undefined;
      const blob=await device.renderProbe(slapSource(score,id),signal,part.seconds,part.seek);
      check();
      const clip=await readProbe(blob);
      check();
      const set=matched([...pair.takes,clip]);
      third={contents,set};
      return set;
    },
    async compare(device:Device,before:Project,after:Project,id:string,part:PhraseWindow,signal:AbortSignal,
        progress?:Progress):Promise<Comparison>{
      signal.throwIfAborted();
      if(before===after)throw Error('Choose at least one change to hear.');
      const seq=++generation,key=sourceKey(device,before,id,part),contents=JSON.stringify(after);
      if(source&&!sameSource(source.key,key))source=undefined;
      if(source&&preview?.after===after&&preview.contents===contents)return preview.pair;
      preview=undefined;third=undefined;
      const check=()=>{
        signal.throwIfAborted();
        if(seq!==generation||!sameSource(key,sourceKey(device,before,id,part))||contents!==JSON.stringify(after))
          throw new DOMException('The comparison source changed. Please try again.','AbortError');
      };
      const pair=await renderPair(before,after,id,part,async(p,abort,seconds,seek)=>{
        check();
        return device.renderProbe(p,abort,seconds,seek);
      },signal,progress,source?.take);
      check();
      // Bound each take to 12 seconds at 192 kHz. Skip retention
      // for unusually large scores. Canceled jobs never populate the cache.
      if(key.contents.length+contents.length<=4_000_000&&pair.takes[0].left.length<=12*192000){
        source={key,take:pair.takes[0]};
        preview={after,contents,pair};
      }
      return pair;
    }
  };
}

// Keep the first loop byte-for-byte compatible. Find later passages in the
// untrimmed stereo difference. The threshold is for navigation only.
export function changeWindows(pair:Comparison){
  const first=changeWindow(pair);
  if(!first)return [];
  const windows=[first];
  const [a,b]=pair.takes;
  const rate=a.rate,length=a.left.length;
  if(first.to===length)return windows;
  const size=Math.max(1,Math.round(.01*rate));
  const blocks=new Float64Array(Math.ceil(length/size));
  let peak=0;
  for(let j=0;j<blocks.length;j++){
    const start=j*size,end=Math.min(start+size,length);
    let sum=0;
    for(let i=start;i<end;i++){
      const l=b.left[i]-a.left[i],r=b.right[i]-a.right[i];
      sum+=l*l+r*r;
    }
    const energy=blocks[j]=sum/(2*(end-start));
    peak=Math.max(peak,energy);
  }
  // Suppress quantization and fading tails. 10 ms RMS at least −84 dBFS
  // and at least 1% of the strongest difference block in this excerpt.
  const floor=Math.max(10**(-84/10),peak*.0001);
  const pre=Math.round(rate*.2),lengthLimit=Math.max(1,Math.round(rate*1.9));
  let covered=first.to;
  for(let j=0;j<blocks.length&&covered<length;j++){
    if(blocks[j]<floor||(j+1)*size<=covered)continue;
    if(j*size<covered){
      const end=Math.min((j+1)*size,length);
      let extra=0;
      for(let i=covered;i<end;i++)
        extra+=(b.left[i]-a.left[i])**2+(b.right[i]-a.right[i])**2;
      if(extra<2*(end-covered)*floor)continue;
    }
    const from=Math.max(0,j*size-pre);
    const to=Math.min(length,from+lengthLimit);
    if(to<=covered)continue;
    windows.push({from,to});covered=to;
  }
  return windows;
}
