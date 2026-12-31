import { unchangedGesture } from '../core/kept-gesture';
import { isFretted } from '../core/families';
import { beginStrings, familyOf } from '../core/modelling';
import { footStrike, isKick, isWind, musicianPreset, type Ensemble, type Musician } from '../core/musicians';
import { barBoundaries, clamp, PPQ, songTicks, type Note, type Project, type Track } from '../core/project';
import { renderTrackSections, type ArrangementRun } from '../core/arrangement-render';
import { sampledAutomation } from '../core/automation';
import type { TempoMap } from '../core/tempo';
import { performanceFor, performanceId, random01, type Touch } from './feel';
import { stringLayout, type StringPosition } from './string-layout';

// All times in a gesture are in seconds, except the Touch fields (ms,
// cents and MIDI units). Keys are placed Note objects, not source IDs.
// Two copies of the same bar therefore get two performances.
interface Gesture {
  touch: Touch;
  rhythm: number; // isolated eighth/groove delay in ms at full global amount
  stretch: number;
  first: number;
  last: number;
  until: number;
}
type Part=Map<Note,Gesture>;

function after(points:readonly number[], value:number) {
  let lo=0, hi=points.length;
  while (lo<hi) {
    const mid=(lo+hi)>>>1;
    if (points[mid]<=value) lo=mid+1;
    else hi=mid;
  }
  return lo;
}

// Evaluate a smooth tendency at an absolute musical position. A
// bounded offset rather than an integrated random walk keeps long songs
// phase-locked, even when playback starts halfway through a phrase.
function tendency(seed:number, at:number, stream:number) {
  const index=Math.floor(at), phase=at-index;
  const a=random01(seed,'',index+stream), b=random01(seed,'',index+1+stream);
  return 2*(a+(b-a)*phase*phase*(3-2*phase))-1;
}

function clockOffset(e:Ensemble,tick:number) {
  return 22*(e.drift/100)*tendency(e.seed,tick/(PPQ*12),0);
}

// Measure the leader's performed attacks, including any protected notes,
// movement restrictions, automation boundaries and the original Feel.
// The leader never follows itself. No cycles or audio-thread messages.
interface Pulse { ticks:number[]; shifts:number[]; rhythm:number[] }
function anchor(pulse:Pulse, tick:number, player:Musician) {
  const i=after(pulse.ticks,tick)-1;
  if (i<0) return 0;
  // A slow player follows a short moving average. Drop stale timing
  // deviations after a rest, reverting gradually to the common clock.
  const memory=1-player.response/100;
  let sum=0, norm=0, weight=1;
  for (let j=i;j>=0 && j>i-6 && weight>.001;j--) {
    const gap=(tick-pulse.ticks[j])/PPQ;
    if (gap>=6) break;
    sum+=pulse.shifts[j]*weight*Math.min(1,(6-gap)/4);
    norm+=weight;
    weight*=memory*.86;
  }
  // Delay only the corresponding subdivision. Do not copy a swung
  // eighth's delay onto the next downbeat during a rest in the leader.
  const matched=Math.max(0,1-(tick-pulse.ticks[i])/(PPQ*.125));
  return (norm ? sum/norm : 0)+matched*pulse.rhythm[i]*player.inherit/100;
}

interface Limb { at:number; key:number; fret:number; string:number; count:number }
const emptyLimb=():Limb=>({at:-Infinity,key:0,fret:0,string:-1,count:0});

// Only use a trusted, still-current approval. A source may be placed
// several times with a different start. A trimmed placement keeps its
// local duration instead of borrowing the length of an uncut source.
function approvedGate(n:Note) {
  const gate=n.autoKept?.slapGate;
  return gate!==undefined && gate>0 && gate<n.duration && unchangedGesture(n) ? gate : undefined;
}

export function timingGates(ensemble:Ensemble|undefined, source:Track) {
  if (!ensemble?.enabled || !ensemble.amount || !ensemble.stableGates) return;
  if (!source.sections) return approvedGate;
  const original = new Map<string,{ duration:number; gate:number }>();
  for (const n of source.notes) {
    const gate=approvedGate(n);
    if (gate!==undefined) original.set(n.id,{duration:n.duration,gate});
  }
  if (!original.size) return;
  return (n:Note) => {
    const saved=original.get(n.id);
    return saved?.duration===n.duration ? saved.gate : undefined;
  };
}

// One pass over attacks in chronological order across all sound sections.
// A chord is one pulse and a group of distinct physical movements.
function gestures(tempo:TempoMap, bars:number[], beats:number[], e:Ensemble,
  source:Track, runs:ArrangementRun[], leader?:Pulse, layout?:Map<Note,StringPosition>):Part {
  const output:Part=new Map();
  const base=source.musician ?? musicianPreset();
  if (!base.amount && !source.sections?.some(s=>s.musician?.amount)) return output;
  const timingGate=timingGates(e,source);
  const family=familyOf(source), fretted=isFretted(family), drums=family==='drums';
  const keys=family==='piano' || family==='keys', air=isWind(family), bow=family==='bowed';
  const notes=runs.flatMap(r=>r.track.notes).filter(n=>n.velocity>0)
    .sort((a,b)=>a.start-b.start || a.key-b.key || (a.id<b.id?-1:a.id>b.id?1:0));
  const strings=fretted ? layout ?? stringLayout(beginStrings(source),notes,tempo) : undefined;
  const sections=[...(source.sections ?? [])].sort((a,b)=>a.start-b.start);
  const edges=sections.map(s=>s.start);
  const seed=Math.floor(random01(e.seed,source.id,0)*4294967296);
  const limbs=Array.from({ length:4 },emptyLimb);
  let prev=-Infinity, lastOff=-Infinity, phraseStart=0, load=0, hits=0, hand=0, bowDirection=1;
  let fatigue=0, correction=0;
  for (let i=0;i<notes.length;) {
    const tick=notes[i].start;
    let end=i+1;
    while(end<notes.length && notes[end].start===tick) end++;
    const onset=tempo.secondsAt(tick);
    const next=end<notes.length ? tempo.secondsAt(notes[end].start) : Infinity;
    const bar=Math.min(beats.length-1,after(bars,tick)-1), beat=(tick-bars[bar])/beats[bar];
    const section=sections[after(edges,tick)-1];
    // Choose the profile at attack time. A section boundary through a held
    // note must not cause another attack or allocate another synth channel.
    const m=section?.musician ?? base;
    const amount=e.amount*m.amount/10000, constraint=m.constraints/100;
    const elapsed=onset-prev, rest=Math.max(0,onset-lastOff);
    if (rest>.33 || elapsed>1.8) {
      phraseStart=tick;
      load=0;
      hits=0;
      correction=0;
    }
    const phase=(tick-phraseStart)/PPQ;
    const fatigueFactor=fatigue*Math.exp(-rest*1.35-elapsed*.06);
    const tired=fatigueFactor*m.fatigue/100;
    const pulse=Math.floor(random01(seed,'beat',tick)*4294967296);
    const rubato=tendency(seed,tick/(PPQ*2),1000000);
    const arc=tendency(seed,tick/(PPQ*9),2000000);
    const groove=m.groove*.1*Math.sin(2*Math.PI*beat+Math.PI/4);
    // Offset only events near an eighth offbeat. Written triplets, ornaments
    // and deliberately offset notes keep their original starting positions.
    const quarter=(tick-bars[bar])/PPQ;
    const offbeat=Math.max(0,1-Math.abs(quarter%1-.5)*8);
    const swing=m.swing/100*offbeat*1000*(tempo.secondsAt(tick+PPQ/6)-onset);
    const drift=clockOffset(e,tick);
    const independence=m.independence/100;
    const sync=m.sync/100*e.tightness/100*(1-independence);
    const follow=leader ? anchor(leader,tick,m)*sync : 0;
    const freedom=(1-m.precision/100)*(1+tired*.5);
    const tendencyMs=22*rubato+11*arc+12*(random01(pulse,'',0)-.5);
    // The correction term decays with time and reacts to a prior rushed or
    // delayed attack. It never feeds an accumulated position into the score.
    const tendencyNow=freedom*tendencyMs-correction*Math.exp(-elapsed*2);
    correction=clamp(tendencyNow*.24,-7,7);
    const rhythm=(swing+groove)*(1-(leader ? sync*m.inherit/100 : 0));
    const pocket=m.offset+drift*(1-independence)+(1-sync)*tendencyNow+rhythm+follow;
    const metric=beat===0 ? 1 : Number.isInteger(beat) ? .45 : offbeat ? -.15 : -.35;
    const phrase=phase===0 ? .8 : .58*Math.sin(Math.PI*phase/4)+.42*arc;
    const previousLoad=load;
    load*=Math.exp(-rest*3);
    const breath=air && load>.86 && rest>.055;
    const turn=bow && (load>.84 || hits%4===0);
    if (turn || breath) {
      load=0;
      if (turn) bowDirection*=-1;
    }
    const handLead=(random01(pulse,'',2)-.5)*16;
    const down=hits%2===0;
    let maxLength=0, work=0, feet=0, arms=0;
    const firstWindow=section ? tempo.secondsAt(section.start) : 0;
    for (let j=i;j<end;j++) {
      const n=notes[j], rank=j-i, size=end-i;
      const duration=tempo.secondsAt(tick+n.duration)-onset;
      const velocity=n.velocity/127;
      // An approved Open or Connect gate extends the sound. Keep the
      // original click as the musician's context so later attacks do
      // not drift with the changed phrase boundary or accumulated load.
      const gate=timingGate?.(n);
      const played=gate!==undefined
        ? tempo.secondsAt(tick+gate)-onset : duration;
      lastOff=Math.max(lastOff,onset+played);
      maxLength=Math.max(maxLength,played);
      work+=velocity;
      const hash=Math.floor(random01(seed,n.id,tick)*4294967296);
      const draw=(s:number)=>random01(hash,'',s)+random01(hash,'',s+32)-1;
      const position=strings?.get(n);
      let slot=0, delay=0, variation=0;
      if (drums) {
        const foot=footStrike(n.key), count=foot ? feet++ : arms++;
        slot=foot ? isKick(n.key) ? 2 : 3 : (hand++ % 2);
        // Roll excess simultaneous strikes instead of deleting a drum hit.
        delay+=Math.floor(count/2)*33;
        variation=slot%2 ? -2.2 : 1.4;
      } else if (keys) {
        slot=n.key<60 ? 0 : 1;
        delay+=slot===0 ? handLead : -handLead;
        variation=[.8,1.3,1,-1.7,-1][(limbs[slot].count+rank)%5];
      } else if (fretted) {
        variation=down ? 1.8 : -1.6;
      } else if (air) {
        delay+=(breath ? 12 : 0)+Math.max(0,.085-elapsed)*115;
        variation=-4*Math.min(1,load);
      } else if (bow) {
        delay+=turn && hits ? 9 : 0;
        variation=bowDirection*1.2-2*Math.min(1,load);
      }
      const limb=limbs[slot], gap=onset-limb.at;
      if (gap<.22 && gap>0) {
        const travel=position ? Math.abs(position.fret-limb.fret)+(position.string!==limb.string?2:0)
          : Math.abs(n.key-limb.key);
        const travelMs=Math.min(75,travel*(fretted?7:drums?3:2));
        if (drums || keys || fretted || bow) delay+=Math.max(0,travelMs+32-gap*660)*.38;
        if (drums && n.key===limb.key) variation+=2*(.22-gap)/.22;
      }
      limb.at=onset; limb.key=n.key; limb.fret=position?.fret ?? 0; limb.string=position?.string ?? -1;
      limb.count++;
      if (n.protected || !amount) continue;

      const spread=size<2 ? 0 : ((fretted && !down ? size-1-rank : rank)/(size-1)-.5)*
        m.spread*(fretted ? .65 : keys ? .36 : .16);
      const effort=draw(1)*(1-m.consistency/100);
      const force=effort*15+(m.intensity-50)*.25+metric*m.accent*.095+phrase*m.phrase*.08+
        m.expression*.04*rubato+constraint*variation-4*tired;
      // Preserve very soft ghost notes and leave headroom for written accents.
      const dynamicRoom=Math.min(1,n.velocity/32,(128-n.velocity)/18);
      const shift=amount*(pocket+spread+constraint*delay+freedom*draw(0)*10*(1-sync));
      const release=draw(5)*m.articulation*.24;
      const slur=m.legato*.0014+draw(2)*m.length*.0022;
      const breathGate=air ? Math.max(0,previousLoad-.7)*.09*constraint : 0;
      const tail=clamp(slur-breathGate-(bow && turn ? .025*constraint : 0),-.35,.25);
      const extra=clamp(tail*duration,-.120,.085)*amount;
      const fin=sections[after(edges,tick+n.duration-1)-1];
      const until=fin ? tempo.secondsAt(fin.start+fin.duration) : tempo.duration;
      const maxShift=Math.min(.09,played*.45);
      // A held link changes the release only. Keep the approved player's touch.
      const touchLength=gate!==undefined && n.autoKept?.heldLink ? played : duration;
      const vibrato=(.8+.35*draw(6))*m.vibrato*.12*
        (bow || air ? 1 : fretted ? .62 : keys ? .12 : .25)*clamp((touchLength-.095)*4,0,1);
      const pitch=(1-m.pitch/100)*(draw(3)*7+rubato*3+arc*4+(air || bow?-4*load:0));
      output.set(n,{
        rhythm:rhythm*m.amount/100,
        first:Math.max(firstWindow,onset-Math.min(maxShift,.43*elapsed)),
        last:Math.min(until-played*.3,onset+Math.min(maxShift,.43*(next-onset))),
        until,
        stretch:extra,
        touch:{
          seed:hash, timing:clamp(shift,-90,90),
          velocity:Math.round(clamp(force*amount*dynamicRoom,-17,17)),
          pitch:pitch*amount, vibrato:drums ? 0 : vibrato*amount,
          attack:(draw(4)-force*.032)*m.articulation*.18*amount,
          decay:draw(7)*m.articulation*.18*amount, release:release*amount,
          tone:(force*.44+draw(8)*m.expression*.055)*amount, start:0
        }
      });
    }
    load=Math.min(1.3,load+maxLength*(.55+work/(end-i))/(bow?4:9));
    fatigue=Math.min(1,fatigueFactor+.021*work+Math.min(.06,maxLength*.014));
    hits++;
    prev=onset;
    i=end;
  }
  return output;
}

// Retain the existing per-voice Feel, including its independent sample start.
// The player's gesture is shared by layered voices, so doubling an instrument
// never creates a second rhythmic clock.
function combined(gesture?:Gesture, feel?:Touch):Touch|undefined {
  if (!gesture) return feel;
  const t=gesture.touch;
  if (!feel) return t;
  return { ...t, seed:feel.seed, start:feel.start,
    timing:t.timing+feel.timing, velocity:clamp(t.velocity+feel.velocity,-24,24),
    pitch:clamp(t.pitch+feel.pitch,-24,24), attack:clamp(t.attack+feel.attack,-45,45),
    release:clamp(t.release+feel.release,-48,48), decay:clamp(t.decay+feel.decay,-48,48),
    tone:clamp(t.tone+feel.tone,-32,32) };
}

export function timedNote(project:Project, tempo:TempoMap, source:Track, note:Note, voice:number,
  spread:number, boundaries:number[], part?:Part) {
  const onset=tempo.secondsAt(note.start), endTime=tempo.secondsAt(note.start+note.duration);
  const gesture=part?.get(note);
  const feel=!note.protected && source.feel ? performanceFor(source.feel, project.seed,
    performanceId(source,note),voice) : undefined;
  const touch=combined(gesture,feel);
  const base=onset+spread/1000;
  // Preserve the exact old limits when the new layer is absent. Otherwise
  // keep attacks in order, within the section and within 90 ms of the score.
  const limit=Math.min(onset,(endTime-onset)*.25);
  let start=gesture
    ? clamp(base+clamp(touch!.timing,-90,90)/1000, gesture.first+spread/1000, gesture.last+spread/1000)
    : base+clamp((touch?.timing ?? 0)/1000,-limit,limit);
  if (boundaries.length && start!==base) {
    const lo=after(boundaries,base);
    if (lo) start=Math.max(start,boundaries[lo-1]);
    if (lo<boundaries.length) start=Math.min(start,Math.max(base,boundaries[lo]-1e-6));
  }
  let finish=endTime+spread/1000+(start-base);
  if (gesture) finish=Math.min(gesture.until+spread/1000,finish+gesture.stretch);
  return { note,start,finish,touch };
}

function measureLeader(project:Project, tempo:TempoMap, source:Track, runs:ArrangementRun[],
  part:Part, e:Ensemble):Pulse {
  const kick=e.kick && familyOf(source)==='drums' &&
    runs.some(run=>run.track.notes.some(n=>n.velocity && isKick(n.key)));
  const samples:{tick:number; deviation:number; rhythm:number}[]=[];
  for (const {track} of runs) {
    const limits=sampledAutomation(track,tempo,songTicks(project)).map(p=>tempo.secondsAt(p.tick));
    for (const n of track.notes) {
      if (!n.velocity || (kick && !isKick(n.key))) continue;
      const {start}=timedNote(project,tempo,source,n,0,0,limits,part);
      // Subtract the common drift before blending. It is already present
      // in the follower's own clock, as is the global amount control.
      const level=e.amount/100;
      const shift=clamp(1000*(start-tempo.secondsAt(n.start))/level,-90,90);
      const groove=part.get(n)?.rhythm ?? 0;
      const rhythm=clamp(groove,Math.min(shift,0),Math.max(shift,0));
      samples.push({tick:n.start, deviation:shift-rhythm-clockOffset(e,n.start), rhythm});
    }
  }
  samples.sort((a,b)=>a.tick-b.tick);
  const ticks:number[]=[], shifts:number[]=[], rhythm:number[]=[];
  for (let i=0;i<samples.length;) {
    let j=i,sum=0,subdivision=0;
    while(j<samples.length && samples[j].tick===samples[i].tick) {
      sum+=samples[j].deviation;
      subdivision+=samples[j++].rhythm;
    }
    rhythm.push(subdivision/(j-i));
    ticks.push(samples[i].tick);
    shifts.push(sum/(j-i));
    i=j;
  }
  return {ticks,shifts,rhythm};
}

// Build the clock once, before solo/mute filtering or splitting layers.
// Disabled projects skip the arrangement scan and all musician state.
export function musicianPlan(project:Project, tempo:TempoMap) {
  const e=project.ensemble;
  if (!e?.enabled || !e.amount) return;
  const bars=barBoundaries(project,project.bars);
  let index=0, denominator=project.timeSignature[1];
  const beats=bars.map((_,bar)=>{
    if (project.meterChanges?.[index]?.bar===bar) denominator=project.meterChanges[index++].timeSignature[1];
    return 4*PPQ/denominator;
  });
  const leader=project.tracks.find(t=>t.id===e.leader);
  let pulse:Pulse|undefined;
  if (leader && e.tightness && project.tracks.length>1) {
    const runs=renderTrackSections(leader);
    const played=gestures(tempo,bars,beats,e,leader,runs);
    const measured=measureLeader(project,tempo,leader,runs,played,e);
    if (measured.ticks.length) pulse=measured;
  }
  return (source:Track,runs:ArrangementRun[],layout?:Map<Note,StringPosition>)=>
    gestures(tempo,bars,beats,e,source,runs,source.id===leader?.id ? undefined : pulse,layout);
}

// MIDI carries the primary performance. Repetition and extra sample voices
// remain playback settings. Resolve timing in seconds, then round each edge
// back to the file's PPQ using the complete tempo map.
export function midiPerformance(project:Project, tempo:TempoMap) {
  const plan=musicianPlan(project,tempo), total=songTicks(project);
  return (source:Track):ArrangementRun[]=>{
    const runs=renderTrackSections(source);
    if (!plan && !source.feel) return runs;
    const part=plan?.(source,runs);
    return runs.map(run=>{
      const points=sampledAutomation(run.track,tempo,total);
      const boundaries=points.map(p=>tempo.secondsAt(p.tick));
      const notes=run.track.notes.map(n=>{
        if (!n.velocity || n.protected) return n;
        const {start,finish,touch}=timedNote(project,tempo,source,n,0,0,boundaries,part);
        if (!touch) return n;
        const next=points[after(boundaries,tempo.secondsAt(n.start))];
        const at=clamp(Math.round(tempo.tickAt(start)),0,(next?.tick ?? total)-1);
        const duration=clamp(Math.round(tempo.tickAt(finish))-at,1,total-at);
        return {...n,start:at,duration,velocity:clamp(n.velocity+touch.velocity,1,127)};
      });
      return {...run,track:{...run.track,notes}};
    });
  };
}
