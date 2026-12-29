import type { Track, Note } from '../core/project';
import { excitationControls, excitationValue, readExcitation, type Fingerprint } from '../core/fingerprint';
import type { MatchField, MatchScope } from './match-fields';
import type { Clip, Colour } from './reference';
import { captureFingerprint, mergeFingerprints, SilentFingerprintError } from './fingerprint-analysis';

export function characterFields(t:Track,scope:MatchScope):MatchField[] {
  const excitation:MatchField[]=excitationControls.map(([k,label])=>({
    id:'excitation.'+k,label,panel:'Excitation',stage:'excitation',min:0,max:100,step:1,unit:'%',note:true,
    value:excitationValue(k,t.excitation),set:(track,x)=>({...track,excitation:readExcitation({...track.excitation,[k]:x})})
  }));
  const base=t.fingerprint;
  const note=scope==='notes';
  const bands:MatchField[]=Array.from({length:10},(_,i)=>({
    id:'fingerprint.'+i, label:'Band '+(i+1)+' gain',panel:'Fingerprint',stage:'vibration',
    min:-12,max:12,step:.1,unit:' dB',note,value:base?.modes[i]?.db??0,
    set:(track,x)=>track.fingerprint?{...track,fingerprint:{...track.fingerprint,
      modes:track.fingerprint.modes.map((m,j)=>j===i?{...m,db:x}:m)}}:track
  }));
  // Pitch follow is meaningful only on existing profile bands. Do not
  // infer it from an uncaptured resonance or add modes to a locked profile.
  const follow:MatchField[]=[];
  const count=note?t.notes.reduce((n,x)=>Math.max(n,x.fingerprint?.modes.length??0),base?.modes.length??0):base?.modes.length??0;
  for(let i=0;i<count;i++)follow.push({
    id:'fingerprint.follow'+i,label:'Band '+(i+1)+' pitch follow',panel:'Fingerprint',stage:'vibration',
    min:0,max:100,step:.1,unit:'%',note,value:base?.modes[i]?.follow??0,
    set:(track,x)=>track.fingerprint?{...track,fingerprint:{...track.fingerprint,
      modes:track.fingerprint.modes.map((m,j)=>j===i?{...m,follow:x}:m)}}:track
  });
  return [...excitation,{
    id:'fingerprint.blend',label:'Fingerprint blend',panel:'Fingerprint',stage:'vibration',
    min:0,max:100,step:1,unit:'%',note,value:base?.blend??0,
    set:(track,x)=>track.fingerprint?{...track,fingerprint:{...track.fingerprint,blend:x}}:track
  },...bands,...follow];
}

type Segment={start:number;end:number;notes:Note[]};
type Item={note?:Note;window:number;initial:Colour;print?:Fingerprint};
export type Prints={shared?:Fingerprint; local?:Map<string,Fingerprint>};
export function captureTargets(track:Track,items:Item[],values:Colour[],fields:MatchField[],segments:Segment[],
  audible:boolean[],reference:Clip,rendered:Clip,portion:(clip:Clip,s:Segment)=>Clip,
  others:{reference:Clip;rendered:Clip;segments:Segment[];audible:boolean[]}[]=[]) {
  const allow=new Set(fields.map(f=>f.id));
  const blend='fingerprint.blend';
  const sources=[{reference,rendered,segments,audible},...others];
  const observations=sources.flatMap(source=>source.segments.map((part,index)=>({part,ref:source.reference,
    trial:source.rendered,active:source.audible[index]})));
  const cache=new Map<number,Fingerprint|undefined>();
  function capture(i:number) {
    if (!cache.has(i)) {
      const {part,ref,trial,active}=observations[i];
      let fp:Fingerprint|undefined;
      if(active && part.end-part.start>=.03) {
        const pitches=new Set(part.notes.map(n=>n.key));
        let result:Fingerprint;
        try {
          result=captureFingerprint(portion(ref,part),portion(trial,part),part.notes[0].key);
        } catch (error) {
          // A successful earlier trial can silence just this attack.
          if (!(error instanceof SilentFingerprintError)) throw error;
          cache.set(i,undefined);
          return;
        }
        // A chord cannot establish the pitch dependence of any one peak.
        if (pitches.size>1) for (const m of result.modes) m.follow=0;
        if (result.modes.length) fp=result;
      }
      cache.set(i,fp);
    }
    return cache.get(i);
  }
  for(const [i,t] of items.entries()) {
    if (!Object.keys(t.initial).some(k=>k.startsWith('fingerprint.'))) continue;
    const existing=t.note?.fingerprint??track.fingerprint;
    let fp=existing;
    if(!fp && allow.has(blend)){
      if (t.note) fp=capture(t.window);
      else for(let j=0;j<observations.length;j++){
        const captured=capture(j);
        if(captured) fp=fp?mergeFingerprints(fp,captured):captured;
      }
    }
    // Before the first capture a locked gain means no correction there.
    if(fp && !existing)fp={...fp,blend:0,modes:fp.modes.map((m,j)=>allow.has('fingerprint.'+j)?m:{...m,db:0})};
    t.print=fp;
    const v=values[i]={...values[i]};
    t.initial={...t.initial};
    for (const id of Object.keys(t.initial)){
      if(!id.startsWith('fingerprint.'))continue;
      const follow=id.startsWith('fingerprint.follow');
      const x=id===blend?fp?.blend:follow?existing?.modes[Number(id.slice('fingerprint.follow'.length))]?.follow:
        fp?.modes[Number(id.slice(12))]?.db;
      if(x===undefined) {delete t.initial[id];delete v[id];}
      else t.initial[id]=v[id]=x;
    }
  }
}

export function printPatch(t:Item,v:Colour):Fingerprint|undefined {
  const fp=t.print;
  if (!fp || !Object.keys(v).some(k=>k.startsWith('fingerprint.') && v[k]!==t.initial[k])) return;
  return {...fp,blend:v['fingerprint.blend']??fp.blend,
    modes:fp.modes.map((m,i)=>({...m,db:v['fingerprint.'+i]??m.db,follow:v['fingerprint.follow'+i]??m.follow}))};
}
