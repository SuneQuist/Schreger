import type { Track } from '../core/project';

// An audition projection, never part of a saved instrument. The symbol
// survives the planner's shallow copies but cannot be set by imported JSON.
export type Stem='sampleStem'|'modelStem';
const stem=Symbol('audition stem');
type Projection=Track & {[stem]?:Stem};
export function isolate(t:Track,part:Stem):Track{
  const result:Projection={...t,[stem]:part};
  return result;
}
export function isolatedPart(t:Projection){return t[stem];}
