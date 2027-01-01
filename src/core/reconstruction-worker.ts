import type { Scope } from './reconstruction';
import { reconstructScore, type RebuildOptions } from './reconstruct-score';
import type { Project } from './project';

// Dedicated, disposable job. No bank bytes, audio recordings or playhead
// subscriptions cross this boundary. Terminating it cancels even a long sort.
self.onmessage=({data}:{data:{score:Project;options:RebuildOptions;scope?:Scope}})=>{
  try {
    self.postMessage({parts:reconstructScore(data.score,data.options,data.scope)});
  } catch(e) {
    self.postMessage({error:e instanceof Error?e.message:'Could not analyze the score.'});
  }
};
