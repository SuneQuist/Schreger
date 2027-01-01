// Device activation belongs in the input event. No timer, import or storage
// read may intervene between the gesture and the call to resume().
export function audioDeadline<T>(work:PromiseLike<T>, stage:string, ms=15000, signal?:AbortSignal):Promise<T> {
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>finish(()=>reject(Error(stage+' timed out. Try Restart audio engine in Audio Health.'))),ms);
    const cancel=()=>finish(()=>reject(signal?.reason ?? Error('Audio cancelled.')));
    function finish(done:()=>void) {
      clearTimeout(timer);
      signal?.removeEventListener('abort',cancel);
      done();
    }
    Promise.resolve(work).then(value=>finish(()=>resolve(value)),error=>finish(()=>reject(error)));
    if(signal?.aborted) cancel();
    else signal?.addEventListener('abort',cancel,{once:true});
  });
}

function session() {
  try { return (globalThis.navigator as Navigator & {audioSession?:{type:string}})?.audioSession; }
  catch { return; }
}
let previous:string|undefined, mics=0, playback=0;
function category(){
  try {
    const s=session();
    if(!s)return;
    if(mics || playback) previous ??= s.type;
    const type=mics?'play-and-record':playback?'playback':previous;
    if(type && s.type!==type) s.type=type;
    if(!mics && !playback) previous=undefined;
  } catch { /* Optional, including browsers with read-only categories. */ }
}
export function audioLease(microphone=false) {
  if(microphone)mics++; else playback++;
  category();
  let active=true;
  return ()=>{
    if(!active)return;
    active=false;
    if(microphone)mics--; else playback--;
    category();
  };
}
export function capabilities(){
  let audioSession='unsupported';
  try {audioSession=session()?.type??audioSession;} catch {audioSession='unavailable';}
  return {secure:globalThis.isSecureContext===true, audio:typeof AudioContext==='function',
    worklets:typeof AudioWorkletNode==='function',offline:typeof OfflineAudioContext==='function',
    microphone:!!globalThis.navigator?.mediaDevices?.getUserMedia,audioSession};
}

export type DeviceEvent='failed'|'suspended'|'interrupted';
type Failure=(status:DeviceEvent,reason:string)=>void;
const guards=new WeakMap<BaseAudioContext,AudioGuard>();
export class AudioGuard {
  private abort=new AbortController();
  get signal(){return this.abort.signal;}
  private timer?:ReturnType<typeof setInterval>;
  private last=0;
  private since=0;
  private waiting=false;
  private enabled=false;
  constructor(private ctx:BaseAudioContext,private notify:Failure){guards.set(ctx,this);}
  fail(reason:string){
    if(this.signal.aborted)return;
    this.abort.abort(Error(reason));
    this.notify('failed',reason);
  }
  private observe=()=>{
    if(this.signal.aborted)return;
    const state=String(this.ctx.state);
    if(state==='closed')return this.fail('Audio device closed unexpectedly.');
    if(state!=='running'){
      if(!this.waiting){
        this.waiting=true;
        this.notify(state==='interrupted'?'interrupted':'suspended','Audio paused by the device. Tap Resume audio.');
      }
      this.since=performance.now();
    } else if(this.last!==this.ctx.currentTime || globalThis.document?.hidden || this.waiting){
      this.last=this.ctx.currentTime;
      this.since=performance.now();
    } else if(performance.now()-this.since>2800) this.fail('Audio clock stopped. Restart audio in Audio Health.');
  };
  start(){
    this.signal.throwIfAborted();
    if(this.enabled)return;
    this.enabled=true;
    this.since=performance.now();
    this.ctx.addEventListener('statechange',this.observe);
    this.timer=setInterval(this.observe,500);
    this.observe();
  }
  resumed(){this.waiting=false;this.since=performance.now();}
  close(){
    clearInterval(this.timer);
    if(this.enabled)this.ctx.removeEventListener('statechange',this.observe);
    guards.delete(this.ctx);
    this.abort.abort();
  }
}

// A late processorerror from a retired insert or bank must not stop
// playback on its replacement. Nodes can be discarded within one context.
const detach=new WeakMap<AudioWorkletNode,()=>void>();
export function retireProcessor(node:AudioWorkletNode){
  detach.get(node)?.();
  detach.delete(node);
}
export function watchProcessor(node:AudioWorkletNode,role:string){
  const guard=guards.get(node.context);
  if(!guard)return;
  retireProcessor(node);
  const fail=()=>guard.fail(role+' stopped. Restart audio in Audio Health.');
  node.addEventListener('processorerror',fail,{once:true});
  detach.set(node,()=>node.removeEventListener('processorerror',fail));
}
export async function resumeAudio(ctx:AudioContext,timeout=5000) {
  const guard=guards.get(ctx);
  guard?.signal.throwIfAborted();
  category();
  if(String(ctx.state)==='closed') throw Error('This audio device has closed. Restart audio in Audio Health.');
  const before=ctx.currentTime;
  const start=performance.now();
  await audioDeadline(ctx.resume(),'Audio device activation',timeout,guard?.signal);
  while(ctx.state!=='running' || !(ctx.currentTime>before)){
    guard?.signal.throwIfAborted();
    if(performance.now()-start>=timeout || String(ctx.state)==='closed')
      throw Error('Audio clock did not start ('+ctx.state+'). Tap Resume audio or restart the engine.');
    await new Promise(resolve=>setTimeout(resolve,16));
  }
  guard?.signal.throwIfAborted();
  guard?.resumed();
}

export type AudioMode='automatic'|'full'|'compatibility';
// A late scheduler callback measures scheduling pressure, not audio-thread
// CPU. Require repeated misses to enter and sustained headroom to leave.
export class LiveBudget {
  mode:AudioMode='automatic';
  private late:number[]=[];
  private last?:number;
  private limited=false;
  misses=0;
  changes=0;
  private lastFrame?:number;
  maxTimerGapMs=0;
  maxFrameGapMs=0;
  slowFrames=0;
  lateBatches=0;
  maxNoteDelayMs=0;
  frame(time:number,hidden:boolean){
    const was=this.lastFrame;
    this.lastFrame=hidden?undefined:time;
    if(hidden || was===undefined)return;
    const gap=time-was;
    if(gap>100)this.slowFrames++;
    this.maxFrameGapMs=Math.max(this.maxFrameGapMs,Math.round(gap));
  }
  dueNote(delaySeconds:number){
    if(delaySeconds<=.005)return;
    this.lateBatches++;
    this.maxNoteDelayMs=Math.max(this.maxNoteDelayMs,Math.round(delaySeconds*1000));
  }
  get reduced(){return this.mode==='compatibility'||(this.mode==='automatic' && this.limited);}
  get latePercent(){return this.late.length?Math.round(this.late.reduce((s,n)=>s+n,0)*100/this.late.length):null;}
  reset(){
    this.last=this.lastFrame=undefined;
    this.late=[];this.limited=false;
    this.maxTimerGapMs=this.maxFrameGapMs=this.slowFrames=0;
    this.lateBatches=this.maxNoteDelayMs=0;
  }
  sample(now:number,interval:number){
    const was=this.last;
    this.last=now;
    if(was===undefined)return;
    this.maxTimerGapMs=Math.max(this.maxTimerGapMs,Math.round(now-was));
    const delayed=Number(now-was>interval*2);
    this.misses+=delayed;
    this.late.push(delayed);
    if(this.late.length>100)this.late.shift();
    const next=this.limited?this.late.includes(1):!!delayed && this.late.slice(-20).reduce((s,n)=>s+n,0)>=3;
    if(next!==this.limited){this.changes++;this.limited=next;}
  }
}
