import { measurePhase } from './rc37-meter';
import { phaseOnset, type PhaseClip } from './rc37-phase';
import type { SignalTrace } from './inspect-render';
import type { ProcessingSettings } from '../core/processing';
import type { Fingerprint } from '../core/fingerprint';

// ProcessingStage always includes Web Audio's safety compressor, even at
// unity ratio. Model the nominal 6 ms pre-delay separately from any observed
// silence. The optional master limiter adds its own lookahead (dynamics.ts).
export function masterDelayFrames(rate: number, processing?: ProcessingSettings) {
  const limiter = processing?.limiter;
  return Math.floor(rate * .006) + (limiter?.enabled
    ? Math.round(rate * limiter.lookahead / 1000) + (limiter.truePeak ? 32 : 0) : 0);
}

export interface TraceStrike {
  startMs: number;
  drum?: boolean;
  fingerprint?: Fingerprint;
  companion?: { offset: number; interval: number };
}

export const traceBands = {
  contact: 'First contact · 5–20 kHz · 0–10 ms',
  developing: 'Developing attack · 2–5 kHz · 10–25 ms',
  late: 'Late attack · 2–5 kHz · 25–40 ms',
  ringing: 'Early ringing · 5–20 kHz · 40–80 ms',
  lower: 'Sustain · 2.5–3 kHz · 80–180 ms',
  upper: 'Sustain · 3–3.3 kHz · 80–180 ms',
  shoulder: 'Sustain · 3.3–4 kHz · 80–180 ms',
  octave: 'Sustain · near H2 · 80–180 ms'
};
type Band = keyof typeof traceBands;
const bands = Object.keys(traceBands) as Band[];
const db = (power:number) => 10*Math.log10(power);
const frames = (ms:number,rate:number) => Math.round(ms*rate/1000);
const duration = (samples:number,rate:number) => samples*1000/rate;

function measure(clip:PhaseClip, origin:number, spanMs:number, pitchHz:number) {
  const {rate,left,right}=clip;
  // Use one gain for all intervals on this tap. Use identical durations so
  // a downstream delay cannot inflate the level by truncating the tail.
  const length=Math.min(frames(spanMs,rate),left.length-origin);
  let power=0;
  for(let i=origin;i<origin+length;i++) power+=left[i]**2+right[i]**2;
  power/=2*length;
  const slice=(start:number,end:number)=>{
    if(spanMs+1e-8<end || !(power>1e-16))return;
    const i=origin+frames(start,rate),j=origin+frames(end,rate);
    return measurePhase({rate,left:left.subarray(i,j),right:right.subarray(i,j)},pitchHz);
  };
  const high=(x:ReturnType<typeof slice>)=>x?.highReliable ? x.powers[6]+x.powers[7]+x.powers[8] : undefined;
  const sustain=slice(80,180);
  const mid=(start:number,end:number)=>rate>=10000?slice(start,end)?.powers[5]:undefined;
  const levels:Record<Band,number|undefined>={
    contact:high(slice(0,10)),developing:mid(10,25),late:mid(25,40),ringing:high(slice(40,80)),
    lower:rate>=6000?sustain?.finePowers[1]:undefined,
    upper:rate>=6600?sustain?.finePowers[2]:undefined,
    shoulder:rate>=8000?sustain?.finePowers[3]:undefined,
    octave:sustain?.h2Power
  };
  // Ignore negligible contributions, including rounding noise on a
  // subtracted model branch. Never report silence as a perfect match.
  const readings={} as Record<Band,{rawDb:number;relativeDb:number}|null>;
  for(const key of bands){
    const value=levels[key];
    readings[key]=value!==undefined && value>power*1e-7
      ? {rawDb:db(value),relativeDb:db(value/power)}:null;
  }
  const crossing=(fraction:number)=>{
    const at=phaseOnset(clip,fraction);
    return at===null ? null : duration(at-origin,rate);
  };
  return {readings,peakHz:sustain?.peakHz??null,quietMs:crossing(.01),mainMs:crossing(.10)};
}

// Estimate mode centres on the same *output* clock. Companion delay sits
// after its contour and affects the ages that contribute to the mixed tap.
// The dispersion ratio is constant during a strike, the pitch is not.
function modalEvidence(trace:SignalTrace,rate:number,referenceHz:number|null,outputHz:number|null){
  const {fingerprint:fp,companion}=trace.strike!;
  return trace.attacks.flatMap(attack=>{
    const snapshots=attack.diagnostics?.frames;
    if(!snapshots?.length || !snapshots[0].fundamental || (attack.course&&!companion))return [];
    const key=attack.key+(attack.course?companion!.interval:0);
    const delayMs=attack.course?duration(frames(companion!.offset+(attack.course-1)*.45,rate),rate):0;
    const time=130-delayMs;
    const frame=snapshots.reduce((a,b)=>Math.abs(a.ms-time)<=Math.abs(b.ms-time)?a:b);
    if(Math.abs(frame.ms-time)>5 || !frame.fundamental)return [];
    const modes=attack.partials.slice(0,frame.active).map((m,index)=>{
      const hz=m.hz*frame.fundamental/snapshots[0].fundamental;
      return {order:m.n,hz,stretchHz:hz-m.n*frame.fundamental,weight:m.weight,energy:frame.actual[index]};
    });
    if(!modes.length)return [];
    const targets:{label:string;hz:number}[]=[];
    if(referenceHz)targets.push({label:'Reference peak',hz:referenceHz});
    if(outputHz)targets.push({label:'Output peak',hz:outputHz});
    if(fp?.blend)fp.modes.forEach((m,index)=>{
      const hz=m.hz*2**((key-m.key)*m.follow/1200);
      if(m.db && hz>=2000 && hz<=5000 && hz<rate*.465)
        targets.push({label:'Band '+(index+1)+' · '+m.follow+'% follow',hz});
    });
    return targets.flatMap(target=>{
      const nearest=modes.reduce((a,b)=>Math.abs(a.hz-target.hz)<=Math.abs(b.hz-target.hz)?a:b);
      if(Math.abs(nearest.hz-target.hz)>frame.fundamental)return [];
      return [{course:attack.course,delayMs,ageMs:frame.ms,target,nearest,gapHz:nearest.hz-target.hz}];
    });
  });
}

// Independent observations, never a serial inference from the physical
// model to the SoundFont. A tap can disagree with the final reference and
// still be functioning as intended. No parameter or audio is changed.
export function inspectTrace(reference:PhaseClip,trace:SignalTrace,pitchHz:number){
  const {strike,stages}=trace;
  if(!strike || !stages.length)return;
  const at=phaseOnset(reference,.01);
  if(at===null)return;
  const inputs=stages.map(stage=>{
    const {audio,latencyFrames=0}=stage;
    const rate=audio.sampleRate;
    const clip={rate,left:audio.getChannelData(0),right:audio.getChannelData(audio.numberOfChannels-1)};
    const origin=frames(strike.startMs,rate)+latencyFrames;
    return {stage,clip,origin,delayMs:duration(latencyFrames,rate)};
  });
  const spanMs=Math.min(duration(reference.left.length-at,reference.rate),
    (trace.releaseMs??Infinity)-strike.startMs,
    ...inputs.map(({clip,origin})=>duration(clip.left.length-origin,clip.rate)));
  if(!(spanMs>=10) || strike.startMs<0)return;
  const pitch=strike.drum?0:pitchHz;
  const target=measure(reference,at,spanMs,pitch);
  const rows=inputs.map(({stage,clip,origin,delayMs})=>{
    const value=measure(clip,origin,spanMs,pitch);
    const delta={} as Record<Band,number|null>;
    for(const key of bands) {
      const a=target.readings[key],b=value.readings[key];
      delta[key]=a&&b?b.relativeDb-a.relativeDb:null;
    }
    return {name:stage.name,path:stage.path??'Bus',delayMs,...value,delta};
  });
  const output=rows[rows.length-1];
  const metrics=bands.map(key=>{
    const final=output.delta[key];
    const first:string[]=[];
    if(final!==null && Math.abs(final)>=1) {
      for(const path of ['Model','Sample','Bus']){
        const row=rows.find(row=>row.path===path && (row.delta[key]??0)*Math.sign(final)>=1);
        if(row)first.push(row.name);
      }
    }
    return {key,label:traceBands[key],final,first};
  }).sort((a,b)=>Math.abs(b.final??0)-Math.abs(a.final??0));
  const modes=spanMs>=180
    ? modalEvidence(trace,inputs[0].clip.rate,target.peakHz,output.peakHz):[];
  return {spanMs,startMs:strike.startMs,referenceMs:duration(at,reference.rate),target,rows,metrics,modes};
}
