import { ownsTone } from './humanize-history';
import { isSustained } from './sustained';
import { phraseGesture,readInferred } from './phrase-actions';
import { performanceControls } from './performance-controls';
import { interpretBass } from './auto-performance';
import { quickActions } from './articulation';
import { applicable, clearApprovals, performedNote,restoreRebuilt } from './reconstruction';
import { stringLayout } from '../audio/string-layout';
import { isFretted } from './families';
import { familyTouch, type Mechanism, type Movement, type TouchShape } from './family-touch';
import { activeInterpretation, automaticVoice } from './intelligence';
import { profileFor, regionFor, sampleContour } from './instrument-profile';
import { activeImpact, activeSustained, beginStrings, familyOf, modelTuning } from './modelling';
import { applyPhraseDecision, eligibleNote, noteContext, type PhraseDecision } from './phrase-decisions';
import { meterTicks, PPQ, type Note, type Project, type Track } from './project';
import { guidanceFor } from './reference-guidance';
import { TempoMap } from './tempo';

export { applyPhraseDecision, readDecisions, type StoredDecision, type PhraseDecision } from './phrase-decisions';

// Re-evaluate the inexpensive musical context on each pass. Memoize the
// resulting gestures by their actual dependencies, not project identity.
// A neighbouring edit can affect local contours, a later string crossing
// or a real residual. Unrelated bars retain their previous decisions.
const touches=new Map<string,{inputs:Movement; shape:TouchShape}>();
const capacity=16384;
const slots:string[]=[];
let evict=0;
let reused=0, computed=0;
export function phraseStats(){return {reused,computed,size:touches.size,capacity};}
function touchFor(key:string,inputs:Movement,live:boolean):TouchShape {
  const prior=touches.get(key);
  if(prior){
    let same=true;
    for(const k in inputs){
      const field=k as keyof Movement;
      if(field==='reference'){
        if(JSON.stringify(prior.inputs.reference)!==JSON.stringify(inputs.reference))same=false;
      }else if(inputs[field]!==prior.inputs[field])same=false;
    }
    if(same){reused++;return prior.shape;}
  }
  computed++;
  const shape=familyTouch(inputs);
  if(!live){
    if(!prior){
      if(slots.length<capacity)slots.push(key);
      else{
        touches.delete(slots[evict]);
        slots[evict]=key;
        evict=(evict+1)%capacity;
      }
    }
    touches.set(key,{inputs,shape});
  }
  return shape;
}

export function phraseAvailable(p:Project,t:Track):boolean {
  return activeInterpretation(t)&&!t.variation&&(!t.enhancement?.enabled||ownsTone(t))&&!t.contour&&!t.fingerprint&&
    !t.gestureTones&&!t.excitation&&!p.ensemble?.enabled&&!t.feel&&!t.musician&&
    !t.sections?.some(s=>s.musician)&&t.sound.repetition.voices===1&&
    !t.articulation?.physical?.companion.enabled;
}
function mechanismFor(t:Track,family:Movement['family']):Mechanism{
  const a=t.articulation,s=activeSustained(t),i=activeImpact(t);
  if(isFretted(family)&&a?.enabled&&a.blend&&a.physical?.enabled)return 'material';
  if(s?.enabled&&s.blend)return 'sustained';
  if(i?.enabled&&i.blend)return 'impact';
  return 'sample';
}

interface Attack {
  at:number;
  time:number;
  end:number;
  low:number;
  top:number;
  count:number;
  hands:number;
  velocity:number;
  lead:Note;
  index:number;
}
const order=(a:Note,b:Note)=>a.start-b.start||a.key-b.key||(a.id<b.id?-1:a.id>b.id?1:0);
function attacks(notes:Note[],tempo:TempoMap){
  const groups:Attack[]=[];
  for(const [index,n] of notes.entries()){
    if(groups.at(-1)?.at!==n.start){
      groups.push({at:n.start,time:tempo.secondsAt(n.start),end:0,low:n.key,top:n.key,count:0,
        hands:0,velocity:0,lead:n,index});
    }
    const a=groups[groups.length-1];
    a.end=Math.max(a.end,n.start+n.duration);
    a.top=n.key;
    a.count++;
    if(n.key!==35&&n.key!==36&&n.key!==44)a.hands++;
    a.velocity=Math.max(a.velocity,n.velocity);
    a.lead=n;
  }
  return groups;
}

// Preview uses the most recent contacts only. Never sort a full arrangement
// or ask a bank worker to complete before playing a new note.
function recentNotes(t:Track,n:Note) {
  const recent:Note[]=[];
  for(const a of t.notes){
    if(a.start>n.start||!a.velocity||a.id===n.id||a.start<n.start-PPQ*8)continue;
    if(recent.length===24&&order(a,recent[0])<0)continue;
    let i=recent.length;
    while(i&&order(a,recent[i-1])<0)i--;
    recent.splice(i,0,a);
    if(recent.length>24)recent.shift();
  }
  return [...recent,n].sort(order);
}

// Attacks are chronological. Visit each meter change at most once.
function pulseFor(p:Project){
  let meter=p.timeSignature,bar=0,start=0,index=0;
  const changes=p.meterChanges??[];
  return (tick:number)=>{
    while(index<changes.length){
      const change=changes[index];
      const next=start+(change.bar-bar)*meterTicks(meter);
      if(next>tick)break;
      start=next;
      bar=change.bar;
      meter=change.timeSignature;
      index++;
    }
    const span=meterTicks(meter);
    const offset=Math.floor((tick-start)/span);
    const unit=PPQ*4/meter[1];
    const beat=meter[1]===8&&meter[0]>=6&&meter[0]%3===0?unit*3:unit;
    const position=(tick-start-offset*span)/beat;
    const near=Math.abs(position-Math.round(position));
    return {beat,bar:bar+offset,accent:position<.035?1:near<.035?.62:near>.46?.14:-.18};
  };
}
function phraseStart(a:Attack,prior:Attack|undefined,tempo:TempoMap){
  return !prior||a.time-tempo.secondsAt(prior.end)>.19||a.time-prior.time>2.4;
}

interface Memory { note:Note;time:number;end:number;muted:boolean;repeat:number; }
function* steps(p:Project,source:Track,digest?:string,rate?:number,live?:Note,
    idle=false):Generator<void,PhraseDecision[],void>{
  const result:PhraseDecision[]=[];
  if(!phraseAvailable(p,source))return result;
  const policy=source.intelligence!;
  const t=automaticVoice(source,digest,rate);
  const performance=policy.performance!==false;
  const profile=policy.enhancement!==false?profileFor(t,digest,rate):undefined;
  if(!performance&&!profile)return result;
  const family=familyOf(t),mechanism=mechanismFor(t,family);
  const string=isFretted(family);
  const tempo=new TempoMap(p);
  const owned=applicable(source,p);
  const decisions=new Map(policy.decisions?.map(d=>[d.id,d]));
  const notes=live?recentNotes(t,live):t.notes.filter(n=>n.velocity>0).sort(order);
  if(idle)yield;
  const groups=attacks(notes,tempo);
  const pulse=pulseFor(p);
  // Use the guitar fretboard for a new guitar even if no model is
  // selected. beginStrings retains legacy layouts and explicit tunings.
  const fretboard=string?beginStrings(t):t;
  const layout=string?stringLayout(fretboard,notes,tempo):undefined;
  const tuning=string?modelTuning(fretboard):[];
  if(idle)yield;
  const memory=new Map<number,Memory>();
  const reference=guidanceFor(t);
  const expressive=policy.mode==='expressive';
  const impact=activeImpact(t);
  const controlled=!!t.automation?.some(a=>!['pan','reverb','chorus','echo'].includes(a.parameter))||
    !!t.sections?.some(s=>s.automation?.length);
  const guarded=performance&&!live?performanceControls(t,notes).guarded:undefined;
  const pitchLane=!!t.automation?.some(a=>a.parameter==='pitch'&&a.value!==0)||
    !!t.sections?.some(s=>s.automation?.some(a=>a.parameter==='pitch'&&a.value!==0));
  const slapBass=family==='bass'&&!live&&performance&&!controlled&&!t.sections&&!decisions.size&&!owned&&
    /slap|funk|popping/i.test(t.instrument.name)&&!/finger|mute|pick|synth|fretless/i.test(t.instrument.name)&&
    notes.every(n=>eligibleNote(n)&&!n.writtenControl&&!n.writtenDynamic);
  const hits=slapBass?interpretBass({...t,autoPerformance:{enabled:true,style:'funk',variation:0,rhythm:false}},p):undefined;
  const linkable=!live&&performance&&mechanism==='material'&&!t.sections?.length&&
    !controlled&&t.articulation!.legato>=50&&!t.sound.glide&&!t.sound.portamento&&
    !/slap|pop|mute|fretless|harmonic/i.test(t.instrument.name);
  const kicks=new Set<number>();
  if(family==='bass'&&!t.sections?.length)for(const peer of p.tracks){
    if(peer.muted||peer.sections?.length||!peer.instrument.isDrum)continue;
    for(const hit of peer.notes)if((hit.key===35||hit.key===36)&&hit.velocity>=65&&
      (!live||hit.start===live.start))kicks.add(hit.start);
  }
  let sustainedUntil=0,previousEnd=0;
  for(let i=0;i<groups.length;i++){
    const a=groups[i],prev=groups[i-1],next=groups[i+1];
    const entry=phraseStart(a,prev,tempo);
    const end=!live&&(!next||phraseStart(next,a,tempo));
    const distance=entry?0:a.time-prev.time;
    const interval=entry?0:a.top-prev.top;
    const crest=!entry&&interval>0&&!!next&&!end&&next.top<a.top;
    const {beat,accent,bar}=pulse(a.at);
    const gap=entry?1:a.time-tempo.secondsAt(prev.end);
    const join=gap<-.09||a.count>1||prev?.count!==1||Math.abs(interval)>7?0:
      Math.max(0,1-Math.max(0,gap)/.085);
    // Bounded look-behind resets the hand, bow and breath independently.
    // Nearby motif repetitions retain metric accents. A slow shared change
    // of effort across measures adds continuity without per-note jitter.
    let first=i,stroke=0;
    while(first>0&&i-first<7&&!phraseStart(groups[first],groups[first-1],tempo)){
      first--;
      stroke++;
    }
    const elapsed=a.time-groups[first].time;
    const breath=Math.min(1,elapsed/3.8);
    const bow=elapsed%1.55;
    const phase=Math.sin(p.seed%701+bar*.78);
    const spacing=entry?beat/2:Math.min(beat,a.at-prev.at);
    const alternate=!entry&&(stroke<7?stroke:Math.round(a.at/spacing))%2===1;
    const trend=entry?0:Math.min(1,Math.max(-1,(a.top-groups[first].top)/10));
    const percussive=family==='drums'||family==='metal';
    const melodic=percussive?0:.32*trend+.52*Number(crest);
    const metric=.84*(accent-.31)+.17*Number(entry)-.15*Number(end);
    const effort=metric+melodic+.13*phase;
    const monophonic=a.count===1&&sustainedUntil<=a.at&&(!next||next.at>=a.end);
    const solo=previousEnd<=prev?.at&&sustainedUntil<=a.at;
    previousEnd=sustainedUntil;
    sustainedUntil=Math.max(sustainedUntil,a.end);
    for(let j=0;j<a.count;j++){
      if(idle&&(a.index+j)%64===0)yield;
      const n=notes[a.index+j],length=tempo.secondsAt(n.start+n.duration)-a.time;
      const pos=layout?.get(n);
      const course=pos?.string??(family==='drums'&&[42,44,46].includes(n.key)?42:n.key);
      const last=memory.get(course);
      const age=last?a.time-last.time:Infinity;
      const remain=last?Math.max(0,a.time-last.end):Infinity;
      const muted=!!last?.muted&&age<.55;
      const carry=!last||muted||age>1.3||remain>.36?0:
        (last.note.velocity/127)*Math.exp(-age/(percussive?.6:1.45)-remain/(percussive?.22:.085));
      const repeat=last&&age<.8&&remain<.35&&!muted&&last.note.key===n.key?last.repeat+1:0;
      memory.set(course,{note:n,time:a.time,end:a.time+length,repeat,muted:
        n.articulation==='dead'||n.articulation==='palmMute'||!!(n.actions&&n.actions.mute!=='none')||
        family==='drums'&&(n.key===42||n.key===44)});
      if(live&&live.id!==n.id)continue;
      const pin=decisions.get(n.id);
      if(owned?.has(n.id)||!eligibleNote(n)||pin?.choice==='written'||impact?.overrides?.[n.key]||
        (impact?.technique&&impact.technique!=='normal'))continue;
      const previous=!entry&&prev.count===1?prev.lead:undefined;
      const priorPos=previous&&layout?.get(previous);
      const crossing=!!priorPos&&priorPos.string!==pos?.string;
      const reach=priorPos&&pos?Math.abs(priorPos.fret-pos.fret):0;
      // Do not touch the launch of an explicit link.
      const following=pos?.next;
      if(following&&layout?.get(following)?.from===n)continue;
      const region=regionFor(profile,n.key,n.velocity);
      const slow=!!region&&region.attackMs>42&&region.confidence>=.6;
      const marked=n.entryVelocity==='authored'||n.entryDuration==='authored';
      const precise=!!previous&&previous.velocity===n.velocity&&previous.duration===n.duration&&
        a.at-previous.start===n.duration;
      const localEffort=effort+(entry?0:Math.max(-.25,Math.min(.25,(a.velocity-prev.velocity)/80)));
      const inputs:Movement={
        family,mechanism,key:n.key,length,interval,accent,effort:localEffort,entry,end,crest,chord:a.count,
        rank:a.count>1?(n.key-a.low)/Math.max(1,a.top-a.low):.5,alternate,repeat,carry,join,
        crossing,reach,breath,bow,kick:kicks.has(n.start),muted,light:n.velocity<48,hands:a.hands,slow,
        expressive,controlled:controlled||marked,precise,reference
      };
      const sample=sampleContour(profile,n,repeat,t,live?0:length*1000);
      // The written attack is the best baseline for an isolated note.
      const isolated=entry&&(end||!!live)&&!(end&&groups.length>1&&length>=.62&&isSustained(family))&&a.count===1&&!expressive&&!reference&&!kicks.has(a.at);
      const shape=performance&&!isolated?touchFor(JSON.stringify([t.id,n.id]),inputs,!!live):undefined;
      const d:PhraseDecision={id:n.id,reason:shape?.reason??'Measured sample response',
        confidence:Math.round(100*Math.min(.96,.55+(a.count>1||repeat?.17:0)+
          (prev&&!entry?.07:0)+(next&&!end?.07:0)+.1*(region?.confidence??0)))/100};
      if(shape?.contour)d.contour={...shape.contour};
      if(shape?.noteColour)d.noteColour={...shape.noteColour,offsets:{...shape.noteColour.offsets}};
      if(sample)d.sample=sample;
      if(performance&&!isolated&&!pitchLane&&!guarded?.has(n.id)&&!n.writtenDynamic&&
        !(n.writtenControl&&live)&&!t.sound.glide&&!t.sound.portamento&&(!live||length>=.05)){
        const suggested=phraseGesture(inputs,{
          velocity:n.velocity,nextInterval:end||!next?undefined:next.top-a.top,
          beforeGap:gap,afterGap:next?next.time-tempo.secondsAt(a.end):Infinity,
          single:monophonic,canLink:!!previous&&solo&&!t.sections&&eligibleNote(previous)&&
            !owned?.has(previous.id)&&!decisions.has(previous.id)&&!guarded?.has(previous.id),
          sameCourse:!!priorPos&&!!pos&&!crossing&&priorPos.next===n&&priorPos.fret>0&&pos.fret>0,
          open:pos?.fret===0,fretted:!!pos&&pos.fret>=0&&pos.fret<=24&&pos.open===tuning[pos.string],
          trackName:t.name,preset:t.instrument.name,signature:p.keySignature,region,
          articulation:true,expression:true,amount:.85
        });
        if(suggested){
          d.actions=suggested.actions;
          if(suggested.swell)d.swell=suggested.swell;
          d.reason=(muted?'After damping · ':'')+suggested.reason;
        }
        const hit=hits?.get(n.id);
        if(hit?.fingering&&hit.confidence>=.88&&(hit.articulation==='slap'||hit.articulation==='pop')){
          const pair=hits?.get(notes[a.index+j+(hit.articulation==='slap'?1:-1)]?.id);
          if(pair?.fingering&&pair.confidence>=.88&&pair.articulation===(hit.articulation==='slap'?'pop':'slap')){
            d.actions=quickActions(hit.articulation);
            d.reason=hit.reason;
          }
        }
      }
      // Only a soft, quick, weak subdivision on an already available
      // physical string is a candidate for replacing a sampled attack.
      // No new string assignment, slides, slaps or taps from pitch alone.
      if(linkable&&(expressive||pin?.choice==='keep')&&previous&&pos&&priorPos&&solo&&a.count===1&&previous.start+previous.duration===a.at&&
        !crossing&&pos.open===tuning[pos.string]&&priorPos.open===pos.open&&
        priorPos.next===n&&eligibleNote(previous)&&!owned?.has(previous.id)&&decisions.get(previous.id)?.choice!=='written'&&
        !priorPos.from&&previous.velocity>=62&&n.velocity<=previous.velocity&&n.velocity>=42&&
        distance>=.076&&distance<=.31&&length>=.07&&length<=.47&&
        Math.abs(interval)>0&&Math.abs(interval)<=3&&accent<.4&&
        (n.velocity<=previous.velocity-7||(!marked&&precise&&join>.95))&&
        (reference?.connection??0)>-.4&&!(result.at(-1)?.id===previous.id&&result.at(-1)?.articulation)){
        d.articulation=interval>0?'hammer':'pull';
        d.actions=quickActions(d.articulation);
        d.from=previous.id;
        d.reason=interval>0?'Same-string hammer-on':'Same-string pull-off';
        d.confidence=.83;
      }
      if(pin?.choice==='keep'){
        if(pin.context!==noteContext(t,n,family))continue;
        const kept=pin.decision;
        if(kept.articulation&&(d.articulation!==kept.articulation||d.from!==kept.from))continue;
        const saved:PhraseDecision={id:n.id,confidence:kept.confidence,reason:kept.reason};
        if(performance){
          if(kept.actions){
            const actions=readInferred(kept.actions,family);
            if(actions)saved.actions=actions;
          }
          if(kept.swell)saved.swell=kept.swell;
          if(kept.contour)saved.contour={...kept.contour};
          if(kept.noteColour?.profile===family+':'+mechanism)saved.noteColour={
            profile:kept.noteColour.profile,offsets:{...kept.noteColour.offsets}};
          if(kept.articulation){saved.articulation=kept.articulation;saved.from=kept.from;}
        }
        // Pinned timbre is subject to the same bank, rate, local layer
        // and confidence checks as a fresh interpretation.
        if(kept.sample&&sample&&JSON.stringify(kept.sample)===JSON.stringify(sample))saved.sample=sample;
        if(saved.contour||saved.noteColour||saved.articulation||saved.actions||saved.swell||saved.sample)result.push(saved);
      }else if(d.contour||d.noteColour||d.articulation||d.actions||d.swell||d.sample)result.push(d);
    }
  }
  return result;
}

function interpret(p:Project,t:Track,digest?:string,rate?:number,live?:Note) {
  const next=steps(p,t,digest,rate,live).next();
  if(!next.done)throw Error('Unexpected yield during playback.');
  return next.value;
}

/** Batches prime the same cache as playback. No estimates are published
 * mid-performance. A cancelled batch cannot update score or audio state.
 * Skip prewarming when a whole track cannot fit inside the bounded cache. */
export function warmPhraseInBatches(project:Project,track:Track,digest?:string,rate?:number):()=>void{
  if(track.notes.length>capacity||!track.notes.length||!phraseAvailable(project,track))return ()=>{};
  const work=steps(project,track,digest,rate,undefined,true);
  let id=0,stopped=false;
  const idle=typeof window.requestIdleCallback==='function';
  function queue(initial=false){
    id=idle?window.requestIdleCallback(run,{timeout:850}):window.setTimeout(run,initial?180:12);
  }
  function run(deadline?:IdleDeadline){
    if(stopped)return;
    const start=performance.now();
    do{
      if(work.next().done)return;
    }while(performance.now()-start<5&&(!deadline||deadline.timeRemaining()>1));
    queue();
  }
  queue(true);
  return ()=>{
    stopped=true;
    if(idle)window.cancelIdleCallback(id);
    else window.clearTimeout(id);
  };
}
export function interpretPhrase(project:Project,track:Track,digest?:string,rate?:number):PhraseDecision[]{
  return interpret(project,track,digest,rate);
}
export function warmPhrase(project:Project,track:Track,digest?:string,rate?:number):void {
  interpret(project,track,digest,rate);
}
export function immediateDecision(project:Project,track:Track,note:Note,digest?:string,rate?:number):PhraseDecision|undefined{
  return eligibleNote(note)?interpret(project,track,digest,rate,note)[0]:undefined;
}
export function realizePhrase(project:Project,t:Track,digest?:string,rate?:number):Track{
  const owned=applicable(t,project);
  if(!activeInterpretation(t)&&!owned)return t;
  const track=phraseAvailable(project,t)?automaticVoice(t,digest,rate):t;
  // Approved rows replace inferred gestures. The measured layer correction
  // is independently gated at the *new* attack velocity and the actual rate.
  const unowned=owned?.size!==t.notes.length;
  const byId=new Map(unowned?interpretPhrase(project,track,digest,rate).map(d=>[d.id,d]):[]);
  const {intelligence,reconstruction,...out}=track;
  const direct=t.notes.some(n=>n.rebuilt&&!n.rebuilt.edited);
  const profile=(owned||direct)&&intelligence?.enhancement!==false?profileFor(t,digest,rate):undefined;
  const tempo=profile&&new TempoMap(project);
  if(byId.size||owned||direct&&profile)out.notes=t.notes.map(n=>{
    const row=owned?.get(n.id);
    if(!row){
      if(n.rebuilt&&!n.rebuilt.edited&&tempo){
        const clean={...n,actions:undefined,articulation:undefined,noteColour:undefined,contour:undefined};
        const measured=sampleContour(profile,clean,0,t,(tempo.secondsAt(n.start+n.duration)-tempo.secondsAt(n.start))*1000);
        if(measured)return {...n,contour:{...measured,...n.contour}};
      }
      return applyPhraseDecision(n,byId.get(n.id));
    }
    const value=performedNote(n,row);
    const sample=tempo&&sampleContour(profile,{...n,velocity:value.velocity},0,t,
      (tempo.secondsAt(value.start+value.duration)-tempo.secondsAt(value.start))*1000);
    if(sample)value.contour={...sample,...value.contour};
    return value;
  });
  return out;
}

export function setDecisions(project:Project,t:Track,ids:ReadonlySet<string>,choice:'keep'|'written'|'auto',
  digest?:string,rate?:number):Track{
  if(!ids.size)return t;
  if(choice!=='keep')t=restoreRebuilt(t,ids);
  if(!t.intelligence)return choice==='keep'?t:clearApprovals(t,ids);
  const notes=new Map(t.notes.map(n=>[n.id,n]));
  const decisions=new Map(t.intelligence.decisions?.filter(d=>notes.has(d.id)).map(d=>[d.id,d]));
  const suggestions=choice==='keep'?new Map(interpretPhrase(project,t,digest,rate).map(d=>[d.id,d])):undefined;
  const family=familyOf(t);
  for(const id of ids){
    const n=notes.get(id);
    if(!n)continue;
    if(choice==='auto')decisions.delete(id);
    else if(choice==='written')decisions.set(id,{id,choice});
    else{
      const decision=suggestions?.get(id);
      if(decision)decisions.set(id,{id,choice,context:noteContext(t,n,family),decision});
    }
  }
  return {...(choice==='keep'?t:clearApprovals(t,ids)),intelligence:{...t.intelligence,decisions:decisions.size?[...decisions.values()]:undefined}};
}
