import { planPerformance, type HumanOptions } from './humanize-performance';
import type { Project } from './project';
import type { Scope } from './reconstruction';

// Each request gets a disposable worker. Only the score, compatible
// measurements and authorization mask enter the recommendation pass.
self.onmessage=({data}:{data:{score:Project;options:HumanOptions;scope?:Scope}})=>{
  try{
    self.postMessage({parts:planPerformance(data.score,data.options,data.scope)});
  }catch(e){
    self.postMessage({error:e instanceof Error?e.message:'Could not evaluate this performance.'});
  }
};
