import { PPQ, type Note, type Project, type Track } from './project';
import { automaticVoice } from './intelligence';
import { applyPhraseDecision, immediateDecision, phraseAvailable } from './phrase-performance';

// A fresh performance surface has no knowledge of the transport position.
// Use an elapsed beat clock at the initial tempo, with just the most recent
// physical contacts. Gate estimates below never reach the synth or capture.
export function livePhrase(scene:Project,track:Track,digest:string,rate:number) {
  if(!phraseAvailable(scene,track))return;
  const voice=automaticVoice(track,digest,rate);
  const recent:Note[]=[],held=new Map<number,Note>();
  const {decisions,...policy}=track.intelligence!;
  const part={...voice,notes:recent,intelligence:policy};
  const context={...scene,tracks:[part],tempoChanges:undefined,meterChanges:undefined};
  let origin:number|undefined,index=0;
  function tick(now:number){
    origin??=now;
    return Math.max(0,Math.round((now-origin)*scene.bpm*PPQ/60));
  }
  return {
    voice,
    press(now:number,key:number,velocity:number){
      const start=tick(now);
      for(const n of held.values())n.duration=Math.max(1,start-n.start);
      const n:Note={id:'contact-'+ ++index,key,velocity,start,duration:1};
      const d=immediateDecision(context,part,n,digest,rate);
      recent.push(n);
      if(recent.length>24)recent.shift();
      held.set(key,n);
      return applyPhraseDecision(n,d);
    },
    release(now:number,key:number){
      const n=held.get(key);
      if(n)n.duration=Math.max(1,tick(now)-n.start);
      held.delete(key);
    }
  };
}
