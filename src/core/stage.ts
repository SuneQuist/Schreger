import { placementFor, type RecordingSpace } from './space';
import type { Project } from './project';

// Persist the initial layout by stable track ID, not array order. A reorder,
// deletion or later audio import must not move musicians around the room.
export function stagePositions(project:Project, space:RecordingSpace, duplicate?:[string,string]):RecordingSpace {
  const tracks=[...project.tracks,...project.audioTracks ?? []];
  if (!duplicate && Object.keys(space.sources).length===tracks.length &&
    tracks.every(t=>Object.hasOwn(space.sources,t.id))) return space;
  const sources=Object.fromEntries(tracks.map(({id},index)=>{
    if (duplicate && duplicate[1]===id && Object.hasOwn(space.sources,duplicate[0])) {
      const original=space.sources[duplicate[0]];
      return [id,{...original,x:original.x+(original.x>94?-6:6)}];
    }
    return [id,placementFor(space,id,index,tracks.length)];
  }));
  return {...space,sources};
}
