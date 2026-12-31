import { isFretted, type Family } from './families';
import { beginStrings, familyOf, modelTuning } from './modelling';
import type { Project, Track } from './project';
import { TempoMap } from './tempo';

export interface Ensemble {
  /** Missing in legacy performances, where approved durations also move later attacks. */
  stableGates?: boolean;
  enabled: boolean;
  amount: number;
  seed: number;
  frozen: boolean;
  // A missing/deleted leader falls back to the tempo grid. Muting or
  // soloing a track should never change the other players' performances.
  leader: string;
  kick: boolean;
  tightness: number;
  drift: number;
}

export function defaultEnsemble(seed:number):Ensemble {
  return { stableGates:true, enabled:true, amount:70, seed, frozen:false, leader:'', kick:false, tightness:65, drift:20 };
}

export const MUSICIAN_PRESETS = [
  { id:'precise', label:'Mechanically precise' },
  { id:'studio', label:'Studio session musician' },
  { id:'relaxed', label:'Relaxed musician' },
  { id:'funk', label:'Tight funk musician' },
  { id:'blues', label:'Expressive blues musician' },
  { id:'rock', label:'Loose rock musician' },
  { id:'jazz', label:'Jazz musician' },
  { id:'classical', label:'Classical musician' },
  { id:'garage', label:'Live garage band' },
  { id:'beginner', label:'Inexperienced musician' },
  { id:'custom', label:'Custom' }
] as const;
export type MusicianId = typeof MUSICIAN_PRESETS[number]['id'];

export interface Musician {
  preset: MusicianId;
  amount: number;
  precision: number;
  consistency: number;
  swing: number;
  groove: number;
  offset: number; // signed milliseconds
  accent: number;
  phrase: number;
  length: number;
  legato: number; // signed percentage
  articulation: number;
  pitch: number;
  vibrato: number;
  intensity: number;
  expression: number;
  constraints: number;
  fatigue: number;
  sync: number;
  independence: number;
  response: number;
  inherit: number;
  spread: number;
}

const studio:Omit<Musician,'preset'> = {
  amount:100, precision:83, consistency:79, swing:0, groove:12, offset:0,
  accent:24, phrase:24, length:18, legato:0, articulation:24, pitch:87,
  vibrato:12, intensity:50, expression:35, constraints:38, fatigue:12, sync:72,
  independence:22, response:78, inherit:66, spread:20
};

// A profile is a starting point, never a lookup used when playing a saved song.
const profiles:Record<MusicianId,Partial<typeof studio>> = {
  studio:{}, custom:{},
  precise:{ amount:0, precision:100, consistency:100, pitch:100, expression:0,
    constraints:0, fatigue:0, phrase:0, length:0, articulation:0, vibrato:0, accent:0,
    groove:0, spread:0, sync:0, independence:100, inherit:0 },
  relaxed:{ precision:62, consistency:70, offset:14, length:32, legato:14, accent:18,
    groove:28, response:42, sync:52, spread:35, intensity:43 },
  funk:{ precision:94, consistency:90, offset:-2, accent:68, groove:52, phrase:15, length:12,
    legato:-30, sync:98, independence:4, response:96, inherit:92, spread:10, intensity:58 },
  blues:{ precision:60, consistency:64, swing:48, groove:36, offset:9, phrase:70, expression:85,
    legato:19, pitch:63, vibrato:74, articulation:55, spread:46, independence:51, sync:45 },
  rock:{ precision:50, consistency:58, groove:38, offset:-5, accent:58, pitch:66,
    articulation:47, fatigue:38, spread:32, intensity:69, independence:34 },
  jazz:{ precision:74, consistency:57, swing:76, groove:36, accent:48, phrase:62,
    expression:78, offset:4, length:41, articulation:48, response:88, sync:62, independence:44 },
  classical:{ precision:78, consistency:76, groove:0, accent:24, phrase:87, legato:22,
    expression:84, articulation:46, spread:30, vibrato:48, pitch:90, sync:78, inherit:24 },
  garage:{ precision:40, consistency:52, groove:40, legato:-12, articulation:54, pitch:55,
    fatigue:55, constraints:62, intensity:62, length:45, sync:60, response:48, spread:44 },
  beginner:{ precision:25, consistency:28, pitch:34, groove:5, articulation:70, spread:69,
    fatigue:85, response:32, sync:39, independence:52, constraints:95, length:69, phrase:12 }
};

export function musicianPreset(preset:MusicianId='studio'):Musician {
  return { ...studio, ...profiles[preset], preset };
}

function invalid():never { throw Error('Invalid musician settings.'); }
function record(raw:unknown) {
  return raw && typeof raw==='object' && !Array.isArray(raw) ? raw as Record<string,unknown> : invalid();
}
function value(v:unknown, lo=0, hi=100) {
  return typeof v==='number' && Number.isInteger(v) && v>=lo && v<=hi ? v : invalid();
}

export function readEnsemble(raw:unknown):Ensemble {
  const { enabled, frozen, kick, leader, seed, tightness, drift, amount, stableGates }=record(raw);
  if (typeof enabled!=='boolean' || typeof frozen!=='boolean' || typeof kick!=='boolean' ||
    typeof leader!=='string' || leader.length>200) invalid();
  if (stableGates!==undefined && typeof stableGates!=='boolean') invalid();
  return { ...(stableGates!==undefined && {stableGates}), enabled, frozen, kick, leader, seed:value(seed,0,4294967295),
    tightness:value(tightness), drift:value(drift), amount:value(amount) };
}

export function readMusician(raw:unknown):Musician {
  const data=record(raw);
  const preset=MUSICIAN_PRESETS.find(p=>p.id===data.preset);
  if (!preset) invalid();
  const result=musicianPreset(preset.id);
  for (const key of Object.keys(studio) as (keyof typeof studio)[]) {
    const min=key==='legato' ? -100 : key==='offset' ? -50 : 0;
    result[key]=value(data[key],min,key==='offset'?50:100);
  }
  return result;
}

export function isWind(family:Family) {
  return family==='flute' || family==='reed' || family==='brass' || family==='freeReed' || family==='voice';
}
export const isKick = (key:number)=>key===35 || key===36;
export const footStrike = (key:number)=>isKick(key) || key===44;

// Advisory checks on the written part. They never delete, split or silence a note.
export function performanceWarnings(track:Track, project:Project):string[] {
  const warnings=new Set<string>();
  const family=familyOf(track), strings=modelTuning(beginStrings(track));
  const notes=track.notes.filter(n=>n.velocity).sort((a,b)=>a.start-b.start || a.key-b.key);
  const tempo=new TempoMap(project);
  let stop=-Infinity, phrase=0;
  for (let i=0;i<notes.length;) {
    let j=i+1;
    const note=notes[i], start=tempo.secondsAt(note.start);
    while (j<notes.length && notes[j].start===note.start) j++;
    const chord=notes.slice(i,j);
    if (family==='drums') {
      const hands=chord.filter(n=>!footStrike(n.key)).length;
      if (hands>2 || chord.length-hands>2)
        warnings.add('More simultaneous hits than two hands or two feet can play. Consider spreading the hits.');
    } else if (isFretted(family)) {
      const pins=new Set<number>();
      if (chord.length>strings.length) warnings.add('A chord has more notes than available strings.');
      for (const n of chord) {
        const pin=n.fingering?.string;
        if (pin!==undefined) {
          if (pins.has(pin)) warnings.add('Two simultaneous notes are assigned to the same string.');
          pins.add(pin);
        }
        if (!strings.some((open,k)=>(pin===undefined || pin===k) && n.key>=open && n.key<=open+24))
          warnings.add('A pitch falls outside the available 24-fret range. Check the string tuning.');
      }
      if (i && Math.abs(note.key-notes[i-1].key)>12 && start-tempo.secondsAt(notes[i-1].start)<.075)
        warnings.add('A quick leap spans more than an octave. Check the fingering.');
    } else if (family==='piano' || family==='keys') {
      if (chord.length>10 || !Array.from({ length:chord.length+1 },(_,k)=>k)
        .some(k=>k<=5 && chord.length-k<=5 && (!k || chord[k-1].key-chord[0].key<=14) &&
          (k===chord.length || chord[chord.length-1].key-chord[k].key<=14)))
        warnings.add('A chord may exceed a two-hand reach. Try rolling it or sharing the part.');
    } else if (isWind(family) || family==='bowed') {
      const air=isWind(family);
      if (air && family!=='freeReed' && chord.length>1) warnings.add('A single melodic player may need to split these simultaneous pitches.');
      if (start-stop > .14) phrase=start;
      for (const n of chord) stop=Math.max(stop,tempo.secondsAt(n.start+n.duration));
      if (stop-phrase > (air?10:6))
        warnings.add(air?'A long phrase has little room to breathe.':'A long phrase may need a bow change.');
    }
    i=j;
  }
  return [...warnings];
}
