import { keptGesture, sameActions, unchangedGesture } from './kept-gesture';
import { fallbackTechnique, quickActions, type Articulation, type NoteActions } from './articulation';
import { familyOf, modelTuning } from './modelling';
import { DEFAULT_NOTE_VELOCITY, PPQ, clamp, type Fingering, type Note, type Project, type Track } from './project';
import { TempoMap } from './tempo';

// Suggestions only live in the playback snapshot. Keeping a suggestion
// writes its gesture and provenance to the individual note.
export interface AutoPerformance {
  enabled: boolean;
  style: 'finger' | 'funk';
  variation: number;
  // Absent on older projects. Enable only on explicit request or for
  // a new Funk profile. Never infer emphasis for authored dynamics.
  rhythm?: boolean;
}
export interface AutoDecision {
  articulation: Articulation;
  reason: string;
  inferred?: true; // Accent from local rhythm, never written to the score.
  confidence: number; // strength of the musical evidence, not a learned probability
  actions?: NoteActions;
  fingering?: Fingering;
}

function available(n: Note) {
  return n.velocity > 0 && !n.protected && !n.autoHold && n.articulation === undefined && !n.actions;
}

export function applyAutoPerformance(track: Track, decisions: ReadonlyMap<string, AutoDecision>,
    selection?: ReadonlySet<string>): Track {
  if (!decisions.size || !track.autoPerformance?.enabled) return track;
  let changed = false;
  const notes = track.notes.map(note => {
    const d = decisions.get(note.id);
    if (!d || !available(note) || (selection && !selection.has(note.id))) return note;
    changed = true;
    const written = { ...note, articulation: d.articulation,
      ...(d.actions && { actions: { ...d.actions,
        ...(d.actions.expression && { expression: { ...d.actions.expression } }) } }),
      ...(!note.fingering && d.fingering && { fingering: { ...d.fingering } }) };
    // Rendering (no selection) needs no new provenance.
    if (selection) written.autoKept = keptGesture(written, !!note.fingering);
    return written;
  });
  return changed ? { ...track, notes } : track;
}

// A value snapshot catches in-place piano-roll edits too. Times are seconds,
// except for tick and duration, which express rhythm in project ticks.
interface Point {
  id: string;
  key: number;
  velocity: number; // local decision weight, never written back to the note
  rhythm?: Emphasis;
  rhythmicContext: boolean;
  gridReturn: boolean;
  pulse?: Pulse;
  tick: number;
  duration: number;
  at: number;
  end: number;
  pinned?: number;
  voice?: number;
  manual?: Articulation;
  writtenSource?: number;
  legato: boolean;
  chord: boolean;
  detached: boolean;
  marked: boolean;
  ringing: boolean;
  accent: boolean;
  mask: number;
}
interface Entry {
  here: Point;
  before?: Point;
  after?: Point;
  occupied: boolean;
  repeatedSource: boolean;
  prior?: AutoDecision;
  result?: AutoDecision;
}
function same(a: Point, b: Point) {
  return a.key === b.key && a.tick === b.tick && a.velocity === b.velocity && a.rhythm === b.rhythm && a.rhythmicContext === b.rhythmicContext &&
    a.gridReturn === b.gridReturn && a.pulse === b.pulse && a.duration === b.duration &&
    a.at === b.at && a.end === b.end && a.pinned === b.pinned && a.voice === b.voice && a.manual === b.manual &&
    a.writtenSource === b.writtenSource && a.legato === b.legato &&
    a.chord === b.chord && a.detached === b.detached && a.marked === b.marked && a.ringing === b.ringing && a.accent === b.accent;
}

// A short, single-voice run entered at the editor default has no
// relative dynamics. Infer emphasis from that run only. Include at most
// four neighbours on either side, so a new reply can affect its pickups
// without rerolling earlier, unrelated bars.
type Emphasis = 'pickup' | 'lead' | 'beat' | 'half' | 'weak';
const emphasisWeight:Record<Emphasis,number>={pickup:60,lead:80,beat:103,half:100,weak:97};

// The piano roll's short divisions: 1/16T, 1/32, 1/32T. Keep arbitrary
// durations and custom MIDI gates out of this precision estimate.
const shortGrids=[PPQ/6,PPQ/8,PPQ/12];
// Allow a tick of entry precision only where a short grid is already
// established outside the five- or six-note figure we are assessing.
// Look no farther than the pickup rule. Keep written times for playback,
// string occupancy, legato, and every other articulation decision.
function localGrid(notes:Note[],i:number,opens:number[]) {
  const n=notes[i];
  if(n.duration>.17*PPQ)return;
  const gate=shortGrids.find(unit=>Math.abs(unit-n.duration)<=1);
  if(!gate)return;
  let exact=0;
  const supports=(j:number)=>{
    const x=notes[j];
    if(!x || !available(x) || x.fingering || x.notation?.articulation ||
       x.notation?.voice!==n.notation?.voice || notes[j-1]?.start===x.start ||
       notes[j+1]?.start===x.start || !strings(x,opens))return false;
    const offset=Math.abs(x.start-Math.round(x.start/gate)*gate);
    if(offset>1 || Math.abs(x.duration-gate)>1)return false;
    if(!offset && x.duration===gate)exact++;
    return true;
  };
  if(!supports(i))return;
  let lo=i,hi=i;
  while(i-lo<4 && lo>0 && notes[lo].start-notes[lo-1].start<=.55*PPQ && supports(lo-1))lo--;
  while(hi-i<4 && hi+1<notes.length && notes[hi+1].start-notes[hi].start<=.55*PPQ && supports(hi+1))hi++;
  // Five exact anchors form a strict majority even in the longest window.
  return hi-lo>=6 && exact>=5 ? gate : undefined;
}

// A uniform short gate by itself says nothing about emphasis. Look for an
// isolated group of three repeated touches, a higher answer and a longer
// wait before returning low. The gap is evidence only, never a new gate.
function gridPickup(notes:Note[],i:number,lo:number,hi:number,opens:number[],grid?:number) {
  const first=hi-3;
  if(first<lo || i<first || i>=hi)return false;
  const n=notes[i],reply=notes[hi],next=notes[hi+1];
  const gate=grid??n.duration,tick=grid?1:0;
  if(gate>.17*PPQ || Math.abs(next.duration-gate)>tick || reply.velocity<92 ||
      reply.key-n.key<10 || reply.key-n.key>15 || next.key>reply.key-7 ||
      reply.start-notes[first].start>.65*PPQ)return false;
  const gap=next.start-reply.start;
  if(gap<Math.max(.4*PPQ,3*gate) || gap>1.1*PPQ)return false;
  const preceding=notes[first-1];
  if(preceding?.key===n.key && notes[first].start-preceding.start<=.26*PPQ)return false;
  for(let k=first;k<hi;k++){
    const step=notes[k+1].start-notes[k].start;
    if(notes[k].key!==n.key || step<.75*gate || step>Math.min(.26*PPQ,2*gate+2*tick))return false;
  }
  const low=closest(strings(n,opens),opens),high=closest(strings(reply,opens),opens);
  return low>=0 && high>=0 && opens[high]>opens[low];
}
function emphasis(notes:Note[],i:number,opens:number[],grid?:number) {
  const n=notes[i];
  const plain=(j:number)=>{
    const x=notes[j];
    return x && available(x) && !x.fingering &&
      !x.notation?.articulation && x.notation?.voice===n.notation?.voice &&
      notes[j-1]?.start!==x.start && notes[j+1]?.start!==x.start;
  };
  if(!plain(i))return;
  const joined=(j:number)=>notes[j+1].start-notes[j].start<=1.1*PPQ &&
    notes[j+1].start-notes[j].start-notes[j].duration<=.25*PPQ;
  let lo=i,hi=i;
  while(i-lo<4 && plain(lo-1) && joined(lo-1))lo--;
  while(hi-i<4 && plain(hi+1) && joined(hi))hi++;
  if(hi-lo<2)return;
  // An isolated dynamic carries its own weight without breaking the run.
  // With multiple edits, fade the surrounding click accents as their MIDI
  // deviations accumulate, up to the eight-step contrast used for links.
  let authored=0,energy=0;
  for(let k=lo;k<=hi;k++){
    const delta=notes[k].velocity-DEFAULT_NOTE_VELOCITY;
    if(delta){authored++;energy+=delta*delta;}
  }
  const strength=authored<2?1:1-energy/(8*8);
  if(strength<=0)return;
  const hint=(kind:Emphasis)=>({kind,weight:Math.round(DEFAULT_NOTE_VELOCITY+
    strength*(emphasisWeight[kind]-DEFAULT_NOTE_VELOCITY))});
  // Leave ostinatos and even scale runs alone. A monotonous rhythm or
  // one pitch by itself is insufficient evidence of an accent pattern.
  let shortest=n.duration,longest=n.duration,change=false;
  for(let k=lo;k<=hi;k++){
    shortest=Math.min(shortest,notes[k].duration);
    longest=Math.max(longest,notes[k].duration);
    if(notes[k].key!==n.key)change=true;
  }
  // During entry the next answer may not yet exist. A return to a
  // rapid muted figure is stronger evidence than a lone repeated pitch.
  // Read only the immediately preceding beat, never invent a future note.
  if(hi===notes.length-1 && i-lo===4 && n.duration<=.17*PPQ && !authored){
    let high=-1,consistent=true;
    for(let k=lo;k<i;k++){
      const p=notes[k],step=notes[k+1].start-p.start;
      if(p.key===n.key&&p.duration===n.duration&&step>=.75*n.duration&&step<=.24*PPQ)continue;
      if(high<0&&k>lo&&p.key-n.key>=10&&p.key-n.key<=15&&p.duration>=.36*PPQ&&
         p.duration<=.7*PPQ&&Math.abs(step-p.duration)<=.08*PPQ)high=k;
      else {consistent=false;break;}
    }
    // Retain earlier taps while the return is still being entered.
    for(let k=i+1;k<=hi;k++){
      const gap=notes[k].start-notes[k-1].start;
      if(notes[k].key!==n.key||notes[k].duration!==n.duration||gap<.75*n.duration||gap>.24*PPQ)consistent=false;
    }
    if(consistent&&high>=0&&hi-high<=3){
      const low=closest(strings(n,opens),opens),reply=closest(strings(notes[high],opens),opens);
      if(low>=0&&reply>=0&&opens[reply]>opens[low])return hint('pickup');
    }
  }
  if(!change)return;
  const even=grid ? shortest>=grid-1 && longest<=grid+1 : longest===shortest;
  if(even && plain(hi+1) && gridPickup(notes,i,lo,hi,opens,grid))return hint('pickup');
  if(longest<1.5*shortest)return;
  const a=i>lo?notes[i-1]:undefined,b=i<hi?notes[i+1]:undefined;
  const pulse=(unit:number)=>Math.abs(n.start-Math.round(n.start/unit)*unit)<=PPQ*.045;
  if(b){
    const repeat=(x:Note)=>x.key===n.key && x.duration<=.17*PPQ;
    if(repeat(n) && ((a && repeat(a) && n.start-a.start<=.26*PPQ) || (repeat(b) && b.start-n.start<=.26*PPQ))){
      let k=i+1;
      while(k<hi && repeat(notes[k]) && notes[k].start-notes[k-1].start<=.26*PPQ)k++;
      const reply=notes[k];
      if(reply.key-n.key>=7 && reply.duration>.32*PPQ && reply.start-notes[k-1].start<=.26*PPQ &&
        reply.start-n.start<=.65*PPQ)return hint('pickup');
    }
    const step=b.start-n.start;
    if(n.duration<=.27*PPQ && step<.32*PPQ && b.duration>=.42*PPQ &&
      ((b.key===n.key && !pulse(PPQ)) || b.key-n.key>=10))return hint('pickup');
    if(n.duration>=.6*PPQ && b.duration>=.6*PPQ && Math.abs(step-n.duration)<=.05*PPQ &&
      Math.abs(b.key-n.key)<=2 && b.key!==n.key)return hint('lead');
  }
  return hint(pulse(PPQ)?'beat':pulse(PPQ/2)?'half':'weak');
}

// A small velocity edit belongs to its own note. Judge the pulse around
// an untouched note using the local spread of a uniform short figure. A
// run must contain at least three playable attacks. Limit the lookahead
// to one for an existing run, two when entering at the start of a run.
type Pulse='level'|'established'|'repeat';
function gridPulse(notes:Note[],i:number,opens:number[],grid?:number): Pulse|undefined {
  const n=notes[i],gate=grid??n.duration,tick=grid?1:0;
  if(n.velocity!==DEFAULT_NOTE_VELOCITY || n.duration>.17*PPQ)return;
  const plain=(j:number)=>{
    const x=notes[j];
    return x && available(x) && !x.fingering && !x.notation?.articulation &&
      x.notation?.voice===n.notation?.voice && Math.abs(x.duration-gate)<=tick &&
      notes[j-1]?.start!==x.start && notes[j+1]?.start!==x.start && strings(x,opens);
  };
  if(!plain(i))return;
  const connected=(j:number)=>{
    const d=notes[j+1].start-notes[j].start;
    return d>=gate-2*tick && d<=.55*PPQ;
  };
  let lo=i,hi=i,energy=0,isolated=0;
  while(i-lo<4 && plain(lo-1) && connected(lo-1))lo--;
  while(hi-i<(lo===i?2:1) && plain(hi+1) && connected(hi))hi++;
  if(hi-lo<2)return;
  // Respect differences at the boundary with an authored passage.
  if((lo===i && notes[i-1] && notes[i-1].velocity!==n.velocity) ||
     (hi===i && notes[i+1] && notes[i+1].velocity!==n.velocity))return;
  for(let k=lo;k<=hi;k++){
    const v=notes[k].velocity-DEFAULT_NOTE_VELOCITY;
    energy+=v*v;
    // In a six-attack group an earlier, isolated accent need not
    // change the current gesture. Never trim a quiet pickup, a
    // direct neighbour or more than one observation.
    if(k<i-1 && v>0)isolated=Math.max(isolated,v*v);
  }
  // At most one RMS velocity step across the supporting attacks.
  if(energy>hi-lo && (hi-lo<5 || energy-isolated>hi-lo-1))return;
  if(i-lo<4 || (hi===i && energy>0))return 'level';
  // A shift to another string on a weak sixteenth, then a second tap
  // on the stronger eighth. Reject rolls, octave replies and wide jumps.
  if(n.key<=Math.min(...opens)+15 && notes[i-1].key===n.key &&
      Math.abs(n.start-Math.round(n.start/(PPQ/2))*(PPQ/2))<=.04*PPQ){
    const from=notes[i-2],jump=Math.abs(from.key-n.key);
    if(jump>=3 && jump<=7 &&
        closest(strings(from,opens),opens)!==closest(strings(n,opens),opens) &&
        Math.abs(n.start-notes[i-1].start-PPQ/4)<=.04*PPQ &&
        Math.abs(notes[i-1].start-from.start-PPQ/4)<=.04*PPQ)return 'repeat';
  }
  return 'established';
}

// A uniform gate is weak evidence. On a slap preset, a compact upper
// figure that returns to the same pitch can establish a low thumb pulse.
// Read pitch from the preceding four attacks. Keep its weight out of velocity
// inference and the string-link rules, even if a nearby note is edited.
function gridReturn(notes:Note[], i:number, opens:number[], pattern:Pulse|undefined,grid?:number) {
  const n=notes[i],gate=grid??n.duration,tick=grid?1:0;
  if(i<4 || n.duration>.17*PPQ || n.key>Math.min(...opens)+5)return false;
  const prev=notes[i-1];
  const pulse=(unit:number)=>Math.abs(n.start-Math.round(n.start/unit)*unit)<=.045*PPQ;
  const drop=pulse(PPQ) && prev.key-n.key>=5;
  const repeat=pulse(PPQ/2) && prev.key===n.key && Math.abs(n.start-prev.start-PPQ/4)<=.05*PPQ;
  if(!drop && !repeat)return false;
  const low=closest(strings(n,opens),opens);
  if(low<0)return false;
  let high=n,up=false,revisited=false;
  const established=pattern==='established' || pattern==='repeat';
  for(let k=i;k>=i-4;k--){
    const p=notes[k];
    if(!available(p) || Math.abs(p.duration-gate)>tick || (!established && p.velocity!==DEFAULT_NOTE_VELOCITY) ||
        p.fingering || p.notation?.articulation || p.notation?.voice!==n.notation?.voice ||
        notes[k-1]?.start===p.start || notes[k+1]?.start===p.start)return false;
    if(k===i)continue;
    const next=notes[k+1],step=next.start-p.start;
    if(step<gate-2*tick || step>.6*PPQ || !strings(p,opens))return false;
    // A rotating arpeggio returning to its starting bass note is ambiguous.
    if(p.key<=n.key && !(repeat && k===i-1))return false;
    if(p.key>high.key)high=p;
    if(next.key>p.key)up=true;
    if(p.key>=n.key+5){
      for(let j=k+1;j<i;j++)if(notes[j].key===p.key)revisited=true;
    }
  }
  return up && revisited && high.key-n.key>=7 &&
    opens[closest(strings(high,opens),opens)]>opens[low];
}

// Unlike the renderer, advice never uses virtual extensions beyond fret 24.
function strings(n: Note, opens: number[]) {
  let mask = 0;
  for (let i = 0; i < opens.length; i++) {
    if (n.fingering && n.fingering.string !== i) continue;
    if (n.key >= opens[i] && n.key <= opens[i] + 24) mask |= 1 << i;
  }
  return mask;
}
function closest(mask: number, opens: number[]) {
  let best = -1;
  for (let i = 0; i < opens.length; i++)
    if ((mask & (1 << i)) && (best < 0 || opens[i] > opens[best])) best = i;
  return best;
}

function sameVoice(a: Point, b: Point) {
  return a.voice === undefined || b.voice === undefined || a.voice === b.voice;
}

// Find a playable pair before assigning either end of the gesture.
// A higher reply needs a separate, higher-pitched string within hand reach.
function octave(a: Point, b: Point, opens: number[]) {
  const jump = b.key - a.key, gap = b.at - a.end, spacing = b.at - a.at;
  // Off the beat, a softer inferred reply needs the clearer octave cue.
  // An authored reply still uses its actual dynamics below.
  if (jump !== 12 && a.accent && b.rhythm === 'weak' && b.velocity < a.velocity) return;
  if (!sameVoice(a,b) || a.chord || b.chord || (a.manual && a.manual !== 'slap') || (b.manual && b.manual !== 'pop') ||
      jump < 10 || jump > 15 || spacing < .05 || spacing > .55 || b.tick - a.tick > PPQ * 1.04 ||
      (spacing > .4 && (jump !== 12 || gap > .045)) ||
      gap < -.035 || gap > .14 || a.key > Math.min(...opens) + 12 || b.velocity < 77 ||
      a.velocity < (a.accent ? 91 : 98) || (jump !== 12 && b.velocity < Math.max(88,a.velocity - 4))) return;
  let best = Infinity, low = -1, high = -1;
  for (let i = 0; i < opens.length; i++) if (a.mask & (1 << i))
    for (let j = 0; j < opens.length; j++) if (b.mask & (1 << j)) {
      if (opens[j] <= opens[i]) continue;
      const x = a.key - opens[i], y = b.key - opens[j];
      const shift = x && y ? Math.abs(x - y) : 0;
      const cost = shift * 2 + x + y;
      if (shift <= 5 && cost < best) { best = cost; low = i; high = j; }
    }
  if (low >= 0) return { low, high, confidence: (jump === 12 ? .92 : .78) + (a.accent ? .03 : 0) };
}

function fretted(mask: number, opens: number[], a: Point, b: Point = a) {
  for (let s = 0; s < opens.length; s++)
    if (opens[s] === a.key || opens[s] === b.key) mask &= ~(1 << s);
  return mask;
}

// A detached pair of attacks and an overlap within a quick run are different
// evidence. In particular, a hammer can hit harder than its source. Preserve
// a fresh attack where the written accent or a sustained overlap suggests one.
function link(a: Point, b: Point, opens: number[], mask = a.mask, rebound = false) {
  const delta = b.key - a.key, distance = Math.abs(delta), gap = b.at - a.end;
  const step = b.at - a.at, rise = b.velocity - a.velocity;
  // A sixteenth played under a written eighth remains a quick movement
  // at moderate tempos. Still cap overlap in seconds and relative to the
  // spacing so a held bass under a different part stays independent.
  const quick = b.tick - a.tick <= .3 * PPQ && a.duration <= .55 * PPQ;
  const overlap = Math.min(quick ? .21 : .16,step * 1.3);
  if (!distance || distance > 7 || !sameVoice(a,b) || b.manual || a.chord || b.chord || a.detached || b.marked ||
      step < .045 || step > .8 || gap < -overlap || gap > .025 ||
      b.velocity < 50 || a.velocity < 50 || b.end - b.at < (gap > 0 ? .065 : .05)) return;
  const common = mask & a.mask & b.mask;
  if (!common) return;
  // A continuous shift into a louder sustained tone need not span many
  // frets. A short staccato, a written reattack or an open string is not a
  // slide. Reserve a fretted position for both ends before playing the first.
  if (distance <= 2 && !b.detached && step >= .24 && rise >= 18 && b.velocity >= 86 &&
      b.tick - a.tick >= PPQ * .625 && b.duration >= PPQ * .625 &&
      b.end - b.at >= .22 && Math.abs(gap) <= Math.min(.035, step * .1)) {
    const string = closest(fretted(common,opens,a,b),opens);
    if (string >= 0) return { string, kind:'slide' } as const;
  }
  if (step > .65) return;
  const joined = gap <= -Math.min(.012,step * .09);
  const strongHammer = delta > 0 && step <= .24 && joined && b.velocity >= 90;
  // In a slurred ornament the finger can bounce back off the open
  // string before the next accented repetition. A small MIDI gate gap
  // at the turnaround need not imply another attack.
  if (rebound && delta > 0 && quick && step <= .21 && Math.abs(gap) <= .018 && Math.abs(rise) <= 12)
    for (let s = 0; s < opens.length; s++)
      if ((common & (1 << s)) && opens[s] === a.key) return { string:s, kind:'hammer' } as const;
  if ((!joined && rise > -8) || (rise > 18 && !strongHammer)) return;
  // A large interval from or to an open string doesn't require a left-hand
  // stretch. Prefer a hammer/pull here to an impossible slide off the nut.
  if (distance > 4 && step <= .24 && gap <= 0) {
    for (let s = 0; s < opens.length; s++) {
      if ((common & (1 << s)) && opens[s] === Math.min(a.key,b.key))
        return { string:s, kind:delta > 0 ? 'hammer' : 'pull' } as const;
    }
  }
  if (rise > (strongHammer && distance <= 4 ? 24 : 18)) return;
  const slide = distance > 4;
  if (slide && (b.end - b.at < .12 || gap > .01)) return;
  const string = closest(slide ? fretted(common,opens,a,b) : common, opens);
  if (string >= 0) return { string, kind: slide ? 'slide' : delta > 0 ? 'hammer' : 'pull' } as const;
}

// Consider beat-length accents separately. Extending the neighbourhood
// of the faster ghost and repetition rules can turn rests into gestures.
function downbeat(n: Point, a: Point | undefined, b: Point | undefined, opens: number[],
    outgoing?: ReturnType<typeof link>) {
  const low = Math.min(...opens);
  if (!n.accent || n.detached || n.velocity < 60 || n.end - n.at > .75) return;
  if (n.key <= low + 15 && outgoing?.kind === 'slide' && b && b.velocity >= n.velocity + 18)
    return 'Low beat launching an accented slide.';
  if (n.key <= low + 5 && a && !a.chord && !a.detached && sameVoice(a,n) &&
      a.key >= n.key + 9 && a.velocity >= n.velocity + 20 && n.at - a.at <= .8 &&
      Math.abs(n.at - a.end) <= .035 && n.duration >= PPQ / 2)
    return 'Return to the bass register on a strong beat.';
}

// A funk thumb stroke can also occur on a syncopation. Require evidence in
// the register, the pulse and the surrounding dynamics rather than a single
// velocity threshold. A quiet open note can launch a much louder hammer.
function thumb(n: Point, a: Point | undefined, b: Point | undefined, opens: number[], outgoing?: ReturnType<typeof link>) {
  const low = Math.min(...opens), length = n.end - n.at;
  if (n.key > low + 15) return;
  const root = n.key <= low + 5;
  if (length > .48 || (!a && !b)) return;
  const launch = outgoing?.kind === 'hammer' && opens[outgoing.string] === n.key &&
    b && b.velocity >= 90 && b.velocity >= n.velocity + 20;
  if (launch && n.accent && root) return 'Open low accent launching a hammer-on.';
  // A single octave leap out of a soft note is not enough to call the
  // upper note a thumb stroke. Demand a low-register continuation.
  if (n.velocity < 74 || (n.key > low + 10 && !outgoing && !b)) return;
  const contrast = (a && a.velocity + 16 <= n.velocity) || (b && b.velocity + 16 <= n.velocity);
  const pulse = n.accent || Math.abs(n.tick/(PPQ / 4) - Math.round(n.tick/(PPQ / 4))) <= .17;
  const repeat = a?.key === n.key || b?.key === n.key;
  const returnToBass = a && a.key >= n.key + 9 && root;
  if (returnToBass && pulse && n.velocity >= 80) return 'Low answer after an upper-string accent.';
  if (n.marked) return 'Written accent in a low rhythmic figure.';
  if (n.velocity >= 84 && contrast && (pulse || repeat))
    return 'Low rhythmic accent against a softer neighboring touch.';
  // A plain MIDI line can arrive with every velocity set to the same
  // default. Without a local accent, leave an even run to the fingers.
  if (!outgoing && n.velocity < 108) {
    if (n.pulse && !a?.rhythm && !b?.rhythm) return;
    if ((!a || a.velocity === n.velocity) && (!b || b.velocity === n.velocity)) return;
  }
  const brisk = length <= .32 || (n.duration <= PPQ / 2 && length <= .4);
  if (brisk && n.velocity >= (n.accent ? 90 : 94) && (pulse || repeat || n.velocity >= 108))
    return repeat ? 'Strong repeated low pulse in a funk figure.' : 'Strong low pulse within a funk figure.';
}

// Only contact pressure and lift length vary. There is no velocity, timing
// or pitch humanization here, and a remote insert cannot reroll this attack.
function deviation(seed: number, point: Point, variation: number) {
  let x = Math.imul(seed ^ point.tick, 0x9e3779b9) ^ point.key;
  x = Math.imul(x ^ x >>> 16, 0x7feb352d);
  x = Math.imul(x ^ x >>> 15, 0x846ca68b);
  return ((x ^ x >>> 16) / 2147483648) * clamp(variation, 0, 100) / 100;
}

function decide(row: Entry, opens: number[], profile: AutoPerformance, seed: number): AutoDecision | undefined {
  const {before: a, here: n, after: b, prior} = row;
  if (!n.mask || n.manual) return;
  const play = (articulation: Articulation, confidence: number, reason: string, string = -1,
      actions?: NoteActions): AutoDecision => ({
    articulation, confidence, reason, ...(n.rhythm && {inferred:true as const}), ...(string >= 0 && { fingering: { string } }), ...(actions && { actions })
  });
  if (n.ringing) return play('finger', .58, 'Keep the earlier ringing string available to the string planner.');
  if (n.chord || row.occupied) return play('finger', .58, 'Overlapping voices leave string choice to the chord planner.');
  if (b && (b.legato || b.manual === 'hammer' || b.manual === 'pull' || b.manual === 'slide') && b.at - n.end <= .04)
    return play('finger', .8, 'Keep this pluck available for the written transition.');
  const funk = profile.style === 'funk';
  const nearest = closest(n.mask, opens);
  const length = n.end - n.at;
  const short = length <= .14 || (n.duration <= PPQ / 4 && length <= .2);
  const prev = a && sameVoice(a,n) && !a.chord && n.at - a.at <= .35 && n.at - a.end <= .14 ? a : undefined;
  const next = b && sameVoice(b,n) && !b.chord && b.at - n.at <= .35 && b.at - n.end <= .14 ? b : undefined;
  if (funk && (!a || a.end - n.at <= .035)) {
    const reply = a && (prior?.articulation ?? a.manual) === 'slap' && octave(a, n, opens);
    // An upper attack in a rhythmically clear click run can start
    // a pull-off. Let a clear, overlapping return to a lower fret take
    // priority over a non-octave reply, using a string that permits both.
    if (reply && n.rhythmicContext && a?.rhythmicContext && next?.rhythmicContext && n.key<=Math.min(...opens)+15 &&
      n.key-a.key!==12 && next.tick-n.tick<.75*n.duration) {
      const turn=link(n,next,opens);
      if(turn?.kind==='pull')
        return play('slap', .71, 'A thumb stroke sets up a quick pull-off on the same string.', turn.string);
    }
    if (reply) return play('pop', reply.confidence, 'This higher note answers a lower slap on another string.', reply.high);
    const pair = b && octave(n, b, opens);
    if (pair) return play('slap', pair.confidence, 'Low accent followed quickly by a strong upper reply.', pair.low);
  }
  // Restrict links to a single physically shared string. The first attack
  // looks ahead so a pull can land below the easiest string's open pitch.
  // Keeping the first gesture of a pair writes an explicit pluck and
  // string. Its automatic neighbour can still continue that vibration.
  const source = prior?.fingering?.string ?? a?.writtenSource;
  // In a funk run a new strong beat can interrupt a hammer/pull chain.
  // Don't extend the previous gesture solely because this accent is a
  // little softer than an even stronger preceding one.
  const restrike = funk && n.velocity >= 96 && n.key <= Math.min(...opens) + 10 &&
    a && n.at - a.end >= -.006 && (prior?.articulation === 'hammer' || prior?.articulation === 'pull');
  const rebound = (prior?.articulation ?? a?.manual) === 'pull' && !n.accent && !n.detached && next &&
    next.key === n.key && next.velocity >= n.velocity - 3 && next.at - n.at <= .22;
  if ((!restrike || rebound) && a && source !== undefined && prior?.articulation !== 'dead' && prior?.articulation !== 'palmMute') {
    const move = link(a, n, opens, 1 << source, rebound);
    if (move) return play(move.kind, .81, move.kind === 'slide'
      ? 'Joined notes shift between fretted positions on one string.'
      : 'A close fret change continues the previous vibration.', move.string);
  }
  const outgoing = b && link(n,b,opens);
  // A repeated ghost has no pitched vibration to slide out of. On a
  // sustained upper reply before a return to the bass, prefer a fresh
  // fretted pluck to a second thumb accent. Never invent a slide source.
  if (funk && !n.marked && prev && prev.key === n.key && prior?.articulation === 'dead' &&
      n.at >= prev.end - .018 && next && next.key <= n.key - 7 &&
      n.duration >= PPQ * .45 && n.velocity >= prev.velocity + 22 && !outgoing) {
    const alternate = closest(fretted(n.mask,opens,n),opens);
    if (alternate >= 0) return play('finger', .62, 'Rearticulate the muted pitch before returning to the bass.', alternate);
  }
  // Following repeated pulses a softer upper neighbour can prepare a
  // pull. Allow small velocity jitter in an otherwise level run.
  const prepare = prev && row.repeatedSource && prior?.articulation === 'slap' && !n.marked && !n.accent &&
    n.key > prev.key && n.velocity <= prev.velocity + 2 && next?.key === prev.key && outgoing?.kind === 'pull';
  const landing = n.rhythm==='beat' && a && prior?.articulation==='slide' && sameVoice(a,n) &&
    n.key<=Math.min(...opens)+5 && a.key-n.key>=9 && Math.abs(n.at-a.end)<=.035;
  const slap = funk && !prepare && (landing ? 'The line drops back to the low string on the beat after a slide.'
    : downbeat(n,a,b,opens,outgoing) ?? thumb(n,prev,next,opens,outgoing));
  if (a && a.end - n.at > (a.manual || a.chord || !sameVoice(a,n) ? 0 : .035))
    return slap ? play('slap', .69, 'Accented low stroke with string choice left to the planner.')
      : play('finger', .58, 'Leave the earlier sounding string free.');
  if (prepare && outgoing) return play('finger', .68, 'Softer upper turn prepares a pull-off after repeated accents.', outgoing.string);
  // A soft open-string launch can otherwise be mistaken for a ghost note.
  if (slap && outgoing) return play('slap', .8, slap, outgoing.string);
  // Loose MIDI gates can extend a few milliseconds past a sixteenth at
  // slow tempi. For a strongly accented repeat the next attack ends the
  // muted contact. A sustained overlap must still remain independent.
  const mutedPickup = next && next.key === n.key && next.velocity >= n.velocity + 30;
  const ghostLength = short || (mutedPickup && next.tick - n.tick <= PPQ * .27 &&
    next.at - n.at <= .2 && n.end - next.at <= .018);
  if (ghostLength && !n.marked && n.velocity <= (mutedPickup ? 80 : 66) && (prev || next) &&
      (Math.max(prev?.velocity ?? 0, next?.velocity ?? 0) >= n.velocity + 22 ||
        (funk && length < .09 && (prev?.key === n.key || next?.key === n.key))))
    return n.rhythm==='pickup'
      ? play('dead', .74, 'A muted touch leaves room for the phrase’s answer.', nearest)
      : play('dead', .85, 'A short quiet touch adds a muted beat within the phrase.', nearest);
  if (funk && prev && prior?.articulation === 'dead' && n.velocity >= 92 &&
      n.key - prev.key >= 10 && opens[nearest] > opens[prior.fingering?.string ?? nearest])
    return play('pop', .78, 'Strong high reply after a muted pulse on a lower string.', nearest);
  const string = outgoing?.string ?? nearest;
  if (slap) return play('slap', .76, slap, string);
  if (n.gridReturn && !outgoing)
    return { ...play('slap', .64, 'Low pulse after a repeated upper figure on a slap bass.', string), inferred:true };
  if (n.pulse==='repeat' && !outgoing)
    return { ...play('slap', .62, 'Cross-string anticipation repeated on a stronger pulse.', string), inferred:true };
  const change = deviation(seed, n, profile.variation);
  if (!outgoing && short && next && next.at - n.end > .065 && n.velocity < 92)
    return play('palmMute', .72, 'Short separated note leaves space before the next attack.', string);
  if (length >= .42 && (!b || b.at - n.end >= .18)) {
    const releaseMs = Math.round(Math.min(245, length * 275, b ? 850 * (b.at - n.end) : Infinity) * (1 + change * .15));
    return play('finger', .79, 'Ease the sustained note into the rest with a gradual mute.', string,
      { ...quickActions('finger'), expression: { release: 'gradual', releaseMs } });
  }
  const repeated = (p?: Point) => p?.key === n.key && Math.abs(Math.abs(p.tick - n.tick) - PPQ / 4) <= PPQ / 20;
  if (repeated(prev) || repeated(next)) {
    const pressure = Math.round((Math.round(n.tick * 4 / PPQ) % 2 ? 18 : 8) + change * 3);
    return play('finger', .78, 'Alternate light fingertip contact on repeated sixteenths.', string,
      { ...quickActions('finger'), mute:'light', expression:{ pressure } });
  }
  return play('finger', .65, outgoing ? 'Keep the next connected note within reach on this string.'
    : 'A regular pluck fits the written spacing and emphasis.', string);
}

// One cache per editing surface. Re-index the timeline to find changed
// neighbours, then rescore only changed contexts. An affected string choice
// can propagate along a linked passage, stopping at the first unchanged grip.
export function createBassInterpreter() {
  let previous: Entry[] = [], signature = '';
  let last = { scanned:0, evaluated:0, reused:0 };
  function score(track: Track, project: Project) {
    const profile = track.autoPerformance;
    const output = new Map<string, AutoDecision>();
    last = { scanned:0, evaluated:0, reused:0 };
    if (!profile?.enabled || track.instrument.isDrum || familyOf(track) !== 'bass' ||
        (track.articulation && (!track.articulation.enabled || !track.articulation.blend))) {
      previous = [];
      return output;
    }
    const opens = modelTuning(track);
    const key = JSON.stringify([track.id, opens, project.seed, profile.style, profile.variation, !!profile.rhythm]);
    if (signature !== key) previous = [];
    signature = key;
    // A program number alone gives no evidence of thumb technique in a
    // custom SoundFont. Mixed or alternating patches are ambiguous too.
    const slapGrid = !track.variation && profile.rhythm && profile.style==='funk' &&
      /\b(?:slap(?:ped)?[ ._-]*bass|bass[ ._-]+slap)\b/i.test(track.instrument.name) &&
      !/finger|mute|pick|synth/i.test(track.instrument.name);
    const tempo = new TempoMap(project);
    const notes = track.notes.filter(n => n.velocity > 0).sort((a,b) => a.start-b.start || a.key-b.key);
    // Most edits preserve order. Build the secondary index only when notes
    // move, appear or disappear, so a change of rank doesn't invalidate a run.
    let byId: Map<string, Entry> | undefined;
    function previousAt(i: number, id: string) {
      if (!previous.length) return;
      if (previous[i]?.here.id === id) return previous[i];
      if (!byId) {
        byId = new Map();
        for (const e of previous) byId.set(e.here.id,e);
      }
      return byId.get(id);
    }
    let ringUntil = 0;
    const points = notes.map((n,i) => {
      const old = previousAt(i,n.id)?.here;
      const at = tempo.secondsAt(n.start);
      const writtenSource = n.fingering && !n.protected && !n.autoHold && !n.actions &&
        (n.articulation === 'finger' || n.articulation === 'slap' || n.articulation === 'pop' ||
         n.articulation === 'hammer' || n.articulation === 'pull' || n.articulation === 'slide')
        ? n.fingering.string : undefined;
      const grid=slapGrid && ringUntil<=at ? localGrid(notes,i,opens) : undefined;
      const context=profile.rhythm && profile.style==='funk' && ringUntil<=at ? emphasis(notes,i,opens,grid) : undefined;
      // Preserve the actual weight of any deliberate velocity edit.
      const hint=n.velocity===DEFAULT_NOTE_VELOCITY ? context : undefined;
      const pulse=slapGrid && !context && ringUntil<=at ? gridPulse(notes,i,opens,grid) : undefined;
      const p: Point = {
        id:n.id, key:n.key, velocity:hint?.weight??n.velocity, rhythm:hint?.kind, rhythmicContext:!!context, tick:n.start, duration:n.duration, pinned:n.fingering?.string, voice:n.notation?.voice,
        gridReturn:!!slapGrid && !context && ringUntil<=at && gridReturn(notes,i,opens,pulse,grid), pulse,
        at, end:tempo.secondsAt(n.start+n.duration), ringing:ringUntil > at,
        writtenSource, legato:!!n.actions?.expression?.legato,
        manual: available(n) ? undefined : n.actions ? fallbackTechnique(n.actions) : n.articulation ?? 'normal',
        chord: notes[i-1]?.start === n.start || notes[i+1]?.start === n.start,
        detached: n.notation?.articulation === 'staccato' || n.notation?.articulation === 'staccatissimo',
        marked: n.notation?.articulation === 'accent',
        accent: Math.abs(n.start/PPQ - Math.round(n.start/PPQ)) <= .04 ||
          n.notation?.articulation === 'accent',
        mask: old && old.key === n.key && old.pinned === n.fingering?.string ? old.mask : strings(n, opens)
      };
      // Leave string allocation to stringLayout while an authored let-ring
      // reserves a string. This is the same three-second reservation window.
      if (n.actions?.expression?.release === 'ring') ringUntil = Math.max(ringUntil,p.end+3);
      return old && same(old,p) ? old : p;
    });
    const updated: Entry[] = [];
    let earlierEnd = 0;
    for (let i = 0; i < points.length; i++) {
      const here = points[i], before = points[i-1], after = points[i+1];
      const prior = updated[i-1]?.result;
      // The planner ends a linked source when its successor starts, even
      // when a long written gate extends under the next attack. A genuine
      // older sustain still reserves a string. This is causal and O(n).
      const preceding = prior?.articulation;
      if (i > 1 && preceding !== 'hammer' && preceding !== 'pull' && preceding !== 'slide')
        earlierEnd = Math.max(earlierEnd, points[i-2].end);
      const occupied = earlierEnd > here.at;
      const lead = points[i-2];
      const repeatedSource = !!(before && lead && lead.key === before.key && !lead.chord && !lead.manual &&
        sameVoice(lead,before) && before.at - lead.at < .25 && before.at - lead.end < .035);
      let entry = previousAt(i,here.id);
      if (entry && entry.occupied === occupied && entry.repeatedSource === repeatedSource &&
          entry.here === here && entry.before === before && entry.after === after &&
          entry.prior?.articulation === prior?.articulation && entry.prior?.fingering?.string === prior?.fingering?.string) {
        last.reused++;
      } else {
        entry = { here, before, after, prior, occupied, repeatedSource };
        entry.result = decide(entry, opens, profile, project.seed);
        last.evaluated++;
      }
      updated.push(entry);
      if (entry.result) output.set(here.id, entry.result);
    }
    last.scanned = points.length;
    previous = updated;
    return output;
  }
  function interpret(track: Track, project: Project) {
    // Reopen only the inference input, never the written playback decision.
    // Recheck approvals together so confirming several pickups is independent
    // of selection order. A conflict becomes an ordinary written boundary.
    const candidates = new Map<string, Note>();
    for (const n of track.notes) {
      if (!n.autoKept || n.protected || n.autoHold || !unchangedGesture(n)) continue;
      const original = { ...n };
      delete original.autoKept;
      delete original.articulation;
      delete original.actions;
      if (!n.autoKept.pinned) delete original.fingering;
      if (n.autoKept.slapGate !== undefined) original.duration = n.autoKept.slapGate;
      candidates.set(n.id, original);
    }
    // A changed grip can invalidate the next link. Bound work for a long
    // cascade, falling back to the written score if it does not settle.
    for (let pass = 0; candidates.size && pass < 8; pass++) {
      const notes = track.notes.map(n => candidates.get(n.id) ?? n);
      const output = score({ ...track, notes }, project);
      let conflict = false;
      for (const n of track.notes) {
        const original = candidates.get(n.id);
        if (!original) continue;
        const d = output.get(n.id);
        // A selected slap take overrides the interpreter on purpose. The
        // untouched notes must still hear their pre-approval context.
        if (n.autoKept?.slapGate === undefined &&
            (!d || d.articulation !== n.articulation || !sameActions(d.actions, n.actions) ||
              (original.fingering ?? d.fingering)?.string !== n.fingering?.string)) {
          candidates.delete(n.id);
          conflict = true;
        }
        output.delete(n.id);
      }
      if (!conflict) return output;
    }
    return score(track, project);
  }
  return { interpret, stats: () => ({ ...last }) };
}

export function interpretBass(track: Track, project: Project): Map<string, AutoDecision> {
  return createBassInterpreter().interpret(track, project);
}

// Compare the gestures heard before and after a single insertion. Keep this
// ephemeral. Reason/confidence changes alone should never prompt a replay.
export function changedRun(before: Track, after: Track, old: ReadonlyMap<string, AutoDecision>,
    next: ReadonlyMap<string, AutoDecision>, project: Project) {
  if (before.id !== after.id || after.notes.length !== before.notes.length + 1) return;
  const prior = new Set(before.notes.map(n => n.id));
  const added = after.notes.filter(n => !prior.has(n.id));
  if (added.length !== 1 || !added[0].velocity) return;
  const notes = after.notes.filter(n => n.velocity > 0).sort((a,b) => a.start-b.start || a.key-b.key);
  const pivot = notes.indexOf(added[0]);
  const tempo = new TempoMap(project);
  const at = (index: number) => tempo.secondsAt(notes[index].start);
  let lo = pivot, hi = pivot, changed = 0;
  // Include intervening attacks but never replay distant bars or a very
  // long held reply. At slow tempi omit a prompt we cannot play in context.
  for (let distance = 1; distance <= 5; distance++) {
    for (const i of [pivot-distance,pivot+distance]) {
      const n = notes[i];
      if (!n) continue;
      const a = old.get(n.id), b = next.get(n.id);
      if (a?.articulation === b?.articulation && a?.fingering?.string === b?.fingering?.string &&
          sameActions(a?.actions,b?.actions)) continue;
      const first = Math.min(lo,i), last = Math.max(hi,i);
      if (last-first > 5 || at(last)-at(first) > 2.4) continue;
      lo = first;
      hi = last;
      changed++;
    }
  }
  if (!changed) return;
  const run = notes.slice(lo,hi+1);
  const end = Math.max(...run.map(n => n.start+n.duration));
  const seconds = clamp(tempo.secondsAt(end)-at(lo)+.08, .12, 3);
  return { changed, seconds, selection: run.map(n => n.id) };
}
