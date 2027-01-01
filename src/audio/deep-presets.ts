import { patchId, type Patch, type Project } from '../core/project';
import { matchReference, presetMeter as scorer, presetEntry as entry, applyMatch, type MatchResult, type MatchOptions, type Example } from './match-reference';
import { effectiveWeights } from './match-policy';
import { defaultPriorities } from './match-objectives';
import { strikeDecision } from './attack-fit';
import { presetAllowed, withPreset, type PresetAdvice } from './preset-selection';
import { balancePenalty } from './preset-attack';
import { onRenderGrid } from './match-wave';
import type { Clip } from './reference';

export type PresetSeed={patch:Patch;bank:string;score:number;clips:Clip[]};
type Run={patch:Patch;bank:string;score?:number;raw:number;correlation:number;trials:number;
  limit:number;earlyStop?:number;reallocated?:number;rejected:number;eligible:number;best?:number;bestCorrelation?:number;selectedTrial?:number};
export type PresetSummary={
  original:Patch;selected:Patch;bank:string;budget:number;screened:number;warnings:string[];runs:Run[];
  waveformProtection:boolean;verificationRenders:number;
  firstPreviewTrial?:number;interim?:boolean;pendingChecks?:number;
  profiles?:{cached:number;rendered:number};
  screening?:PresetAdvice;
};
const mean=(a:number[])=>a.reduce((x,y)=>x+y,0)/Math.max(1,a.length);
type Evidence=Pick<ReturnType<typeof scorer>['baseline'],'scored'|'wave'|'motion'|'spectrum'|'target'>;
const signed=(rows:Evidence[])=>mean(rows.filter(r=>r.scored).map(r=>r.wave!.correlation));

export function transferRisk(after:number[],before:number[]) {
  if(after.length<2||after.length!==before.length)return 0;
  const losses=after.map((x,i)=>Math.max(0,x-before[i]-.002));
  return .2*Math.max(...losses)+.3*mean(losses);
}

export function trainingExamples(o:MatchOptions):Example[]{
  const {session,before,reference,seconds}=o;
  return [{session,before,reference,seconds,label:'Main reference'},...(o.examples??[]).filter(e=>!e.validation)];
}
export function presetSession(project:Project,p:Patch){
  return {...project,tracks:[withPreset(project.tracks[0],p)]};
}

// Preserve real alignment, including polarity. A quieter spectrum, a change
// of sign alone or an improved validation take cannot justify a replacement.
export function protectsWaveform(before:number[],after:number[]){
  if(!before.length||before.length!==after.length)return false;
  const ok=(x:number,y:number)=>Number.isFinite(y)&&y+1e-7>=x;
  return ok(before[0],after[0])&&ok(Math.abs(before[0]),Math.abs(after[0]))&&
    ok(mean(before),mean(after))&&ok(mean(before.map(Math.abs)),mean(after.map(Math.abs)));
}

type ScanInfo={
  screened:number;warnings:string[];verificationRenders:number;advice?:PresetAdvice;profiles?:PresetSummary['profiles'];references?:Clip[];
};
export async function comparePresetBranches(o:MatchOptions,seeds:PresetSeed[],info:ScanInfo,
  deferred?:()=>Promise<{seeds:PresetSeed[];info:ScanInfo}>):Promise<MatchResult>{
  if(o.depth!=='deep'||o.scope!=='instrument'||o.modelOnly||o.live||
    !['balanced','closest'].includes(o.strategy??'balanced'))throw Error('Use Deep, whole instrument and a direct recording to compare presets.');
  o.signal.throwIfAborted();
  const source=o.original??o.session.tracks[0],original=source.instrument;
  const analysis=(e:Example)=>({...e,reference:onRenderGrid(e.reference,e.before.rate)});
  const originals=trainingExamples(o);
  const train=originals.map((e,i)=>info.references?.[i]?{...e,reference:info.references[i]}:analysis(e));
  const validation=(o.examples??[]).filter(e=>e.validation);
  if(train.some(e=>e.session.tracks[0].notes.filter(n=>n.velocity>0).length!==1))
    throw Error('Choose a single strike in each training example.');
  const weights=effectiveWeights(o.priorities??defaultPriorities,false,1);
  const protect=weights.waveform>0;
  const meters=train.map(e=>scorer(e,true,weights,false,false,o.eventAware,undefined,o.auditory));
  const bases=meters.map(m=>m.baseline);
  const anchors=train.map(t=>t.before);
  const budget=Number.isFinite(o.maxTrials)?Math.min(300,Math.max(1,Math.floor(o.maxTrials!))):120;
  const originalId=patchId(original);
  const baseSeed=seeds.find(s=>patchId(s.patch)===originalId);
  const warnings=[...info.warnings];
  const unique=new Set([originalId]);
  const measure=(s:{patch:Patch;bank:string;score?:number;clips:Clip[]},current=false)=>{
    const measured=current?bases:s.clips.map((clip,j)=>meters[j].measure(clip));
    const raw=mean(measured.filter(x=>x.scored).map(x=>x.error));
    const run:Run={patch:s.patch,bank:s.bank,score:s.score,raw,correlation:signed(measured),
      trials:0,limit:0,rejected:0,eligible:0};
    return {...s,run};
  };
  const all=[measure({patch:original,bank:baseSeed?.bank??'Current library',score:baseSeed?.score,clips:anchors},true)];
  function append(items:PresetSeed[]){
    for(const s of items){
      const id=patchId(s.patch);
      if(id===originalId){all[0].run.bank=s.bank;all[0].run.score=s.score;}
      if(unique.has(id)||!presetAllowed(source,s.patch,'all')||s.clips.length!==train.length)continue;
      unique.add(id);
      all.push(measure(s));
    }
  }
  append(seeds);
  // Keep the incumbent, the best alternative on timbre and another on the
  // frozen Deep meter. Split a single trial budget, never one per library.
  // Reserve one slot for the best *different* verified waveform. The
  // incumbent and a physical layer can mask duplicate sample addresses.
  const rivals=()=>{
    const [first,...rest]=all.slice(1);
    if(!first)return [];
    const same=(a:Clip[],b:Clip[])=>a.every((x,j)=>x===b[j]||(
      x.rate===b[j].rate&&x.left.length===b[j].left.length&&
      x.left.every((v,k)=>v===b[j].left[k]&&x.right[k]===b[j].right[k])));
    const ordered=rest.sort((a,b)=>a.run.raw-b.run.raw);
    const second=ordered.find(s=>!same(s.clips,first.clips)&&!same(s.clips,anchors))??ordered[0];
    return second?[first,second]:[first];
  };
  const choices=[all[0],...rivals()].slice(0,budget);
  const lead=choices.slice().sort((a,b)=>a.run.raw-b.run.raw)[0];
  // Give short branches enough room to audition contact and sustain
  // together. At larger limits the best initial meter still gets more.
  const share=Math.max(1,Math.floor(budget/(choices.length+1)),
    Math.min(8,Math.floor(budget/choices.length)));
  for(const s of choices)s.run.limit=s===lead?budget-share*(choices.length-1):share;
  // Fit the loaded voice immediately. Keep enough trials in reserve for
  // two challengers even when every independent finishing pass is useful.
  const pending=!!deferred&&budget>=24&&!seeds.length;
  if(pending)choices[0].run.limit=Math.max(8,Math.floor(budget/3));
  let trials=0,renders=info.verificationRenders,coordinated=0,rejected=0;
  type Ranked={candidate:MatchResult;run:Run;rank:number;direct?:Ranked};
  const winners:Ranked[]=[];
  let base!:MatchResult;
  const wave=(items:Evidence[])=>items.filter(x=>x.scored).map(x=>x.wave!.correlation);
  const referenceWave=wave(bases);
  const penalty=balancePenalty(bases,weights);
  // Snapshot the original training evidence and branch counters now. The
  // next trial can change the leader, render totals or even allocations.
  // Never publish the alternate preset as its own comparison baseline.
  let firstPreviewTrial:number|undefined,previewRank=Infinity;
  function present(candidate:MatchResult,run:Run,interim:boolean){
    const changed=patchId(run.patch)!==originalId;
    const result:MatchResult={...candidate,trials:trials+(interim?candidate.trials:0),alternatives:[],initialError:base.initialError,
      waveBefore:base.waveBefore,initialComponents:base.initialComponents,initialTone:base.initialTone,
      patch:changed?{...candidate.patch,preset:{from:originalId,to:run.patch}}:candidate.patch,
      rows:changed?[{name:original.name+' → '+run.patch.name+' · '+run.bank,changes:[]},...candidate.rows]:candidate.rows,
      auditions:candidate.auditions!.map((a,i)=>({...a,reference:originals[i].reference,before:anchors[i]}))};
    const d=candidate.diagnostics!;
    result.diagnostics={...d,algorithm:d.algorithm+' · preset comparison',before:base.diagnostics!.before,
      initialCost:base.diagnostics!.initialCost,
      coordinated:coordinated+(interim?d.coordinated:0),onsetRejected:rejected+(interim?d.onsetRejected:0),
      renders:renders+(interim?d.renders:0),
      examples:d.examples.map((e,i)=>({...e,before:base.diagnostics!.examples[i].before,phaseBefore:bases[i].phases})),
      presetSearch:{original,selected:run.patch,bank:run.bank,budget,screened:info.screened,warnings:[...warnings],
        firstPreviewTrial,profiles:info.profiles,screening:info.advice,...(interim?{interim:true,pendingChecks:validation.length}:{}),
        runs:[...choices,...all.filter(s=>!choices.includes(s))].map(s=>({...s.run})),
        waveformProtection:protect,verificationRenders:info.verificationRenders}};
    return result;
  }

  for(const seed of choices){
    o.signal.throwIfAborted();
    const {patch,run}=seed;
    const current=patchId(patch)===originalId;
    const session=(e:Example,i:number)=>({...e,session:presetSession(e.session,patch),before:seed.clips[i]});
    const [main,...examples]=train.map(session);
    let finalist:Ranked|undefined;
    const observe=(candidate:MatchResult)=>{
      const d=candidate.diagnostics!;
      if(current&&!candidate.trials){base=candidate;return;}
      const scores=d.examples.map(e=>e.after);
      if(scores.some((s,i)=>s.silent||!Number.isFinite(s.error)||
        (o.guard&&s.components!.balance>bases[i].components!.balance+.002)||
        (bases[i].weights.contactWave>0&&strikeDecision(bases[i].motion,s.motion)!=='protected'))||
        (protect&&!protectsWaveform(referenceWave,wave(scores)))){
        run.rejected++;return;
      }
      if(!(d.after<base.diagnostics!.before-.00008 && candidate.error<base.initialError-.00008))return;
      run.eligible++;
      // Both the unmodified and penalized Deep scores must improve
      // before combining them with signed alignment. At the default 50,
      // gaining 0.1 correlation can offset 2.5 cost points on a 100-point scale.
      const correlation=signed(scores);
      // Penalise regressions on individual training takes even when a
      // dominant example masks them in the mean. Marginal changes rarely
      // justify switching a whole track to a different source.
      const risk=o.auditory?transferRisk(scores.map(s=>s.error),bases.map(b=>b.error)):0;
      const change=o.auditory&&!current&&o.strategy!=='closest'?.0015:0;
      const rank=candidate.error+(weights.waveform/100)*.5*(1-correlation)+penalty(scores)+risk+change;
      if((change||risk)&&rank>=base.initialError+(weights.waveform/100)*.5*(1-signed(bases))+penalty(bases))return;
      if(finalist&&rank>=finalist.rank)return;
      // Keep the selected preset's ungated finalist for immediate A/B
      // listening when the rise changes its attack. Validation is still
      // deferred until the winner is final.
      const rise=d.settings.some(s=>s.to['contour.sampleRise']&&!s.from['contour.sampleRise']);
      const direct=rise?(finalist?.direct??finalist):undefined;
      finalist={candidate,run,rank,direct};
      run.best=d.after;run.bestCorrelation=correlation;run.selectedTrial=candidate.trials;
      if(rank<previewRank){
        previewRank=rank;
        firstPreviewTrial??=trials+candidate.trials;
        o.onImprovement?.(present(candidate,run,true));
        o.signal.throwIfAborted();
      }
      return true;
    };
    // Stop only prolonged exploration on a challenger, after seeing
    // both contact and harmonic probes. Keep native finishing passes:
    // a weak dry preset may still recover its signed attack or decay.
    const incumbent=winners.reduce<Ranked|undefined>((best,r)=>!best||r.rank<best.rank?r:best,undefined);
    const minimum=Math.min(24,Math.max(12,Math.ceil(run.limit/4)));
    const stop=()=>{
      if(run.earlyStop)return true;
      if(!incumbent||current||run.limit<minimum+8||run.trials<minimum)return false;
      const behind=!finalist||finalist.rank>incumbent.rank+Math.max(.015,.05*incumbent.rank);
      if(!behind || (run.eligible>0 && run.rejected<.75*run.trials))return false;
      run.earlyStop=run.trials;
      return true;
    };
    // A final measured proposal may consume one unused trial from a
    // completed branch or one from a later branch with room to spare.
    // Preserve the total cap and the exploration that produced the parent.
    const claim=choices.length===1&&!pending?undefined:()=>{
      if(pending&&current){
        if(run.limit>=budget-12)return false;
        run.limit++;
        return true;
      }
      const index=choices.indexOf(seed);
      const donor=choices.slice(0,index).find(c=>c.run.trials<c.run.limit)??
        choices.slice(index+1).reverse().find(c=>c.run.limit>6);
      if(!donor)return false;
      donor.run.limit--;
      run.limit++;
      return true;
    };
    const fit=await matchReference({...o,...main,examples,original:withPreset(source,patch),
      maxTrials:run.limit,presetPass:{anchors,observe,claim,stop},onImprovement:undefined,
      onTrial:r=>o.onTrial?.({...r,trial:r.trial+trials,parent:r.parent?r.parent+trials:0,branch:patch.name+' · '+r.branch}),
      onAccepted:(n,b)=>o.onAccepted?.(n+trials,patch.name+' · '+b),
      render:(project,n,_max,label,seconds)=>{
        run.trials=n;
        return o.render(project,n+trials,budget,patch.name+' · '+label,seconds);
      }});
    run.trials=fit.trials;
    trials+=fit.trials;renders+=fit.diagnostics!.renders;
    coordinated+=fit.diagnostics!.coordinated;rejected+=fit.diagnostics!.onsetRejected;
    if(finalist)winners.push(finalist);

    if(current&&pending){
      // No speculative renders. Verification is serialized with the actual
      // voice auditions. In particular a preview can cancel a costly scan.
      o.signal.throwIfAborted();
      const verified=await deferred!();
      o.signal.throwIfAborted();
      info=verified.info;
      warnings.push(...info.warnings);
      renders+=info.verificationRenders;
      append(verified.seeds);
      const others=rivals();
      run.limit=run.trials;
      const left=budget-trials;
      const best=others.slice().sort((a,b)=>a.run.raw-b.run.raw)[0];
      // Preserve a full seven-probe hybrid pass on the stronger rival.
      const weak=Math.max(5,Math.min(left-7,Math.floor(left/2)));
      for(const alt of others)alt.run.limit=alt===best?left-(others.length-1)*weak:weak;
      choices.push(...others);
    }

    // Reinvest only released trials in one distinct verified alternative.
    // Prefer a different waveform strength when that is an active priority.
    // Use observed scores, never a bank name or a hard-coded program.
    if(seed===choices.at(-1)&&choices.length===3&&choices.some(c=>c.run.earlyStop)){
      const donors=choices.filter(c=>c.run.earlyStop&&c.run.trials<c.run.limit);
      const spare=donors.reduce((n,c)=>n+c.run.limit-c.run.trials,0);
      const merit=(r:Run)=>r.raw+.005*weights.waveform*(1-r.correlation);
      const extra=all.filter(c=>!choices.includes(c)).sort((a,b)=>merit(a.run)-merit(b.run))[0];
      if(extra&&spare>=8){
        const assigned=Math.min(12,spare);
        let remaining=assigned;
        for(const c of donors){
          const take=Math.min(remaining,c.run.limit-c.run.trials);
          c.run.limit-=take;
          remaining-=take;
        }
        extra.run.limit=extra.run.reallocated=assigned;
        choices.push(extra);
      }
    }
  }
  o.signal.throwIfAborted();
  winners.sort((a,b)=>a.rank-b.rank);
  if(!winners.length)winners.push({candidate:base,run:all[0].run,rank:base.initialError});
  const direct=winners[0].direct;
  if(direct)winners.splice(1,0,direct);
  // Two patches may point at exactly the same samples. Never spend
  // check-only renders or listening slots on identical training audio.
  const sameAudio=(a:MatchResult,b:MatchResult)=>a.auditions!.every(({after:x},i)=>{
    const y=b.auditions![i].after;
    return x===y||(x.rate===y.rate&&x.left.length===y.left.length&&
      x.left.every((v,j)=>v===y.left[j]&&x.right[j]===y.right[j]));
  });
  const distinct=winners.filter((x,i)=>!winners.slice(0,i).some(y=>sameAudio(x.candidate,y.candidate)));
  const held=validation.map(e=>scorer(analysis(e),true,weights,false,false,o.eventAware,undefined,o.auditory));
  const completed:MatchResult[]=[];
  for(const {candidate,run} of distinct){
    const result=present(candidate,run,false);
    // Do this only after selection. No check-only sound participates in
    // shortlisting, fitting, phase proposals, guards or candidate ranking.
    for(const [index,job]of held.entries()){
      o.signal.throwIfAborted();
      const e=job.example;
      let clip=e.before;
      if(result.rows.length){
        renders++;
        const edited=applyMatch(e.session.tracks[0],result.patch);
        clip=await o.render({...e.session,tracks:[edited]},trials,budget,'Checking '+e.label,e.seconds);
        o.signal.throwIfAborted();
      }
      result.auditions!.push({reference:validation[index].reference,before:e.before,after:clip});
      result.diagnostics!.examples.push(entry(e.label,true,job.baseline,job.measure(clip)));
    }
    completed.push(result);
  }
  for(const result of completed)result.diagnostics!.renders=renders;
  const [winner,...others]=completed;
  winner.alternatives=others.map((result,i)=>({
    label:distinct[i+1]===direct?'Before sample rise':result.diagnostics!.presetSearch!.selected.name,result
  }));
  return winner;
}
