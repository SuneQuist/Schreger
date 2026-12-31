import { readRecovery, recoveryAt, type PlayedStroke, type Recovery } from './layer-recovery';
import { patchId, type Note, type Track } from './project';
import type { Contour } from './contour';

export type Character='faithful'|'natural'|'cinematic';
export type Enhancement={
  patch:string;digest:string;summary:string;
  enabled:boolean;amount:number;character:Character;
  contour:Contour;variation:number;recovery?:Recovery;response?:'swell'|'pluck';
};

// A deliberately small set of zero-centred dB controls, shared by live and
// offline voices. Never deserialize executable analysis, samples or filters.
const keys=['impactTrim','arcBody2','arcEnd2','arcEnd3','arcEnd4','brillianceLate','sheenLate'];
const valid=(x:unknown,max:number):x is number=>typeof x==='number'&&Number.isFinite(x)&&x>=0&&x<=max;

export function readEnhancement(raw:unknown):Enhancement{
  const x=raw as Enhancement;
  if(!x||typeof x!=='object'||typeof x.patch!=='string'||
    !/^(generaluser|[a-f0-9]{64}):0:\d{1,3}:\d{1,3}:\d{1,3}$/.test(x.patch)||
    typeof x.digest!=='string'||!/^[a-f0-9]{64}$/.test(x.digest)||
    (!x.patch.startsWith('generaluser:')&&!x.patch.startsWith(x.digest+':'))||
    typeof x.enabled!=='boolean'||!valid(x.amount,100)||!valid(x.variation,1)||
    !['faithful','natural','cinematic'].includes(x.character)||
    !x.contour||typeof x.contour!=='object'||Array.isArray(x.contour)||
    (x.response!==undefined&&x.response!=='swell'&&x.response!=='pluck')||
    typeof x.summary!=='string'||x.summary.length>600)throw Error('Invalid preset enhancement.');
  const contour:Contour={};
  for(const [key,value] of Object.entries(x.contour)){
    if(!keys.includes(key)||!Number.isFinite(value)||Math.abs(value)>1.2)throw Error('Invalid enhancement amount.');
    if(value)contour[key]=value;
  }
  const {patch,digest,summary,enabled,amount,character,variation}=x;
  return {patch,digest,summary,enabled,amount,character,variation,contour,...(x.response&&{response:x.response}),...(x.recovery!==undefined&&{recovery:readRecovery(x.recovery)})};
}

export function makeEnhancement(profile:Pick<Enhancement,'patch'|'digest'|'summary'|'contour'|'variation'|'recovery'|'response'> & {metrics?:Record<string,number>},
  amount=65,character:Character='natural',locked:readonly string[]=[]):Enhancement {
  const available=(key:string)=>!locked.includes('panel:Shaping')&&!locked.includes('contour.'+key);
  const contour=Object.fromEntries(Object.entries(profile.contour).filter(([k])=>available(k)));
  const permitted=!locked.some(k=>k.startsWith('panel:')||k.startsWith('contour.')||k.startsWith('sound.')||k.includes('blend'));
  // Existing projects have no response field and retain their original
  // transfer curve. Long attacks need variation beyond the first 13 ms.
  // A bypass switch can restore a verified fit without running a new
  // analysis. Preserve its response, including the legacy absence of one.
  const response=available('impactTrim')?
    (profile.variation&&profile.metrics?(profile.metrics.attackMs>=35?'swell':'pluck'):profile.response):undefined;
  const lockedBody=!available('arcBody2')||!available('arcEnd3');
  return readEnhancement({...profile,amount,character,enabled:true,contour,recovery:permitted?profile.recovery:undefined,
    response:response==='swell'&&lockedBody?undefined:response,
    variation:available('impactTrim')?profile.variation:0});
}

// The engine supplies the digest of its bundled bank. Imported patches are
// already identified by content. A standalone planner can use the saved
// settings without opening or reading a sound bank.
export function enhancementFor(track:Track,note?:Note,gesture?:Contour,effort=0,bundledDigest?:string,stroke?:PlayedStroke,key=note?.key??0,velocity=note?.velocity??0):Contour|undefined{
  const e=track.enhancement,bank=track.instrument.bankId;
  if(!e?.enabled||!e.amount||note?.protected||track.instrument.isDrum||
    e.patch!==patchId(track.instrument)||e.digest!==(!bank||bank==='generaluser'?(bundledDigest??e.digest):bank))return;
  const scale=e.amount/100*(e.character==='faithful'?.5:e.character==='cinematic'?1.25:1);
  const out:Contour={};
  const variation=!track.feel?.attack&&!track.variation?.alternate&&Number.isFinite(effort)
    ? Math.max(-1,Math.min(1,effort)):0;
  for(const k of keys){
    // Retain every user-authored value, including per-gesture changes and
    // individual note offsets. A later manual adjustment always takes over.
    if(track.contour?.[k]!=null||note?.contour?.[k]!=null||gesture?.[k]!=null)continue;
    let touch=0;
    if(e.response==='swell'){
      if(k==='arcBody2')touch=variation*Math.sqrt(e.variation)*1.25;
      if(k==='arcEnd3')touch=-variation*e.variation*(e.character==='cinematic'?1.5:.85);
    }else if(k==='impactTrim'){
      touch=variation*(e.response==='pluck'?.82*Math.sqrt(e.variation):.45*e.variation);
    }
    const gain=scale*((e.contour[k]??0)+touch);
    if(Math.abs(gain)>.00001)out[k]=gain;
  }
  if(e.recovery&&!gesture){
    const pair=recoveryAt(e.recovery,track,note,stroke,key,velocity);
    if(pair){
      const amount=e.amount/100;
      if('h' in pair && pair.h){
        const scale=amount*(e.character==='faithful'?.55:e.character==='natural'?1:1.12);
        const gain=Math.min(1,scale);
        if(pair.body||pair.tail||pair.mix||pair.sustainMix||pair.h.some(Boolean)||pair.end.some(Boolean)){
          out.autoMotion=1;out.autoStart=pair.start;
          if(pair.neutral&&pair.end[pair.neutral-2]>0)out.autoNeutral=pair.neutral;
          out.autoMix=pair.mix*gain;out.autoSustainMix=pair.sustainMix*gain;
          out.autoBody=pair.body*gain;out.autoTail=pair.tail*gain;
          out.autoTrim=pair.trim*gain;
          for(let i=0;i<3;i++){
            out['autoH'+(i+2)]=pair.h[i]*gain;
            out['autoEnd'+(i+2)]=pair.end[i]*gain;
          }
        }
        return Object.keys(out).length?out:undefined;
      }
      // Faithful favors the original balance. Cinematic holds the measured
      // sustain longer, but never invents tail energy on a clear register.
      out.autoBody=pair.body*amount*(e.character==='faithful'?.55:.95);
      out.autoTail=pair.tail*amount*(e.character==='faithful'?.4:e.character==='natural'?.75:1);
      if(!out.autoBody&&!out.autoTail){delete out.autoBody;delete out.autoTail;}
    }
  }
  return Object.keys(out).length?out:undefined;
}
