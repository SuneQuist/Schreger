import { audibleTracks, defaultSound, patchId, PPQ, type Patch, type Project, type Track } from '../core/project';
import type { CatalogBank, InstrumentOption } from '../core/catalog';
import { profileFor, type InstrumentProfile } from '../core/instrument-profile';
import { candidatePresets, fitPreset, presetGuard } from '../core/recommend-presets';
import { holdReason, managedFader, type BalanceRow } from '../core/balance-mix';
import { makeEnhancement, type Enhancement } from '../core/enhancement';
import { eligibleNote } from '../core/phrase-decisions';
import { performanceControls } from '../core/performance-controls';
import { inferRole } from '../core/reconstruct-score';
import { trackOwner } from '../core/reconstruction';
import { TempoMap } from '../core/tempo';
import { analyzeBalance, type BalanceDevice } from './balance-analysis';
import { analyzeEnhancement, preservesOriginal, verifiedPreset } from './enhancement';
import { analyzeInstrument, type InstrumentDevice } from './instrument-analysis';
import { recommendOptions } from './recommend-analysis';
import type { BankSource } from './preset-profile';

export type SoundUrls={
  instrument:string;zones:string;check:string;preset?:string;
  analyze:Parameters<typeof analyzeEnhancement>[4];
};
type Device=Omit<InstrumentDevice,'profileBanks'>&BalanceDevice&{profileBanks:readonly BankSource[]};
export interface SoundReview {
  id:string;
  profile?:InstrumentProfile;
  alternative?:{option:InstrumentOption;profile:InstrumentProfile;reason:string;enhancement?:Enhancement};
  enhancement?:Enhancement;
  reasons:string[];
}

// Neither a preset switch nor Enhance can be confined to a few source
// notes. Check the original part again at approval, before baking any edits.
export function wholeSoundAllowed(t:Track):boolean {
  if(presetGuard(t)||t.contour||t.excitation||t.articulation||t.modelling||
     t.autoPerformance?.enabled||t.feel||t.musician||t.sound.repetition.voices!==1||
     t.intelligence?.decisions?.length||t.intelligence?.enabled===false||t.intelligence?.enhancement===false||
     t.sections?.some(s=>s.sound||s.musician)||preservesOriginal(t.instrument))return false;
  const shape=['pitch','tone','attack','release','decay','resonance','softPedal','portamento','glide'] as const;
  const defaults=defaultSound();
  const custom=(lane:Track['automation'])=>lane?.some(point=>shape.some(k=>k===point.parameter&&point.value!==defaults[k]));
  if(shape.some(k=>t.sound[k]!==defaults[k])||custom(t.automation)||t.sections?.some(s=>custom(s.automation)))return false;
  const notes=t.notes.filter(n=>n.velocity>0),controls=performanceControls(t,notes);
  return !!notes.length&&!controls.guarded.size&&notes.every(n=>eligibleNote(n)&&!n.writtenDynamic&&
    (!n.writtenControl||controls.blanket));
}

// The comparison panel can audition variants. For automatic replacement
// require an equivalent label as well as GM program, family and technique.
function identity(p:Patch){
  return p.name.normalize('NFKD').toLowerCase().replace(/\p{M}/gu,'')
    .replace(/[^\p{L}\p{N}]+/gu,' ').trim().replace(/\bfingered\b/g,'finger')
    .replace(/\b(nylon|steel) string guitar\b/g,'$1 guitar');
}
function bankFor(patch:Patch,engine:Device,urls:SoundUrls){
  const bank=engine.profileBanks.find(b=>b.id===(patch.bankId??'generaluser'));
  if(!bank)return;
  const digest=bank.id==='generaluser'?engine.generalDigest:bank.id;
  const live={bank,digest,workerUrl:urls.preset??''};
  const verified=verifiedPreset(bank,patch,live);
  if(verified)return {...live,verified};
}

export async function reviewSound(p:Project,t:Track,ids:ReadonlySet<string>,whole:boolean,
    banks:readonly CatalogBank[],engine:Device,urls:SoundUrls,signal:AbortSignal,
    report:(s:string)=>void):Promise<SoundReview>{
  signal.throwIfAborted();
  const review:SoundReview={id:t.id,reasons:[]};
  const notes=t.notes.filter(n=>n.velocity>0&&ids.has(n.id))
    .sort((a,b)=>a.start-b.start||a.key-b.key);
  if(!notes.length)return review;
  const live=bankFor(t.instrument,engine,urls);
  if(!live){
    review.reasons.push('The current preset could not be verified. Kept its sound.');
    return review;
  }
  let profile=profileFor(t,engine.generalDigest,engine.voiceContext.sampleRate);
  if(!profile){
    try{
      profile=await analyzeInstrument(t,engine,urls.instrument,signal,e=>
        report(t.name+' · '+(e.stage==='cache'?'Checking preset':e.stage+' '+e.done+'/'+e.total)));
    }catch{signal.throwIfAborted();}
  }
  signal.throwIfAborted();
  if(!profile||profile.digest!==live.digest||profile.patch!==patchId(live.verified)){
    review.reasons.push('No reliable preset measurement. Kept the current sound.');
    return review;
  }
  review.profile=profile;
  const fit=fitPreset(t,notes,managedFader(t)?.role??inferRole(t),profile,PPQ);
  review.reasons.push(fit.coverage<.2?'Too few notes match the measured sample regions to change the sound.':
    'Measured preset response for '+Math.round(100*fit.coverage)+'% of the notes in scope.');
  if(!whole||t.notes.some(n=>n.velocity>0&&!ids.has(n.id)))return review;
  if(trackOwner(p,t)||!wholeSoundAllowed(t)||preservesOriginal(live.verified)||
     identity(live.verified)!==identity(t.instrument)){
    review.reasons.push('Kept this instrument’s existing sound and settings.');
    return review;
  }
  if(profile.confidence<.5||fit.coverage<.2)return review;

  const name=identity(live.verified);
  const candidates=candidatePresets(t,banks).filter((o,i)=>{
    if(!i)return true;
    const patch=o.instrument;
    if(!name||patch.program!==t.instrument.program||identity(patch)!==name)return false;
    const alt=bankFor(patch,engine,urls);
    return alt&&identity(alt.verified)===name&&!preservesOriginal(alt.verified);
  });
  if(candidates.length>1){
    try{
      const result=await recommendOptions(p,t,[],banks,engine,urls,signal,report,{current:profile,candidates});
      signal.throwIfAborted();
      if(result.recommended&&!result.pair.identical){
        const winner=result.picks[result.recommended];
        const diff=winner.fit.score-fit.score;
        const detail=Math.abs(winner.fit.attack-fit.attack)>=3?
          'Attack '+Math.round(fit.attack)+' → '+Math.round(winner.fit.attack)+' ms. ':
          'Dynamic range '+fit.dynamics.toFixed(1)+' → '+winner.fit.dynamics.toFixed(1)+' dB. ';
        const reason=detail+'Preset fit improved by '+diff.toFixed(1)+' points. Verified all velocities at each played pitch.';
        review.alternative={option:winner.option,profile:winner.profile,reason};
      }
    }catch{signal.throwIfAborted();}
    if(!review.alternative)review.reasons.push('No verified alternative scored clearly better for this part.');
  }

  // Reuse Enhance's authenticated dry probes. This pass only offers a
  // deterministic, small change in partials or attack. Existing performance
  // actions own repetition, swells, velocity and the physical model.
  const tempo=new TempoMap(p);
  const held=notes.some(n=>tempo.secondsAt(n.start+n.duration)-tempo.secondsAt(n.start)>=.32);
  async function treatment(patch:Patch,measurement:InstrumentProfile){
    const bank=bankFor(patch,engine,urls);
    if(!bank||bank.digest!==measurement.digest||measurement.patch!==patchId(bank.verified))return;
    try{
      report('Checking the tone of '+bank.verified.name+' · '+bank.bank.name);
      const measured=await analyzeEnhancement([bank.bank],bank.verified,signal,report,urls.analyze,bank);
      signal.throwIfAborted();
      if(measured.confidence<.5)return;
      const contour=Object.fromEntries(Object.entries(measured.contour).filter(([k])=>held||k==='impactTrim'));
      if(!Object.keys(contour).length)return;
      const goals=[];
      if(contour.impactTrim)goals.push('a clearer attack');
      if(Object.keys(contour).some(key=>key.startsWith('arc')))goals.push('gentle harmonic decay');
      if(contour.brillianceLate||contour.sheenLate)goals.push('softer sustained treble');
      return makeEnhancement({...measured,summary:'Suggested '+goals.join(' and ')+'.',contour,variation:0});
    }catch{
      signal.throwIfAborted();
      review.reasons.push('Could not measure the tone of '+bank.verified.name+'. Kept its samples unchanged.');
    }
  }
  const current=await treatment(t.instrument,profile);
  if(current)review.enhancement=current;
  if(review.alternative){
    const change=await treatment(review.alternative.option.instrument,review.alternative.profile);
    if(change)review.alternative.enhancement=change;
  }
  signal.throwIfAborted();
  return review;
}

// Use the proposed performances, but keep the caller's holds from the
// original score. Already approved faders and automation are never replaced.
// Held parts remain audible reference stems for the mix and peak checks.
export async function reviewBalance(p:Project,engine:BalanceDevice,hold:ReadonlySet<string>,
    signal:AbortSignal,report:(s:string)=>void):Promise<BalanceRow[]>{
  signal.throwIfAborted();
  const tracks=audibleTracks(p).filter(t=>t.notes.some(n=>n.velocity>0));
  if(tracks.length<2)return [];
  const locked=new Set(hold);
  for(const t of tracks){
    if(t.balance||trackOwner(p,t)||t.automation?.length||t.sections?.some(s=>s.automation?.length)||
       t.reconstruction?.notes.length||t.intelligence?.decisions?.length||
       t.notes.some(n=>n.protected||n.autoHold||n.autoKept||n.writtenDynamic||n.rebuilt?.edited))locked.add(t.id);
  }
  const opts={hold:locked,seconds:4};
  if(tracks.every(t=>holdReason(t,opts)))return [];
  const result=await analyzeBalance(p,engine,signal,report,opts);
  signal.throwIfAborted();
  return result.rows.filter(row=>!row.locked&&row.to!==row.from);
}
