import { runChecks, type CheckJob } from './string-checks';

// Spectrum and phrase checks only receive PCM. No SoundFont decode or
// sampler initialization is needed when running these cancellable jobs.
self.onmessage=({data}:MessageEvent<CheckJob>)=>{
  try {
    if(data.type!=='probes' && data.type!=='phrase')throw Error('Expected a PCM check.');
    self.postMessage(runChecks(data));
  }catch{self.postMessage(null);}
};
