import { watchProcessor, retireProcessor } from './audio-readiness';
import type { Track } from '../core/project';
import { acousticPaths, acoustics, directKit, placementFor, spaceTail, usesSpace,
  type AcousticPath, type Placement, type Receiver, type RecordingSpace } from '../core/space';

// Web Audio runs the graph for both real-time and offline contexts. Update
// gains, filter shelves and delay taps in place while dragging a source.
function set(param:AudioParam, value:number, now?:number, tau=.014) {
  if (now===undefined) param.value=value;
  else param.setTargetAtTime(value,now,tau);
}

class Graph {
  private nodes:AudioNode[]=[];
  constructor(protected ctx:BaseAudioContext) {}
  protected keep<T extends AudioNode>(node:T) {
    this.nodes.push(node);
    return node;
  }
  protected gain(value=1,mono=false) {
    const node=this.keep(this.ctx.createGain());
    if (mono) { node.channelCountMode='explicit'; node.channelCount=1; }
    node.gain.value=value;
    return node;
  }
  protected shelf(type:'highshelf'|'lowshelf') {
    const node=this.keep(this.ctx.createBiquadFilter());
    node.type=type;
    node.frequency.value=type==='highshelf'?3000:250;
    return node;
  }
  close() {
    for(const node of this.nodes) node.disconnect();
    this.nodes=[];
  }
}

function response(s:RecordingSpace) {
  return {...acoustics(s),late:s.late,stereo:s.stereo};
}

class LateField extends Graph {
  readonly input=this.keep(this.ctx.createDelay(.11));
  private processor:AudioWorkletNode;
  private signature:string;
  constructor(destination:AudioNode,s:RecordingSpace) {
    super(destination.context);
    const settings=response(s);
    this.input.delayTime.value=s.preDelay/1000;
    this.signature=JSON.stringify(settings);
    this.processor=this.keep(new AudioWorkletNode(this.ctx,'schreger-space',{
      outputChannelCount:[2],channelCount:2,channelCountMode:'explicit',processorOptions:settings
    }));
    watchProcessor(this.processor,'Recording space');
    this.input.connect(this.processor).connect(destination);
  }
  update(s:RecordingSpace,now:number) {
    const settings=response(s);
    const signature=JSON.stringify(settings);
    set(this.input.delayTime,s.preDelay/1000,now,.03);
    if (signature!==this.signature) {
      this.processor.port.postMessage(settings);
      this.signature=signature;
    }
  }
  close() {
    retireProcessor(this.processor);
    this.processor.port.postMessage(null);
    super.close();
  }
}

class Path extends Graph {
  private delay:DelayNode;
  private level=this.gain(0);
  private treble=this.shelf('highshelf');
  private bass?:BiquadFilterNode;
  private pan=this.keep(this.ctx.createStereoPanner());
  private diffuse?:GainNode;
  readonly face:AcousticPath['face'];

  constructor(private from:AudioNode,destination:AudioNode,
    readonly capacity:number, path:AcousticPath) {
    super(destination.context);
    this.face=path.face;
    this.delay=this.keep(this.ctx.createDelay(capacity));
    this.from.connect(this.delay).connect(this.treble);
    if (this.face==='direct') {
      this.bass=this.shelf('lowshelf');
      this.treble.connect(this.bass).connect(this.level);
    } else this.treble.connect(this.level);
    this.level.connect(this.pan).connect(destination);
  }
  update(path:AcousticPath,blend:number,send:number,room?:LateField,now?:number) {
    if (room && !this.diffuse && this.face==='direct') {
      this.diffuse=this.gain(0);
      this.treble.connect(this.diffuse).connect(room.input);
    }
    set(this.delay.delayTime,path.delay,now,.035);
    set(this.treble.gain,path.treble,now);
    if (this.bass) set(this.bass.gain,path.bass,now);
    if (this.diffuse) set(this.diffuse.gain,send*blend,now);
    set(this.level.gain,path.gain*blend,now);
    set(this.pan.pan,path.pan,now);
  }
  mute(now?:number) {
    set(this.level.gain,0,now);
    if (this.diffuse) set(this.diffuse.gain,0,now);
  }
  close() {
    this.from.disconnect(this.delay);
    super.close();
  }
}

class Source extends Graph {
  readonly input=this.gain();
  directGain=1;
  private bypass=this.gain(0);
  private stereo=this.gain();
  private mono=this.gain(1,true);
  private focused=this.gain();
  private paths=new Map<string,Path>();
  private active=false;

  constructor(private destination:AudioNode,private wet:AudioNode,private count:number) {
    super(destination.context);
    this.input.connect(this.bypass).connect(this.destination);
    this.input.connect(this.stereo).connect(this.focused);
    this.input.connect(this.mono).connect(this.focused);
  }

  update(s:RecordingSpace,p:Placement,room:LateField|undefined,direct:boolean,now?:number) {
    const enabled=usesSpace(s) && !direct;
    this.directGain=enabled?0:1;
    set(this.bypass.gain,enabled?0:1,now);
    if (!enabled) {
      // The room may still be live for other instruments. Silence every
      // return and late send on this source, including pending delay taps.
      for (const tap of this.paths.values()) tap.mute(now);
      return;
    }
    const time=this.active?now:undefined;
    this.active=true;
    const width=s.perspective==='soundboard'?1:p.width/100;
    set(this.stereo.gain,width,time);
    set(this.mono.gain,1-width,time);
    const keep=new Set<string>();
    const traversed=Math.hypot(s.width,s.length,s.height)/343;
    // Mono early taps have much lower memory cost than duplicating a stereo
    // delay line per wall. Bound their number on wide, crowded stages.
    const receivers=s.micBlend>0 && s.micBlend<100?2:1;
    const budget=96*1024*1024/(4*this.ctx.sampleRate*this.count*receivers);
    const limit=Math.max(1,Math.min(6,Math.floor((budget-2*traversed)/(2*traversed))));
    const route=(r:Receiver,blend:number,prefix:string)=>{
      if (!blend) return;
      const [direct,...early]=acousticPaths(s,p,r);
      this.directGain+=blend*direct.gain;
      if (early.length>limit) early.sort((a,b)=>Math.abs(b.gain)-Math.abs(a.gain));
      // Diffuse radiation falls off more slowly than the direct path. It
      // reaches the network via the same propagation delay as that receiver.
      const distance=343*direct.delay;
      const roomLevel=s.perspective==='close'||s.perspective==='soundboard' ? .16 : 1;
      const send=roomLevel*p.send/100*10**(r.gain/20)*(s.compensate?1:1/(1+.08*distance)**.42);
      for(const path of [direct,...early.slice(0,limit)]) {
        const name=prefix+path.face;
        keep.add(name);
        let tap=this.paths.get(name);
        const first=path.face==='direct';
        const capacity=Math.max(.02,(first?1:2)*traversed+.002);
        if (!tap || tap.capacity<path.delay || tap.capacity>4*capacity) {
          tap?.close();
          const source=first?this.focused:this.reflections();
          tap=new Path(source,this.wet,capacity,path);
          this.paths.set(name,tap);
          tap.update(path,blend,send,room);
        } else tap.update(path,blend,send,room,time);
      }
    };
    route(s.listener,1-s.micBlend/100,'a');
    route(s.mic,s.micBlend/100,'b');
    for (const [k,v] of this.paths) {
      if (!keep.has(k)) {v.close();this.paths.delete(k);}
    }
  }

  private field?:GainNode;
  private reflections() {
    if (!this.field) {
      this.field=this.gain(1,true);
      this.input.connect(this.field);
    }
    return this.field;
  }

  close() {
    for (const path of this.paths.values()) path.close();
    this.paths.clear();
    super.close();
  }
}

export class SpaceBus {
  private sources=new Map<string,Source>();
  private late?:LateField;
  private wet:GainNode;
  private directIds:Set<string>;
  constructor(private destination:AudioNode,private settings:RecordingSpace,private trackIds:readonly string[]=[],
    private tracks:readonly Track[]=[]) {
    this.directIds=new Set(tracks.filter(directKit).map(t=>t.id));
    this.wet=destination.context.createGain();
    this.wet.gain.value=usesSpace(settings)?1:0;
    this.wet.connect(destination);
    if (usesSpace(settings) && settings.late) this.late=new LateField(this.wet,settings);
  }
  get tail() { return spaceTail(this.settings); }
  directGain(id:string) { return this.sources.get(id)?.directGain ?? 1; }
  private position(id:string) {
    return placementFor(this.settings,id,Math.max(0,this.trackIds.indexOf(id)),this.trackIds.length);
  }
  input(id:string):AudioNode {
    let source=this.sources.get(id);
    if (!source) {
      source=new Source(this.destination,this.wet,Math.max(1,this.trackIds.length));
      source.update(this.settings,this.position(id),this.late,this.directIds.has(id));
      this.sources.set(id,source);
    }
    return source.input;
  }
  update(s:RecordingSpace,tracks=this.tracks) {
    const previousIds=this.directIds;
    if (tracks!==this.tracks) {
      this.tracks=tracks;
      this.directIds=new Set(tracks.filter(directKit).map(t=>t.id));
    }
    const now=this.destination.context.currentTime;
    const enabled=usesSpace(s);
    const previous=this.settings;
    this.settings=s;
    // The stage emits immutable snapshots. Dragging just one pin should
    // never schedule hundreds of unrelated delay and EQ changes per frame.
    if ((Object.keys(s) as (keyof RecordingSpace)[]).every(k=>
      k==='sources' || k==='ambience' || s[k]===previous[k])) {
      if (enabled) for (const [id,source] of this.sources) {
        if (previous.sources[id]!==s.sources[id] || previousIds.has(id)!==this.directIds.has(id))
          source.update(s,this.position(id),this.late,this.directIds.has(id),now);
      }
      return;
    }
    set(this.wet.gain,enabled?1:0,now);
    if (enabled && s.late && !this.late) {
      this.late=new LateField(this.wet,s);
      // A late return enabled after playback began needs an input from
      // each existing direct path. Reconnect those sends without replacing
      // source nodes owned by the instrument and audio-track graph.
    } else if (this.late && enabled) this.late.update(s,now);
    for (const [id,source] of this.sources) source.update(s,this.position(id),this.late,this.directIds.has(id),now);
  }
  close() {
    for (const source of this.sources.values()) source.close();
    this.sources.clear();
    this.late?.close();
    this.wet.disconnect();
  }
}
