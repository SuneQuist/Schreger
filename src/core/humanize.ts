import { PPQ, clamp, type Note } from './project';

export type Humanize = {
  kind: 'humanize';
  style?: 'random' | 'phrase' | 'arpeggio';
  timingMs: number;
  velocity: number;
  keepChords: boolean;
  direction?: 'up' | 'down';
  preserveDynamics?: boolean;
};

type Clock = {secondsAt(tick:number): number; tickAt(seconds:number): number};
type Onset = { start:number; notes:Note[]; key:number; end:number; editable:Note[] };

function linked(n: Note) {
  const technique = n.actions?.transition ?? n.articulation;
  return technique === 'hammer' || technique === 'pull' || technique === 'slide';
}

// The contours use written notes only. They never roll a partial chord,
// disturb a kept gesture, or give percussion key numbers melodic meaning.
export function shapePhrase(notes:readonly Note[], selected:ReadonlySet<string>, options:Humanize,
  clock:Clock, totalTicks:number, laneFor:(n: Note)=>string) {
  const rolled = options.style === 'arpeggio' && !options.keepChords;
  const grouped:Onset[] = [];
  const lanes = new Map<string, Note[]>();
  for (const n of [...notes].sort((a,b)=>a.start-b.start || a.key-b.key)) {
    const lane = laneFor(n);
    const entries = lanes.get(lane) ?? [];
    entries.push(n);
    lanes.set(lane,entries);
    let g = grouped[grouped.length-1];
    if (!g || n.start!==g.start) {
      g = { start:n.start,notes:[],key:n.key,end:n.start,editable:[] };
      grouped.push(g);
    }
    g.notes.push(n);
    if (!selected.has(n.id) || !n.velocity || n.protected || n.autoHold || n.autoKept ||
        n.articulation==='dead' || n.actions?.mute==='dead' || linked(n)) continue;
    g.editable.push(n);
  }

  // Split each lane's spare space between adjacent notes. This bounds a
  // group independently of which neighbouring moves are accepted or clipped.
  const room = new Map<Note, [number,number]>();
  for (const entries of lanes.values()) {
    let end = 0;
    for (const [i,n] of entries.entries()) {
      const after = entries[i+1];
      const stop = n.start + n.duration;
      room.set(n, [
        i ? Math.max(0, Math.floor((n.start-end)/2)) : n.start,
        Math.max(0, Math.min(totalTicks-stop, after ? Math.floor((after.start-stop)/2) : totalTicks-stop))
      ]);
      end = Math.max(end,stop);
    }
  }

  // Reserve the launch before a written link. A link on a manually fingered
  // string can have an intervening chord on another string.
  const protectedLaunch = new Set<Note>();
  const lastOnString = new Map<number,Note>();
  for (const [i,g] of grouped.entries()) {
    for (const n of g.notes) if (linked(n)) {
      if (i) for (const source of grouped[i-1].notes) protectedLaunch.add(source);
      if (n.fingering) {
        const source = lastOnString.get(n.fingering.string);
        if (source) protectedLaunch.add(source);
      }
    }
    for (const n of g.notes) if (n.fingering) lastOnString.set(n.fingering.string,n);
  }
  for (const g of grouped) {
    g.editable = g.editable.filter(n=>!protectedLaunch.has(n));
    if (g.editable.length) {
      g.key = g.editable[g.editable.length-1].key;
      g.end = g.editable.reduce((end,n)=>Math.max(end,n.start+n.duration),g.start);
    }
  }

  const replacements = new Map<string,Note>();
  let blocked = 0;
  let index = 0;
  while (index < grouped.length) {
    if (!grouped[index].editable.length) { index++; continue; }
    const first = index;
    let low = 127, high = 0;
    // Unselected attacks, rests and gaps over a beat reset the contour.
    do {
      const g = grouped[index++];
      low = Math.min(low,g.key);
      high = Math.max(high,g.key);
      const next = grouped[index];
      if (!next?.editable.length || next.start-g.start > PPQ ||
          next.start-g.end >= PPQ || clock.secondsAt(next.start)-clock.secondsAt(g.end) >= .7) break;
    } while (index < grouped.length);

    for (let i=first;i<index;i++) {
      const g = grouped[i];
      const previous = grouped[i-1], next = grouped[i+1];
      const from = i>first ? Math.sign(g.key-previous.key) : 0;
      const to = i+1<index ? Math.sign(next.key-g.key) : 0;
      const peak = from>0 && to<=0;
      // Preserve a small interval's subtlety. The opposite ends of a
      // larger line can use the full velocity range chosen by the player.
      const contour = (2*g.key-low-high)/Math.max(4,high-low);
      const arp = options.style === 'arpeggio';
      const weight = arp ? .6*contour + (peak ? .4 : from<0 ? -.18 : from>0 ? .14 : 0)
                         : .85*contour + (peak ? .15 : 0);
      // Lean into a climb and relax at a summit. The opening stays on the
      // beat. A simultaneous roll begins on that beat in the requested order.
      const roll = rolled && g.editable.length>1;
      const time = i===first ? 0 : peak ? .7 : to>0 ? (arp ? -.75 : -.4) : from<0 ? .3 : 0;
      const offset = roll ? 1 : time;
      const seconds = clock.secondsAt(g.start);
      const limit = options.timingMs / 1000;
      // Round towards the original onset to respect sub-tick time limits.
      const requested = Math.trunc(clock.tickAt(seconds+offset*limit)-g.start);
      // Even at the outer edges of a fast run, limit motion to a
      // quarter of the shorter surrounding inter-onset interval.
      const window = Math.floor(Math.min(previous ? g.start-previous.start : Infinity,
        next ? next.start-g.start : Infinity)/4);
      let left = Math.min(window,g.start);
      let right = Math.min(window,totalTicks);
      for (const n of g.editable) {
        const [before,after] = room.get(n)!;
        left = Math.min(left,before);
        right = Math.min(right,after);
      }
      const span = g.editable.length===g.notes.length ? clamp(requested,-left,right) : 0;
      if (requested && !span) blocked += g.editable.length;
      for (const [j,n] of g.editable.entries()) {
        const rank = g.editable.length>1 ? j/(g.editable.length-1) : .5;
        const delta = roll ? Math.round(span*(options.direction==='down' ? 1-rank : rank)) : span;
        const emphasis = g.editable.length>1 ? .55*weight + .45*(2*rank-1) : weight;
        const velocity = options.preserveDynamics!==false && n.entryVelocity==='authored'
          ? n.velocity : clamp(n.velocity + Math.round(emphasis*options.velocity),1,127);
        if (delta || velocity !== n.velocity)
          replacements.set(n.id,{...n,start:g.start+delta,velocity});
      }
    }
  }
  return {notes:notes.map(n=>replacements.get(n.id)??n),changed:replacements.size,blocked};
}
