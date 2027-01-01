import { watchProcessor } from './audio-readiness';
import type { Project } from '../core/project';
import { hasProcessing } from '../core/processing';
import { hasStudioFX, type MixEffects } from '../core/mix';
import { directKit, usesSpace } from '../core/space';
import { activeStroke, resolveNoteColour } from './articulation';
import { masterDelayFrames, type TraceStrike } from './stage-trace';
import { attackVelocity, type PlaybackPlan } from './plan';
import type { MasterEffects } from './master-effects';
import type { InstrumentRoutes } from './instrument-routes';
import type { InspectionStage } from './inspection-analysis';
import type { DynamicsProbe, Pair, SynthProbe } from './probe';
import type { StringExcitation } from './string-probe';

export interface SignalTrace {
  stages: InspectionStage[];
  attacks: StringExcitation[];
  sampleAttacks: number;
  strike?: TraceStrike;
  releaseMs?: number;
  seconds: number;
}
export interface TraceRequest {
  seconds:number;
  receive:(trace:SignalTrace)=>void;
}

export function clipAudio(data:Pair, rate:number, start=0, frames=data[0].length-start) {
  const audio=new AudioBuffer({length:frames,sampleRate:rate,numberOfChannels:2});
  for(let ch=0;ch<2;ch++) audio.getChannelData(ch).set(data[ch].subarray(start,start+frames));
  return audio;
}

// Short single-instrument sessions only. All taps use the actual worklet
// and graph in the WAV renderer. No diagnostic node is present on playback.
export class RenderInspection {
  private ports:MessagePort[]=[];
  private read<T>(port:MessagePort) {
    this.ports.push(port);
    return new Promise<T>(resolve=>{port.onmessage=({data})=>resolve(data);});
  }
  private request<T>(node:AudioWorkletNode,end:number) {
    const {port1,port2}=new MessageChannel();
    const result=this.read<T>(port1);
    node.port.postMessage({type:'inspect',end,port:port2},[port2]);
    return result;
  }

  attach(ctx:OfflineAudioContext,lead:number,q:TraceRequest,project:Project,plan:PlaybackPlan,
    routes:InstrumentRoutes,master:MasterEffects) {
    const rate=ctx.sampleRate;
    const length=Math.min(Math.round(rate*q.seconds),ctx.length-lead,Math.round(2*rate),192000);
    if(!(length>0))throw Error('Choose a short note for inspection.');
    const end=Math.ceil((lead+length)/128)*128;
    const track=project.tracks[0],{synth,insert}=routes.inspectionNodes(track.id);
    const source=this.request<SynthProbe>(synth,end);
    const first=plan.events.find(e=>e.on && !e.companion && attackVelocity(e)>0);
    // A crossfade can use two lanes at the same instant. Reject phrases and
    // chords rather than treating several gestures as one attack.
    let strike:TraceStrike|undefined;
    if(first && first.time<length/rate && plan.events.every(e=>!e.on || e.companion ||
      e.time>=length/rate || !attackVelocity(e) || e.time===first.time && e.key===first.key)){
      const partner=first.stroke && resolveNoteColour(first.stroke,first.key).settings.physical?.companion;
      strike={startMs:first.time*1000,drum:track.instrument.isDrum,fingerprint:first.touch?.fingerprint,
        companion:partner?.enabled?{offset:partner.offset,interval:partner.interval}:undefined};
    }
    const release=first && plan.events.find(e=>!e.on && e.lane===first.lane && e.key===first.key && e.time>first.time);
    const releaseMs=release && release.time*1000;
    const stages:InspectionStage[]=[];
    const add=(name:string,description:string,channels:Pair,scheduled=false,
      path:InspectionStage['path']=scheduled?'Model':'Bus',latencyFrames=0)=>{
      stages.push({name,description,path,latencyFrames,releaseMs,onsetMs:scheduled && first ? first.time*1000 : undefined,audio:clipAudio(channels,rate,lead,length)});
    };
    const taps:AudioNode[]=[];
    const order:((pairs:Pair[])=>void|Promise<void>)[]=[];
    const tap=(node:AudioNode,name:string,description:string)=>{
      const i=taps.push(node)-1;
      order.push(pairs=>add(name,description,pairs[i]));
    };
    const effects=(label:string,nodes:MasterEffects['inspectionNodes'],fx?:MixEffects)=>{
      if(!fx)return;
      if(fx.body || (fx.model!=='clean' && fx.blend))
        tap(nodes.colour,label+' colour','After the wet/dry mix and body resonance, before studio effects.');
      if(hasStudioFX(fx)) tap(nodes.studio,label+' studio','After the studio bus, including any active cabinet, harmonics and reflections.');
      if(nodes.dynamics && hasProcessing(fx.processing)){
        const dynamics=this.request<DynamicsProbe>(nodes.dynamics,end);
        order.push(async()=>{
          const d=await dynamics;
          // These taps follow the safety node but precede the limiter.
          const latency=label==='Master'?masterDelayFrames(rate):0;
          if(fx.processing?.eq.enabled) add(label+' EQ','After equalization and gain compensation.',d.eq,false,'Bus',latency);
          if(fx.processing?.compressor.enabled) add(label+' compressor','After compression and makeup, before limiting.',d.compressor,false,'Bus',latency);
        });
      }
    };
    if(insert){
      tap(insert.input,'Instrument input','Routed signal before inserts. Shared SoundFont returns bypass this bus.');
      effects('Instrument',insert,track.mixEffects);
      tap(insert.output,'Instrument output','After all active inserts, before placement in the room.');
    }
    const room=usesSpace(project.space) && project.tracks.some(t=>!directKit(t));
    tap(master.input,room?'Recording Space':'Master input',room?'Room output and shared returns, before mastering.':'Full stereo sum before master processing.');
    effects('Master',master.inspectionNodes,project.mixEffects);
    const observer=new AudioWorkletNode(ctx,'schreger-inspection',{
      numberOfInputs:taps.length,numberOfOutputs:1,outputChannelCount:[2],
      channelCountMode:'explicit',channelCount:2,processorOptions:{end,count:taps.length}
    });
    watchProcessor(observer,'Signal inspection');
    const monitored=this.read<Pair[]>(observer.port);
    taps.forEach((tap,i)=>tap.connect(observer,0,i));
    observer.connect(ctx.destination);
    return async (result:AudioBuffer)=>{
      const [p,buses]=await Promise.all([source,monitored]);
      const attack=p.excitation[0];
      if(attack){
        if(attack.frets || attack.evolving)
          add('Free vibration','Diagnostic sum of initial modes with pitch and damping, without further fret or bridge interaction.',p.free,true);
        add('String vibration',attack.spatial?'Modes after contact and coupling, before spatial pickup weighting.':'Modal sum. This voice incorporates listening position in its initial state.',p.vibration,true);
        if(attack.spatial) add('Pickup response',attack.diagnostics?.velocityPickup
          ? 'String velocity at the pickup, before the next fret reaction, envelope, contact sound and electronics.'
          : 'String modes weighted by the sensing position before envelope, contact sound and electronics.',p.pickup,true);
        if(p.circuitIn) add('Shaped string','With contact, envelope and tone before optional electronics and the output knee.',p.circuitIn,true);
      }
      const model=attack || plan.events.some(e=>e.on && activeStroke(e.stroke) && attackVelocity(e)>0);
      if(model) add('Physical model','The model contribution at its actual mix level, isolated by subtracting the sample and mechanical signals.',p.model,true);
      if(p.sampleAttacks){
        add('SoundFont','Sample branch with voice shaping, its actual gain and shared returns. A parallel source.',p.samples,false,'Sample');
        if(track.mixEffects?.noise) add('Mechanical contact','SoundFont branch including mechanical noise.',p.mechanical,false,'Sample');
      }
      if(p.sampleAttacks && model) add('Combined signal','Model and samples together before track effects, including shared returns.',p.combined);
      for(const append of order) await append(buses);
      add('Final output','Stereo render after master safety and any enabled processing, before 16-bit WAV conversion.',
        [result.getChannelData(0),result.getChannelData(1)],false,'Bus',masterDelayFrames(rate,project.mixEffects?.processing));
      q.receive({stages,strike,attacks:p.excitation,sampleAttacks:p.sampleAttacks,releaseMs,seconds:length/rate});
    };
  }
  close(){
    for(const port of this.ports) port.close();
    this.ports=[];
  }
}
