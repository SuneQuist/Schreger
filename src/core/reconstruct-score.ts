// An explicit, pure inference pass. No playback timers, live instrument state,
// device probes or prior reconstruction output enter here.
import { phraseGesture } from './phrase-actions';
import { quickActions } from './articulation';
import { stringLayout } from '../audio/string-layout';
import { renderTrackSections } from './arrangement-render';
import { interpretBass } from './auto-performance';
import type { Contour } from './contour';
import { isFretted, type Family } from './families';
import { familyTouch, type Mechanism } from './family-touch';
import { profileFor, regionFor, type InstrumentProfile } from './instrument-profile';
import { activeImpact, activeSustained, beginStrings, familyOf, modelTuning } from './modelling';
import { readNoteColour } from './note-colour';
import { performanceControls } from './performance-controls';
import { trackOwner, type Scope } from './reconstruction';
import { eligibleNote } from './phrase-decisions';
import { barBoundaries, boundaryIndex, clamp, PPQ, type Note, type Project, type Track } from './project';
import { guidanceFor } from './reference-guidance';
import { isSustained } from './sustained';
import { TempoMap } from './tempo';

export interface RebuildOptions {
  style:'subtle'|'natural'|'expressive';
  strength:number;
  velocity:boolean;
  timing:boolean;
  length:boolean;
  articulation:boolean;
  expression:boolean;
  respect:boolean;
  // Per-part review choice. Does not override written dynamics or locks.
  controllerVelocity?:Record<string,boolean>;
}
export const naturalOptions:RebuildOptions = {
  style:'natural',strength:85,velocity:true,timing:false,length:false,
  articulation:true,expression:true,respect:true
};
export type PerformanceRole='melody'|'bass'|'percussion'|'accompaniment'|'harmony';
export interface RebuiltNote {
  id:string;
  velocity?:number;
  actions?:Note['actions'];
  inferredAction?:string;
  delay?:number;
  length?:number;
  contour?:Contour;
  swell?:number;
  articulation?:Note['articulation'];
  noteColour?:Note['noteColour'];
  fingering?:Note['fingering'];
  reason:string;
}
export interface PartProposal {
  id:string;
  role:PerformanceRole;
  diagnosis:string;
  reasons:string[];
  controllerVelocity?:boolean;
  notes:RebuiltNote[];
}

const ordered=(a:Note,b:Note)=>a.start-b.start||a.key-b.key||(a.id<b.id?-1:a.id>b.id?1:0);
const onGrid=(tick:number)=>[PPQ/8,PPQ/12].some(step=>Math.abs(tick-Math.round(tick/step)*step)<=1);
const tenth=(x:number)=>Math.round(x*10)/10;
const kick=(key:number)=>key===35||key===36;
const kit=(f:Family)=>f==='drums'||f==='metal';
const held=(f:Family)=>isSustained(f)&&f!=='synth';

export function inferRole(t:Track):PerformanceRole {
  if(t.balance?.role)return t.balance.role;
  const f=familyOf(t);
  if(kit(f))return 'percussion';
  if(/\b(lead|solo|melody|theme)\b/i.test(t.name))return 'melody';
  if(/\b(comp|comping|accompaniment|rhythm|backing|strum)\b/i.test(t.name))return 'accompaniment';
  if(f==='bass'||/\b(bass|contrabass|tuba)\b/i.test(t.name))return 'bass';
  if(/\b(pad|chords?|harmony|choir)\b/i.test(t.name))return 'harmony';
  const ticks=new Set<number>();
  let total=0,sum=0,long=0;
  for(const n of t.notes)if(n.velocity){
    ticks.add(n.start); total++; sum+=n.key;
    if(n.duration>=PPQ*1.5)long++;
  }
  if(!total)return 'harmony';
  if(ticks.size<total*.69)return long>total/2?'harmony':'accompaniment';
  if(sum/total<46)return 'bass';
  if(long>total*.68&&f!=='voice')return 'harmony';
  return held(f)||sum/total>=61?'melody':'accompaniment';
}

export function performanceEvidence(notes:Note[]){
  const bins=new Uint32Array(128);
  let min=127,max=0,mode=0,grid=0,marked=0,notation=0,rising=0,falling=0,prior=0;
  for(const n of notes){
    min=Math.min(min,n.velocity); max=Math.max(max,n.velocity);
    if(++bins[n.velocity]>bins[mode])mode=n.velocity;
    if(onGrid(n.start))grid++;
    if(n.writtenDynamic)marked++;
    if(n.notation?.voice!==undefined||n.notation?.spelling)notation++;
    if(prior&&prior<n.velocity)rising++;
    if(prior&&prior>n.velocity)falling++;
    prior=n.velocity;
  }
  const count=notes.length;
  const uniform=min===max,narrow=max-min<=9;
  const dominant=bins[mode]>=.8*count;
  const clipped=(bins[127]+bins[126])>=.55*count;
  const high=min>=112||dominant&&mode>=114,low=max<=36||dominant&&mode<=33;
  const rigid=grid>=.92*count;
  const ramp=(rising>=2&&!falling)||(falling>=2&&!rising);
  const flat=uniform||!ramp&&(narrow||dominant||clipped);
  const likelyScore=notation>.8*count&&rigid;
  // A grid is weak evidence on its own. Preserve a played crescendo even
  // when quantized. Never mistake the tails of a two-level part for errors.
  const label=uniform?'Uniform velocity '+min:ramp?'Written dynamic progression':clipped?'Frequent peaks at 126–127':
    dominant?'Repeated velocity '+mode:narrow?'Narrow velocity range':
    high?'Very strong velocities':low?'Very soft velocities':'Varied dynamics';
  return {uniform,narrow,dominant,clipped,high,low,mode,min,max,rigid,flat,marked,
    label:(likelyScore?'Score notation · ':'')+label+(uniform&&high?' · very strong':uniform&&low?' · very soft':'')+
      (count>=4?(rigid?' · grid timing':' · varied timing'):' · short sample')};
}
type Evidence=ReturnType<typeof performanceEvidence>;

// Use a meter index once per job. Section placement can differ from written
// time. Shared source IDs get one decision from their earliest occurrence.
function ensemble(p:Project,roles:PerformanceRole[]) {
  const edges=barBoundaries(p,p.bars),bars=p.bars;
  const beat=new Float64Array(bars),accents=new Uint32Array(bars);
  const hits=new Set<number>(),leaders=new Set<number>(),activity=new Set<number>();
  let index=0,meter=p.timeSignature;
  for(let i=0;i<bars;i++){
    const change=p.meterChanges?.[index];
    if(change?.bar===i){meter=change.timeSignature;index++;}
    beat[i]=PPQ*4/meter[1]*(meter[1]===8&&meter[0]>=6&&meter[0]%3===0?3:1);
  }
  const placed=p.tracks.map((t,i)=>{
    const times=new Map<string,number>(),role=roles[i];
    // Controller overrides and mix settings do not affect rhythmic context.
    const windows=t.sections?renderTrackSections({...t,automation:undefined,
      sections:t.sections.map(s=>({...s,automation:undefined,sound:undefined}))}):[{track:t}];
    const used=new Set<number>();
    for(const run of windows)for(const n of run.track.notes){
      if(!n.velocity)continue;
      if(t.sections&&(!times.has(n.id)||times.get(n.id)!>n.start))times.set(n.id,n.start);
      const bar=boundaryIndex(edges,n.start);
      const cell=Math.floor(n.start/(PPQ/2));
      if(role==='melody')leaders.add(cell);
      if(t.instrument.isDrum&&kick(n.key)&&n.velocity>=50)hits.add(Math.round(n.start/(PPQ/32)));
      if(!used.has(cell)){used.add(cell);activity.add(cell);accents[bar]++;}
    }
    return times;
  });
  const end=edges[bars];
  function context(i:number,n:Note){
    const tick=placed[i].get(n.id)??n.start;
    const bar=boundaryIndex(edges,tick),unit=beat[bar];
    const position=(tick-edges[bar])/unit;
    const near=Math.abs(position-Math.round(position));
    const accent=position<.035?1:near<.035?.55:near>.46?.1:-.21;
    const cell=Math.floor(tick/(PPQ/2));
    const density=accents[bar]/Math.max(1,2*(edges[bar+1]-edges[bar])/PPQ);
    const prev=bar?accents[bar-1]/Math.max(1,2*(edges[bar]-edges[bar-1])/PPQ):density;
    const climb=clamp(density-prev,-2,2);
    const cue=hits.has(Math.round(tick/(PPQ/32)));
    const transition=!activity.has(cell+1)||bar<bars-1&&edges[bar+1]-tick<=unit*.5&&accents[bar+1]>accents[bar];
    return {tick,bar,unit,position,accent,density,climb,cue,transition,lead:leaders.has(cell)};
  }
  return {context,end};
}
type Ensemble=ReturnType<typeof ensemble>;
type Pulse=ReturnType<Ensemble['context']>;

interface Group {
  first:number; count:number; low:number; top:number; start:number; end:number;
  time:number; duration:number; firstInPhrase:number; lastInPhrase:number;
  pulse:Pulse; blocked:boolean; repeat:number;
}
function groupNotes(notes:Note[],i:number,e:Ensemble,tempo:TempoMap){
  const groups:Group[]=[];
  for(const [k,n] of notes.entries()){
    if(groups.at(-1)?.start!==n.start){
      const pulse=e.context(i,n);
      groups.push({first:k,count:0,low:n.key,top:n.key,start:n.start,end:n.start,time:tempo.secondsAt(pulse.tick),
        duration:0,firstInPhrase:0,lastInPhrase:0,pulse,blocked:false,repeat:0});
    }
    const a=groups[groups.length-1];
    a.top=n.key;a.count++;a.end=Math.max(a.end,n.start+n.duration);
    a.duration=Math.max(a.duration,tempo.secondsAt(a.pulse.tick+n.duration)-a.time);
  }
  const motifs=new Map<string,number>();
  // Bound runs at rests, jumps between source windows and two-bar cadences
  // so unrelated edits do not reshape a whole continuous stream.
  for(let k=0;k<groups.length;){
    const a=groups[k];
    let last=k;
    while(last+1<groups.length&&last-k<15){
      const x=groups[last],y=groups[last+1];
      if(y.time-x.time-x.duration>.205||y.pulse.tick-x.pulse.tick!==y.start-x.start||
         Math.floor(y.pulse.bar/2)!==Math.floor(a.pulse.bar/2))break;
      last++;
    }
    const key=groups.slice(k,last+1).map(g=>[g.top-a.top,g.count,g.start-a.start,g.end-g.start].join(',')).join('/');
    const repeated=last-k>=2?(motifs.get(key)??0):0;
    motifs.set(key,repeated+1);
    for(let j=k;j<=last;j++){
      groups[j].firstInPhrase=k;groups[j].lastInPhrase=last;
      groups[j].repeat=repeated;
    }
    k=last+1;
  }
  return groups;
}

// Use the very same cadence, tempo, chord and rest boundaries as the
// reconstruction pass. The caller has already chosen a single source window.
export function phraseAround(p:Project,t:Track,anchorId:string|undefined,position:number):Set<string>{
  const notes=t.notes.filter(n=>n.velocity>0).sort(ordered);
  if(!notes.length)return new Set();
  const view={...p,tracks:[{...t,notes,sections:undefined}]};
  const groups=groupNotes(notes,0,ensemble(view,['melody']),new TempoMap(p));
  let index=anchorId?notes.findIndex(n=>n.id===anchorId):-1;
  if(index<0){
    // Favor the most recent sounding attack, then the closest gap edge.
    let nearest=Infinity;
    for(const [i,n] of notes.entries()){
      const distance=position>=n.start&&position<n.start+n.duration?0:
        Math.max(n.start-position,position-n.start-n.duration+1);
      if(distance<=nearest){index=i;nearest=distance;}
    }
  }
  const group=groups.find(a=>a.first<=index&&index<a.first+a.count)!;
  const start=groups[group.firstInPhrase].first, last=groups[group.lastInPhrase];
  return new Set(notes.slice(start,last.first+last.count).map(n=>n.id));
}

// Mid-phrase playing centres in MIDI units, before instrument response,
// ensemble role, accents or the original musical dynamics are considered.
const centres:Record<Family,number>={
  piano:74,keys:78,bass:85,nylon:72,acoustic:79,electric:82,bowed:71,reed:74,
  flute:70,brass:80,freeReed:76,voice:73,drums:86,metal:68,synth:80,other:77
};
function pulseWeight(f:Family,n:Note,p:Pulse,isKit:boolean){
  if(f!=='drums'||!isKit)return 0;
  if(kick(n.key))return 7;
  if([38,39,40].includes(n.key))return Math.abs(p.position%2-1)<.05?12:-7;
  if([42,44,46,51,53,59].includes(n.key))return -12;
  return p.transition?4:0;
}

// Adapt the *intensity spread* to measured local response. Never select
// another key or cross a sample-layer boundary on this compensation step.
function response(profile:InstrumentProfile|undefined,key:number,centre:number,velocity:number){
  const region=regionFor(profile,key,velocity);
  if(!profile||profile.confidence<.55||!region||region.confidence<.66)return velocity;
  let other:typeof region|undefined;
  for(const r of profile.regions)if(r.key===region.key&&r.confidence>=.66&&r.low===region.low&&
    r.high===region.high&&Math.abs(r.velocity-region.velocity)>=16&&
    (!other||Math.abs(r.velocity-velocity)<Math.abs(other.velocity-velocity)))other=r;
  if(!other)return velocity;
  const slope=(region.level-other.level)/(region.velocity-other.velocity);
  if(!Number.isFinite(slope)||slope<=0)return velocity;
  // Around MIDI 80, 0.21 dB/unit approximates a quadratic amplitude law.
  // Limit compensation in either direction when the probe pair is distant.
  const delta=clamp((velocity-centre)*clamp(.21/slope-1,-.28,.25),-5,5);
  const proposed=clamp(Math.round(velocity+delta),region.low,region.high);
  return regionFor(profile,key,proposed)===region?proposed:velocity;
}

function intensity(n:Note,f:Family,d:Evidence,weight:number,amount:number,centre:number,
    respect:boolean,profile?:InstrumentProfile) {
  const v=n.velocity;
  if(f==='synth'&&respect)return v;
  const flat=d.flat&&!(d.dominant&&!d.narrow&&v!==d.mode)&&!(d.clipped&&!d.narrow&&v<126);
  if(!flat){
    // Leave deliberate accents, crescendos and ghost notes ordered.
    return respect?v:clamp(Math.round(v+amount*clamp(weight*.18,-3,3)),1,127);
  }
  // Narrow, even playing is still informative at ordinary levels. If the
  // repeated value is extreme, move the centre instead of adding jitter.
  const percussion=kit(f);
  const prior=d.uniform||d.dominant?d.mode:(d.min+d.max)/2;
  const anchor=clamp(prior-centre,-20,20);
  const base=centre+anchor*(d.high||d.low||d.clipped?.14:.47);
  const deliberate=respect&&(!d.rigid||percussion||f==='other');
  const scale=deliberate?(percussion?.56:.47):d.uniform||d.clipped?.98:.78;
  const target=clamp(base+weight+clamp(v-prior,-6,6)*.67,percussion?23:32,percussion?120:115);
  const provisional=clamp(Math.round(v+amount*scale*(target-v)),1,127);
  if(v===provisional)return v;
  return response(profile,n.key,Math.round(v+amount*scale*(base-v)),provisional);
}

function linked(n:Note){
  const k=n.actions?.transition??n.articulation;
  return n.actions?.expression?.legato||k==='slide'||k==='hammer'||k==='pull';
}
// Humanize counts feasible timing and length edits before approval. Its
// stricter authority also protects old overlays and partial chords.
interface Review { timingCount:number; lengthCount:number }
function scorePart(p:Project,t:Track,i:number,role:PerformanceRole,tempo:TempoMap,e:Ensemble,o:RebuildOptions,
  ids?:ReadonlySet<string>,review?:Review){
  const notes=t.notes.filter(n=>n.velocity>0).sort(ordered);
  const out:PartProposal={id:t.id,role,diagnosis:'No sounding notes',reasons:[],notes:[]};
  const sample=ids?notes.filter(n=>ids.has(n.id)):notes;
  if(!sample.length)return out;
  // Judge a selected phrase locally, keeping the surrounding chords, links,
  // ensemble and release space for context. One isolated attack is ambiguous.
  const context=sample.length===1?notes:sample;
  const approvedIds=review?new Set([...(t.reconstruction?.notes??[]),...(t.intelligence?.decisions??[])].map(d=>d.id)):undefined;
  const evidence=review?context.filter(n=>!n.rebuilt&&!approvedIds?.has(n.id)):context;
  const f=familyOf(t),d=performanceEvidence(evidence.length?evidence:context),percussion=kit(f),fretted=isFretted(f);
  const {guarded,moving,unknown,setup,blanket}=performanceControls(t,sample);
  const cc=guarded.size>0;
  const hints=[d.label];
  if(d.marked)hints.push('written dynamics');
  if(cc)hints.push(moving?'controller movement':unknown?'unreadable controller data':'controller settings');
  else if(setup)hints.push('MIDI setup only');
  out.diagnosis=hints.join(' · ');
  const owner=trackOwner(p,t);
  const amount=clamp(o.strength/100,0,1)*(o.style==='subtle'?.43:1);
  if(owner||!amount){
    out.reasons.push(owner?owner+' retained':'Raise Strength above 0% to hear changes');
    return out;
  }
  if(!review&&!o.velocity&&!o.articulation&&!o.expression&&!o.timing&&!o.length){
    out.reasons.push('Choose a change in Performance settings');
    return out;
  }
  if(f==='synth'&&o.respect){
    out.reasons.push('Kept the programmed pulse and dynamics');
    return out;
  }
  const impact=activeImpact(t),sustained=activeSustained(t);
  const mechanism:Mechanism=sustained?.enabled&&sustained.blend?'sustained':
    impact?.enabled&&impact.blend?'impact':fretted&&t.articulation?.enabled&&t.articulation.blend&&
      t.articulation.physical?.enabled?'material':'sample';
  const acoustic=held(f)&&!/pizz|pluck|staccato|spiccato|tremolo/i.test(t.instrument.name);
  const expressive=o.style==='expressive';
  const reference=t.intelligence?.enabled!==false?guidanceFor(t):undefined;
  const contrast=(expressive?1.32:1)*(1+(reference?.dynamics??0)*(reference?.confidence??0)*.20);
  const profile=t.intelligence?.enabled!==false&&t.intelligence?.enhancement!==false?profileFor(t):undefined;
  const locks=new Set<string>();
  for(const pin of t.intelligence?.decisions??[]){
    locks.add(pin.id);
    if(pin.choice==='keep'&&pin.decision.from)locks.add(pin.decision.from);
  }
  if(review)for(const row of t.reconstruction?.notes??[])locks.add(row.id);
  const groups=groupNotes(notes,i,e,tempo);
  const guitar=fretted?beginStrings(t):undefined;
  const layout=guitar?stringLayout(guitar,notes,tempo):undefined;
  const tuning=guitar?modelTuning(guitar):[];
  // A saved link can reach past the previous chord on another string.
  // Avoid displacing a launch or converting it into another gesture.
  for(const [k,g] of groups.entries()){
    for(let j=g.first;j<g.first+g.count;j++){
      const n=notes[j],source=layout?.get(n)?.from;
      if(source)locks.add(source.id);
      if(linked(n)&&k&&!groups[k-1].blocked) {
        const previous=groups[k-1];
        previous.blocked=true;
        for(let l=previous.first;l<previous.first+previous.count;l++)locks.add(notes[l].id);
      }
      if(!eligibleNote(n)||o.respect&&(n.writtenDynamic||n.writtenControl&&!blanket)||
         impact?.overrides?.[n.key]||impact?.technique&&impact.technique!=='normal')locks.add(n.id);
    }
  }
  if(o.respect&&cc){
    // A clipped sequencer export can still have an intentional expression
    // curve. Require a sustained pattern of distinct attacks, not a chord.
    const attacks=new Set(sample.filter(n=>guarded.has(n.id)&&!locks.has(n.id)).map(n=>n.start));
    if(!unknown&&o.velocity&&d.flat&&attacks.size>1&&!percussion){
      const automatic=d.uniform&&d.high&&d.rigid&&attacks.size>=8;
      const choices=o.controllerVelocity;
      out.controllerVelocity=choices&&Object.hasOwn(choices,t.id)?choices[t.id]:automatic;
    }
    if(!out.controllerVelocity)for(const id of guarded)locks.add(id);
    out.reasons.push(out.controllerVelocity?'Only attack velocities change under controller data':
      unknown?'Kept notes with unreadable controller data':!o.velocity?'Enable Velocity to review attacks under controller data':
      'Kept existing controller dynamics');
  }
  for(const g of groups)
    for(let j=g.first;j<g.first+g.count;j++)if(locks.has(notes[j].id))g.blocked=true;
  const linkedTrack=notes.some(linked)||t.intelligence?.decisions?.some(row=>row.choice==='keep'&&row.decision.from);
  // An old overlay can move a neighbour into the measured gap. Even an
  // explicit style choice should leave authored accents in their places.
  const keepGates=review&&(t.reconstruction?.notes.some(n=>n.delay||n.length)||!d.uniform&&d.min<126);
  const noGeometry=!!(t.sections||t.automation?.length||linkedTrack||percussion||f==='synth'||t.sound.portamento||
    t.sound.glide||o.respect&&(!d.rigid||!d.flat)||keepGates);
  const allowColour=!(t.fingerprint||t.excitation||t.contour||t.gestureTones||t.enhancement?.enabled||
    t.automation?.some(a=>['tone','attack','decay','release'].includes(a.parameter)));
  // A hard attack alone never implies a thumb stroke. Require both the
  // explicit instrument identity and Auto Performance's playable octave.
  const slapBass=f==='bass'&&/\b(slap|funk|popping)/i.test(t.instrument.name)&&
    !/finger|mute|pick|synth|fretless/i.test(t.instrument.name);
  const bass=o.articulation&&slapBass&&amount>=.6&&!linkedTrack&&!t.sections&&!cc&&!locks.size?
    interpretBass({...t,autoPerformance:{enabled:true,style:'funk',variation:0,rhythm:false}},p):undefined;
  const pitchLane=!!t.automation?.some(a=>a.parameter==='pitch'&&a.value!==0)||
    !!t.sections?.some(s=>s.automation?.some(a=>a.parameter==='pitch'&&a.value!==0));
  const lastKey=new Map<number,{time:number;end:number;count:number;key:number}>();
  let priorEnd=0,protectedCount=0,measured=0,swells=0,coordinated=0,edits=0,moved=0,articulated=0;
  let chords=0,variations=0,usedReference=false,gestures=0;
  for(const [k,g] of groups.entries()){
    const prior=groups[k-1],next=groups[k+1],pulse=g.pulse;
    const entry=g.firstInPhrase===k,end=g.lastInPhrase===k;
    const interval=entry?0:g.top-prior.top;
    const crest=!entry&&!end&&interval>0&&g.top>next.top;
    const parity=(k-g.firstInPhrase)%2===1;
    const phase=g.firstInPhrase===g.lastInPhrase?.5:(k-g.firstInPhrase)/(g.lastInPhrase-g.firstInPhrase);
    const elapsed=g.time-groups[g.firstInPhrase].time;
    const gap=entry?Infinity:g.time-prior.time-prior.duration;
    const join=gap<-.045||g.count>1||prior?.count!==1||Math.abs(interval)>7?0:clamp(1-Math.max(0,gap)/.1,0,1);
    const sync=pulse.accent<.2 && !entry && g.end-g.start>pulse.unit*.48 &&
      g.end-g.start>pulse.unit*(Math.ceil(pulse.position)-pulse.position);
    const priorPosition=prior&&layout?.get(notes[prior.first]);
    const melodic=percussion?0:clamp((g.top-groups[g.firstInPhrase].top)*.72,-5,6)+(crest?5:0);
    const rise=percussion?0:Math.sin(Math.PI*phase)*9-4+(entry?4:0)-(end&&!entry?5:0);
    const communal=2.1*pulse.climb+(role==='bass'&&pulse.cue?5:0)-
      (pulse.lead&&(role==='harmony'||role==='accompaniment')?clamp(2+pulse.density,2,6):0);
    const accent=(pulse.accent-.35)*(percussion?13:10)+(sync?5:0);
    const development=g.repeat?Math.min(3,g.repeat)*(.5+phase):0;
    const effort=rise+melodic+accent+communal+development;
    // A group moves together, except for a requested guitar strum. Each
    // side has at most half the free space, independent of selection.
    const left=Math.max(0,Math.floor((g.start-priorEnd)/2));
    const right=Math.max(0,Math.floor(((next?.start??e.end)-g.end)/2));
    const late=role==='bass'&&pulse.cue?0:(role==='accompaniment'?3:0)+
      (end&&!entry?5:pulse.accent<.2?2:-2)+(pulse.climb>0?-1:0);
    const sweep=fretted&&f!=='bass'&&g.count>1&&g.count<=tuning.length;
    const partialChord=review&&ids&&g.count>1&&notes.slice(g.first,g.first+g.count).some(n=>!ids.has(n.id));
    const single=g.count===1&&priorEnd<=g.start&&(!next||next.start>=g.end);
    priorEnd=Math.max(priorEnd,g.end);
    for(let j=0;j<g.count;j++){
      const n=notes[g.first+j],position=layout?.get(n);
      const course=position?.string??n.key;
      const last=lastKey.get(course);
      const length=tempo.secondsAt(pulse.tick+n.duration)-g.time;
      const age=last?g.time-last.time:Infinity;
      const carry=last&&age>0&&age<1?Math.exp(-age/.85-Math.max(0,g.time-last.end)/.18):0;
      const repeat=last&&last.key===n.key&&age>0&&age<.85?last.count+1:0;
      lastKey.set(course,{time:g.time,end:g.time+length,count:repeat,key:n.key});
      if(ids&&!ids.has(n.id))continue;
      if(locks.has(n.id)){protectedCount++;continue;}
      const rank=g.count===1?.5:(n.key-g.low)/Math.max(1,g.top-g.low);
      const chord=g.count===1||percussion?0:f==='piano'||f==='keys'?
        (rank===1?10:rank===0?1:-8):sweep?(parity?rank-.5:.5-rank)*8:4*(rank-.5);
      const recovery=repeat?(repeat%2?-4:1)-2*carry:0;
      const lengthWeight=percussion?0:length<.1?-4:length>.5?2:0;
      const kitWeight=pulseWeight(f,n,pulse,t.instrument.isDrum);
      const weighted=contrast*(effort+chord+recovery+lengthWeight+kitWeight);
      const centre=centres[f]+(role==='melody'?4:role==='harmony'?-4:0)+(slapBass?7:0);
      const row:RebuiltNote={id:n.id,reason:''};
      const nextVel=o.velocity&&(!o.respect||notes.length>1)?intensity(n,f,d,weighted,amount,centre,o.respect,profile):n.velocity;
      const region=regionFor(profile,n.key,nextVel);
      const supported=!!region&&region.confidence>=.66&&!!profile&&profile.confidence>=.55;
      if(nextVel!==n.velocity){
        row.velocity=nextVel;edits++;
        if(supported)measured++;
        if(reference?.dynamics)usedReference=true;
        if(communal)coordinated++;
        if(chord)chords++;
        if(development)variations++;
        row.reason=role==='bass'&&pulse.cue?'Accent with kick':chord&&rank===1?'Bring out the top voice':
          chord<0?'Lighten the inner voice':repeat?'Repeated contact':crest?'Melodic high point':sync?
          'Syncopated accent':percussion&&kitWeight>0?'Kit accent':entry?'Phrase entrance':end?
          'Phrase ending':'Phrase dynamics';
      }
      if(o.respect&&guarded.has(n.id)){
        if(row.velocity!==undefined)out.notes.push(row);
        continue;
      }
      if(!noGeometry&&!g.blocked&&!partialChord){
        if(o.timing||review){
          const strum=sweep?(parity?1-rank:rank)*Math.min(16,3*g.count):0;
          const seconds=((g.start===0?0:late)+strum)*amount*(expressive?1.3:1)/1000;
          const offset=clamp(Math.round(tempo.tickAt(g.time+seconds)-g.start),-Math.min(left,96),Math.min(right,96));
          if(offset&&review)review.timingCount++;
          if(offset&&o.timing){row.delay=offset;row.reason||=sweep?'Strum timing':'Shared pulse';moved++;}
        }
        if((o.length||review)&&n.duration>18){
          // Release a little before a breath or another key strike. Never
          // extend written gates or take the release through an attack.
          const release=acoustic&&end?.094:repeat||end?.06:join>.7?.012:.03;
          const shorten=Math.min(Math.round(n.duration*release*amount),Math.round(PPQ*.09));
          if(shorten&&review)review.lengthCount++;
          if(shorten&&o.length){row.length=n.duration-shorten;row.reason||='Release into next attack';moved++;}
        }
      }
      if(allowColour&&(o.articulation||o.expression&&acoustic)){
        const crossing=!!priorPosition&&!!position&&position.string!==priorPosition.string;
        const reach=priorPosition&&position?Math.abs(priorPosition.fret-position.fret):0;
        const inputs={
          family:f,mechanism,key:n.key,length,interval,accent:pulse.accent,effort:clamp(effort/16,-1,1),
          entry,end,crest,chord:g.count,rank,alternate:parity,repeat,carry,join,
          crossing,reach,breath:clamp(elapsed/4,0,1),bow:elapsed%1.5,kick:pulse.cue,muted:false,
          light:nextVel<47,hands:g.count,slow:supported&&region.attackMs>42,expressive,
          controlled:!d.flat||guarded.has(n.id),precise:percussion,reference
        };
        const shape=familyTouch(inputs);
        const previous=prior&&notes[prior.first];
        // The existing Adjust note action always carries an attack.
        // Expression-only approval must not introduce one.
        const suggested=(!review||o.articulation&&amount>=.2)&&!pitchLane&&!t.sound.glide&&!t.sound.portamento&&!guarded.has(n.id)&&
          !(entry&&end&&!expressive&&g.count===1&&!(acoustic&&groups.length>1&&length>=.62))&&phraseGesture(inputs,{
            velocity:nextVel,nextInterval:!end&&next?next.top-g.top:undefined,
            beforeGap:gap,afterGap:next?next.time-g.time-g.duration:Infinity,
            single,canLink:!!previous&&!prior.blocked&&!t.sections&&(!ids||ids.has(previous.id))&&!guarded.has(previous.id),
            sameCourse:!!priorPosition&&!!position&&!crossing&&priorPosition.next===n&&priorPosition.fret>0&&position.fret>0,
            open:position?.fret===0,fretted:!!position&&position.fret>=0&&position.fret<=24&&position.open===tuning[position.string],
            trackName:t.name,preset:t.instrument.name,signature:p.keySignature,region:supported?region:undefined,
            articulation:o.articulation,expression:o.expression,amount
          });
        if(suggested){
          row.actions=suggested.actions;
          row.reason=suggested.reason;
        }
        if(reference)usedReference=true;
        const trims:Contour={};
        for(const [name,value] of Object.entries(shape.contour??{})){
          if(!(name.endsWith('Sustain')?o.expression&&acoustic:o.articulation))continue;
          // Velocity already describes most of the effort. Keep the
          // residual contact small and let the measured bank own timbre.
          const adjusted=tenth(value*amount*(row.velocity!==undefined?.55:1));
          if(adjusted)trims[name]=adjusted;
        }
        if(Object.keys(trims).length){row.contour=trims;row.reason||=shape.reason;}
        if(shape.noteColour&&(o.articulation||o.expression&&acoustic)){
          const offsets:Contour={};
          for(const [key,value] of Object.entries(shape.noteColour.offsets)){
            const sustain=key==='sustain.drive'||key==='sustain.motion';
            if(!o.articulation&&!sustain||review&&sustain&&!o.expression)continue;
            const delta=Math.round(value*amount);
            if(delta)offsets[key]=delta;
          }
          if(Object.keys(offsets).length){
            row.noteColour=readNoteColour({profile:shape.noteColour.profile,offsets});
            row.reason||=shape.reason;
          }
        }
        if(o.expression&&acoustic&&!guarded.has(n.id)&&length>=.37&&!(supported&&region.decayDb< -24)){
          const body=clamp((length-.23)/.8,.18,1);
          const movement=supported&&region.motion>.25?.65:1;
          const swell=tenth(clamp((1.45+(end?.33:0)+(crest?.25:0)+(entry?.22:0)+
            .18*Math.sin(elapsed*1.6))*body*movement*amount*(expressive?1.45:1),0,3));
          if(swell>=.3){
            row.swell=swell;swells++;
            if(!row.actions)row.reason=f==='bowed'?'Develop bow pressure':f==='freeReed'?'Shape the bellows':'Shape the breath';
          }
        }
      }
      const hit=bass?.get(n.id);
      if(hit?.fingering&&hit.confidence>=.88&&(hit.articulation==='slap'||hit.articulation==='pop')){
        const mate=notes[g.first+j+(hit.articulation==='slap'?1:-1)];
        const pair=mate&&(!review||!ids||ids.has(mate.id))?bass?.get(mate.id):undefined;
        if(pair?.fingering&&pair.confidence>=.88&&pair.articulation===(hit.articulation==='slap'?'pop':'slap')){
          row.actions=quickActions(hit.articulation);
          row.articulation=hit.articulation;row.fingering={...hit.fingering};row.reason=hit.reason;articulated++;
        }
      }
      if(row.actions)gestures++;
      if(row.reason)out.notes.push(row);
    }
  }
  if(edits)out.reasons.push((d.high||d.clipped?'Reduced strong attacks':d.low?'Raised quiet attacks':'Shaped phrase dynamics')+' on '+edits+' notes');
  else if(o.velocity&&!d.flat&&o.respect)out.reasons.push('Kept varied velocities and written accents');
  if(chords)out.reasons.push(f==='piano'||f==='keys'?'Brought out upper voices and softened inner voices':
    fretted?'Varied chord contact across strings':'Balanced chord voices');
  if(coordinated)out.reasons.push(role==='bass'?'Coordinated the bass line with the ensemble':'Followed ensemble density and melodic activity');
  if(variations)out.reasons.push('Developed a repeated phrase');
  if(gestures)out.reasons.push('Shaped '+gestures+' gestures you can edit in Adjust note');
  if(swells)out.reasons.push('Shaped '+swells+(f==='bowed'?' bow swells':' sustained notes'));
  if(fretted&&allowColour&&o.articulation&&out.notes.some(r=>r.contour)){
    if(f==='bass'&&notes.some((n,k)=>k&&notes[k-1].key===n.key))out.reasons.push('Alternated repeated bass contacts');
    else if(f==='nylon')out.reasons.push('Shaped fingerpicked contacts');
    else if(f!=='bass')out.reasons.push('Alternated pick direction');
  }
  if(articulated)out.reasons.push('Matched octave replies to playable slap and pop positions');
  if(moved)out.reasons.push('Adjusted timing or release within the available space');
  if(measured)out.reasons.push('Checked '+measured+' attacks against measured preset regions');
  if(usedReference)out.reasons.push('Used the saved reference touch');
  if(protectedCount)out.reasons.push('Retained '+protectedCount+' marked, controlled or protected notes');
  if(noGeometry&&(o.timing||o.length))out.reasons.push('Kept timing and gates for this part');
  if(!out.reasons.length)out.reasons.push(out.notes.length?'Varied instrumental contact':'Kept the written part');
  return out;
}

// The ensemble and tempo map belong to the whole job. Humanize chooses a
// per-part policy while the advanced review supplies one set of options.
export function reconstructParts(p:Project,scope:Scope,choose:(t:Track,role:PerformanceRole,tempo:TempoMap)=>RebuildOptions,
    review=false){
  const roles=p.tracks.map(inferRole);
  const tempo=new TempoMap(p);
  const shared=ensemble(p,roles);
  return p.tracks.flatMap((t,i)=>{
    if(scope&&!scope.has(t.id))return [];
    const counts={timingCount:0,lengthCount:0};
    const part=scorePart(p,t,i,roles[i],tempo,shared,choose(t,roles[i],tempo),scope?.get(t.id),review?counts:undefined);
    return [{part,...counts}];
  });
}
export function reconstructScore(p:Project,o:RebuildOptions,scope?:Scope):PartProposal[]{
  return reconstructParts(p,scope,()=>o).map(r=>r.part);
}
