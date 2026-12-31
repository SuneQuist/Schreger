const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),id));
const {gm,createProject,makeTrack,makeNote,parseProject,patchId}=load('core/project');
const {presetPhasePlans}=load('audio/preset-phase');
const {comparePresetBranches,protectsWaveform}=load('audio/deep-presets');
const {applyMatch,matchReference}=load('audio/match-reference');
const {matchFields}=load('audio/match-fields');
const {ContourVoice}=load('audio/contour-voice');
const {compareWave}=load('audio/match-wave');
const {exportMidi}=load('export/midi'),{parseMidi}=load('core/import/midi');
const {exportMusicXml}=load('export/musicxml'),{parseMusicXml}=load('core/import/musicxml');
global.DOMParser=require('@xmldom/xmldom').DOMParser;

function strike(key=48,rate=16000,amount=.27){
  const hz=440*2**((key-69)/12);
  const x=Float32Array.from({length:Math.round(.18*rate)},(_,i)=>{
    const t=i/rate,w=2*Math.PI*hz*t;
    return .35*Math.min(1,180*t)*Math.exp(-4*t)*(Math.sin(w)+amount*Math.cos(2*w)+.38*Math.sin(3*w));
  });
  return {left:x,right:x,rate};
}
function colour(played,key,settings){
  const voice=new ContourVoice(played.rate,key,settings);
  const x=played.left.map(v=>voice.process(v));
  return {left:x,right:x,rate:played.rate};
}
test('preset phase fitting can recover moving partials across pitches and rates from actual voice output',()=>{
  const keys=['phase','settle','gain','tail'].flatMap(k=>[1,2,3].map(h=>'contour.'+k+h));
  for(const [key,rate] of [[41,16000],[55,44100],[63,48000]]){
    const played=strike(key,rate,.65),target=colour(played,key,{phase2:75,settle2:-58,gain3:-5,tail3:4});
    const plans=presetPhasePlans([{target,played,key}],new Set(keys));
    const improvement=Math.max(...plans.map(p=>compareWave(target,colour(played,key,p)).correlation))-compareWave(target,played).correlation;
    assert.ok(improvement>.005,String(improvement));
  }
});
test('phase proposals require evidence, ignore missing partials and stay finite with silent channels',()=>{
  const played=strike(55),target=strike(55,44100);
  const open=new Set(['contour.phase2','contour.gain2']);
  const silence={...played,left:played.left.map(()=>0),right:played.left.map(()=>0)};
  assert.deepEqual(presetPhasePlans([{target,played:silence,key:55}],open),[]);
  assert.deepEqual(presetPhasePlans([{target,played,key:55}],new Set()),[]);
  assert.deepEqual(presetPhasePlans([{target,played,key:0}],open),[]);
  const plans=presetPhasePlans([{target,played:{...played,right:silence.right},key:55}],open);
  assert(plans.length>0&&plans.every(p=>Object.values(p).every(Number.isFinite)));
});
test('signed and magnitude guard checks both the primary and training mean',()=>{
  assert.equal(protectsWaveform([.52],[-.89]),false);
  assert.equal(protectsWaveform([-.78],[.4]),false);
  assert.equal(protectsWaveform([.59,.78],[.6,.6]),false);
  assert.equal(protectsWaveform([.52,.1],[.5,.9]),false);
  assert.equal(protectsWaveform([.52],[NaN]),false);
  assert.equal(protectsWaveform([.4,-.54],[.45,.64]),true);
});
const initial=gm(33,'Finger Bass'),picked={...gm(34,'Pick Bass'),bankId:'b'.repeat(64)};
const meta={screened:9,warnings:[],verificationRenders:1};
function fixture(){
  const session=createProject(),t=makeTrack(initial);
  t.notes=[makeNote(48,0,500,91)];
  session.tracks=[t];
  const before=strike(48,16000,.01),reference=strike(48,16000,.81);
  const seed={patch:picked,bank:'Test library',score:2,clips:[reference]};
  const locked=matchFields(t,'deep','instrument').map(f=>f.id).filter(k=>k!=='contour.phase2');
  const o={session,scope:'instrument',depth:'deep',before,reference,seconds:.18,locked,maxTrials:12,
    signal:new AbortController().signal,render:async project=>project.tracks[0].instrument.program===34?reference:before};
  return {o,t,seed,before,reference};
}
test('a bare preset win is a real patch, remains undoable and reloads in embedded MIDI and MusicXML',async()=>{
  const {o,t,seed,before,reference}=fixture();
  const original=JSON.stringify(o.session);
  const result=await comparePresetBranches(o,[seed],meta);
  assert.equal(result.rows.length,1);
  assert.equal(result.patch.instrument,undefined);
  assert.equal(result.patch.preset.from,patchId(initial));
  assert.equal(result.auditions[0].before,before);
  assert.equal(result.clip,reference);
  assert.equal(result.waveAfter.correlation,1);
  assert.equal(result.diagnostics.examples[0].before.wave.correlation,result.waveBefore.correlation);
  assert(result.initialError>result.error&&result.error<.00001);
  assert(result.trials<=12);
  assert(!JSON.stringify(result.diagnostics).includes('"left"'));
  const changed=applyMatch(t,result.patch);
  assert.deepEqual(changed.notes,t.notes);
  assert.equal(patchId(changed.instrument),patchId(picked));
  assert.throws(()=>applyMatch(changed,result.patch),/preset has changed/);
  const project={...o.session,tracks:[changed]};
  for(const parsed of [parseMidi(exportMidi(project,true,false)),parseMusicXml(exportMusicXml(project,true))]){
    const reopened=parseProject(JSON.stringify(parsed.embeddedProject));
    assert.equal(patchId(reopened.tracks[0].instrument),patchId(picked));
  }
  assert.equal(JSON.stringify(o.session),original);
});
test('check-only audio cannot change a choice or enter phase proposals, and a check gets the selected preset',async()=>{
  const {o,seed,before,reference}=fixture();
  const training={...o,label:'Second'};
  const checks=[];
  o.render=async (project,index,max,label)=>{
    if(label.startsWith('Checking'))checks.push(project.tracks[0].instrument.program);
    return project.tracks[0].instrument.program===34?reference:before;
  };
  seed.clips.push(reference);
  const run=clip=>comparePresetBranches({...o,examples:[training,{...training,reference:clip,label:'Unseen',validation:true}]},[seed],meta);
  const a=await run(before),b=await run(reference);
  assert.deepEqual(a.diagnostics.presetSearch,b.diagnostics.presetSearch);
  assert.notEqual(a.diagnostics.examples[2].after.error,b.diagnostics.examples[2].after.error);
  assert.deepEqual(checks,[34,34]);
  assert.deepEqual(a.diagnostics.examples.map(e=>e.validation),[false,false,true]);
  assert.equal(a.auditions[2].after,reference);
});
test('shared cap, inactive modes, protected layers, locks, no-gain fallback and cancellation',async()=>{
  const {o,seed,before,t}=fixture();
  for(const override of [{scope:'notes'},{modelOnly:true},{strategy:'preserve'},{live:true},{depth:'quick'}])
    await assert.rejects(comparePresetBranches({...o,...override},[seed],meta));
  const result=await comparePresetBranches({...o,maxTrials:3,render:async()=>before},[{...seed,clips:[before]}],meta);
  assert(!result.rows.length&&!result.patch.preset);
  assert.equal(result.clip,before);
  assert(result.trials<=3);
  assert.deepEqual(result.diagnostics.locked,o.locked);
  const blocked=await comparePresetBranches({...o,original:{...t,variation:{alternate:gm(37,'Pop Bass')}}},[seed],meta);
  assert(!blocked.patch.preset);
  const controller=new AbortController();
  const pending=comparePresetBranches({...o,signal:controller.signal,render:async()=>{controller.abort();return before}},[seed],meta);
  await assert.rejects(pending,{name:'AbortError'});
});
test('zero waveform priority disables signed protection and phase proposals while preserving other objectives',async()=>{
  const {o,seed}=fixture();
  const names=[];
  const fit=await comparePresetBranches({...o,locked:[],priorities:{waveform:0},onTrial:t=>names.push(t.name)},[seed],meta);
  assert.equal(fit.diagnostics.presetSearch.waveformProtection,false);
  assert.ok(names.length>0&&!names.includes('Preset harmonic alignment'));
  assert.equal(patchId(fit.patch.preset.to),patchId(picked));
  assert.ok(fit.diagnostics.before>fit.diagnostics.after);
});

const {onRenderGrid}=load('audio/match-wave');
const {spectralGap,shelfMove,contactPlan,contactLoss}=load('audio/preset-attack');
test('analysis grid converts only the copy, handles stereo and retains duration in both directions',()=>{
  const a=strike(55,44100);
  a.right=a.left.map(x=>-x);
  const old=a.left.slice();
  assert.equal(onRenderGrid(a,44100),a);
  const b=onRenderGrid(a,48000);
  assert.equal(b.left.length,8640);
  assert.deepEqual(b.right,b.left.map(x=>-x));
  assert.deepEqual(a.left,old);
  assert(compareWave(a,onRenderGrid(b,44100)).correlation>.999);
  assert.throws(()=>onRenderGrid(a,0),/rate/);
});
test('joint Deep retains fixed and three onset readings across file rates for training and held takes',async()=>{
  const {o}=fixture();
  const before=strike(48,48000,.01),reference=strike(48,44100,.81);
  const held=strike(48,32000,.31);
  const fit=await comparePresetBranches({...o,before,reference,maxTrials:3,render:async()=>before,
    examples:[{...o,before,reference:held,validation:true,label:'Other rate'}]},[],meta);
  for(const entry of fit.diagnostics.examples){
    for(const {motion} of [entry.before,entry.after]){
      assert.equal(motion.rate,48000);
      assert(Number.isFinite(motion.fixed.full));
      assert.deepEqual(motion.onsets.map(g=>g.percent),[1,5,10]);
      assert(Number.isFinite(contactLoss(motion)));
    }
  }
  assert.equal(fit.auditions[0].reference,reference);
  assert.equal(fit.auditions[1].reference,held);
});
test('brightness proposal is bounded, reversible and disabled for missing or incomparable bands',()=>{
  const p=(centroidHz,x,upperHz=16000)=>({power:1,upperHz,centroidHz,shares:[0,1-x,0,0,x]});
  const dark=p(420,.02),bright=p(2700,.58);
  const up={target:[bright],spectrum:[dark]},down={target:[dark],spectrum:[bright]};
  assert(spectralGap(up).loss>0);
  assert(shelfMove([up]).ring>0&&shelfMove([up]).ring<=11);
  assert.equal(shelfMove([down]).ring,-shelfMove([up]).ring);
  assert.equal(shelfMove([up],true).ring,4);
  assert.deepEqual(shelfMove([down,up]),{});
  assert.deepEqual(shelfMove([{target:[dark],spectrum:[p(880,.2,4000)]},{}]),{});
  assert.deepEqual(shelfMove([{target:[dark],spectrum:[dark]}]),{});
});
test('signed contact cost uses fixed attack, every gate and nearby samples without cherry-picking shifts',()=>{
  const perfect=()=>({fixed:{full:1},onsets:[1,5,10].map(percent=>({percent,correlation:1,jitter:[1,1,1,1,1]}))});
  assert(Math.abs(contactLoss(perfect()))<1e-12);
  for(const i of [0,1,2]){
    const m=perfect();
    m.onsets[i].jitter[0]=-1;
    assert(contactLoss(m)>0);
    m.onsets[i].correlation=null;
    assert.equal(contactLoss(m),undefined);
  }
  const m=perfect();m.fixed.full=-1;
  assert(contactLoss(m)>.6);
  assert.equal(contactLoss(),undefined);
});
test('contact proposal respects available controls, missing evidence, disabled objectives and cancellation',async()=>{
  const {o,t}=fixture();
  const {diagnostics}=await comparePresetBranches({...o,maxTrials:1},[],meta);
  const pair={target:o.reference,played:o.before,key:48,motion:diagnostics.examples[0].before.motion,delay:0};
  const fields=matchFields(t,'deep','instrument');
  assert.deepEqual(contactPlan([pair],{},[],o.signal),{});
  assert.deepEqual(contactPlan([{...pair,motion:undefined}],{},fields,o.signal),{});
  const allowed=fields.filter(f=>f.id==='contour.lowAngle');
  assert(Object.keys(contactPlan([pair],{},allowed,o.signal)).every(k=>k==='lowAngle'));
  assert.throws(()=>contactPlan([pair],{},fields,AbortSignal.abort()),{name:'AbortError'});
  const names=[];
  await comparePresetBranches({...o,locked:[],maxTrials:6,priorities:{contactWave:0,brightness:0},
    onTrial:t=>names.push(t.name)},[],meta);
  assert(names.length&&!names.some(name=>name.startsWith('Preset contact')||name.startsWith('Preset brightness')));
});
test('the split tone proposal uses native renders within the cap and leaves a locked cutoff alone',async()=>{
  const {o,before}=fixture();
  const x=before.left.map((v,i)=>v+.18*Math.sin(i*2*Math.PI*2300/before.rate));
  const reference={...before,left:x,right:x};
  for(const locked of [[],['tone']]){
    const traces=[],renders=[];
    const result=await comparePresetBranches({...o,reference,locked,maxTrials:6,
      render:async p=>{renders.push(p.tracks[0].sound.tone);return before},
      onTrial:t=>traces.push(t)},[],meta);
    assert.equal(result.trials,renders.length);
    assert.equal(traces.length,result.trials);
    assert(traces.length<=6);
    const changed=traces.findIndex(t=>t.name==='Preset tone and attack');
    if(!locked.length){
      assert(changed>=0);
      assert(renders[changed]>o.session.tracks[0].sound.tone);
    }else{
      assert.equal(changed,-1);
      assert(renders.every(v=>v===o.session.tracks[0].sound.tone));
    }
    assert.equal(result.rows.length,0);
  }
});

// Render every candidate through the sample path. The two upper partials give
// the shelves separate evidence, and contact timing comes from the voice itself.
const enabled=['sampleRise','samplePress','sampleShoulder','sampleOpen','ring','air'];
const start={ring:4,air:-1};
const aim={ring:7,air:-7,sampleRise:10,samplePress:2,sampleShoulder:20,sampleOpen:2};
async function trimSearch({open=enabled,priorities={},base=start,goal=aim,maxTrials=6,joint=true}={}){
  const {o,t}=fixture();
  const dry=strike(48,16000,.3);
  const x=dry.left.map((v,i)=>v+.07*Math.cos(2*Math.PI*2380*i/dry.rate)+.044*Math.sin(2*Math.PI*5720*i/dry.rate));
  const play=contour=>{
    const v=new ContourVoice(dry.rate,48,contour,undefined,91,undefined,'sample');
    const left=x.map(a=>v.process(a));
    return {rate:dry.rate,left,right:left};
  };
  t.contour={...base};
  const original=JSON.stringify(o.session);
  const before=play(base),reference=play(goal);
  const renders=[],traces=[];
  const locked=matchFields(t,'deep','instrument').map(f=>f.id).filter(k=>!open.some(key=>k==='contour.'+key));
  const options={...o,locked,priorities,before,reference,maxTrials,render:async(p,index,budget,label)=>{
    const contour=p.tracks[0].contour;
    const clip=play(contour);
    renders.push({contour,index,budget,label,clip});
    return clip;
  },onTrial:r=>traces.push(r)};
  const result=joint?await comparePresetBranches(options,[],meta):await matchReference(options);
  assert.equal(result.trials,renders.length);
  assert.equal(result.trials,traces.length);
  assert(result.trials<=maxTrials);
  for(const [i,trace] of traces.entries()){
    const {index,budget,label}=renders[i];
    assert.equal(index,i+1);
    assert.equal(budget,maxTrials);
    assert.equal(label,(joint?'Finger Bass · ':'')+trace.name);
  }
  assert.equal(JSON.stringify(o.session),original);
  return {result,traces,renders,t};
}
test('joint Deep fits treble, quiet rise and a second balance pass in one six-render budget',async()=>{
  const {result,traces,renders,t}=await trimSearch();
  const [tone,rise,final]=traces.slice(-3);
  assert.deepEqual([tone.name,rise.name,final.name],['Treble balance','Sample contact rise','Treble after contact']);
  assert.equal(rise.parent,tone.trial);
  assert.equal(final.parent,rise.trial);
  assert.equal(result.diagnostics.presetSearch.runs[0].selectedTrial,final.trial);
  assert.equal(result.clip,renders.at(-1).clip);
  assert.equal(result.alternatives[0].label,'Before sample rise');
  assert.equal(result.alternatives[0].result.clip,renders[tone.trial-1].clip);
  const {before,after}=result.diagnostics.examples[0];
  const span=(side,i)=>side.gates[i].onsetMs-side.gates[0].onsetMs;
  const miss=({motion},i)=>Math.abs(span(motion.a,i)-span(motion.b,i));
  for(const i of [1,2])assert(miss(after,i)<miss(before,i));
  assert(after.motion.onsets[1].correlation>before.motion.onsets[1].correlation);
  assert(result.waveAfter.correlation>result.waveBefore.correlation);
  assert(result.error<result.initialError);
  const changed=applyMatch(t,result.patch);
  assert.deepEqual(changed.contour,renders.at(-1).contour);
  assert.deepEqual(changed.notes,t.notes);
  const project={...createProject(),tracks:[changed]};
  for(const parsed of [parseMidi(exportMidi(project,true,false)),parseMusicXml(exportMusicXml(project,true))]){
    const reopened=parseProject(JSON.stringify(parsed.embeddedProject));
    assert.deepEqual(reopened.tracks[0].contour,changed.contour);
  }
});
test('standard Deep can use the residual treble pass when both attacks already agree',async()=>{
  const {result,traces}=await trimSearch({joint:false,goal:{ring:15,air:-16}});
  assert.deepEqual(traces.slice(-2).map(t=>t.name),['Treble balance','Treble residual']);
  assert(!traces.some(t=>t.name==='Sample contact rise'));
  assert(result.error<result.initialError);
});
test('Deep preserves locked shelves and shoulder, locked rise and an existing rise',async()=>{
  const base={...start,sampleShoulder:22};
  const {renders,traces}=await trimSearch({open:['sampleRise','samplePress','sampleOpen'],base});
  assert(traces.some(t=>t.name==='Sample contact rise'));
  assert(!traces.some(t=>t.name.startsWith('Treble ')));
  for(const r of renders)for(const k of Object.keys(base))assert.equal(r.contour[k],base[k]);
  for(const options of [{open:enabled.filter(k=>k!=='sampleRise')},{base:{...start,sampleRise:2,samplePress:.3}}]){
    const run=await trimSearch({...options,maxTrials:4});
    assert(run.traces.some(t=>t.name==='Treble balance'));
    assert(!run.traces.some(t=>t.name==='Sample contact rise'));
    for(const {contour} of run.renders){
      assert.equal(contour.sampleRise,options.base?.sampleRise);
      assert.equal(contour.samplePress,options.base?.samplePress);
    }
  }
});
test('zero brightness, contact or timing priority disables only the corresponding finishing proposals',async()=>{
  for(const key of ['brightness','contactWave','timing']){
    const {traces}=await trimSearch({priorities:{[key]:0}});
    assert.equal(traces.some(t=>t.name.startsWith('Treble ')),key!=='brightness',key);
    assert.equal(traces.some(t=>t.name==='Sample contact rise'),key==='brightness',key);
  }
});
test('a short single-preset contact refinement never displaces an earlier audition',async()=>{
  const open=[...enabled,'sampleGrip','sampleKnee','strike','fast'];
  const control=await trimSearch({open,maxTrials:9});
  const expanded=await trimSearch({open:[...open,'sampleSettle','sampleSettleWidth','sampleLeak'],maxTrials:9});
  assert(control.traces.some(t=>t.name==='Sample contact rise'));
  const history=run=>run.traces.map(t=>[t.name,t.parent,t.fields,t.fixed,t.whole]);
  assert.deepEqual(history(expanded).slice(0,control.traces.length),history(control));
  assert(expanded.traces.slice(control.traces.length).every(t=>t.name==='Contact and string texture'));
});

test('joint Deep previews the protected leader before the next preset and publishes a stable training-only snapshot',async()=>{
  const {o,t,seed,before,reference}=fixture();
  const snapshots=[],seen=[];
  const held={...o,label:'Unseen',validation:true};
  const result=await comparePresetBranches({...o,locked:[],maxTrials:16,examples:[held],
    render:async(p,n,max,label)=>{
      seen.push({program:p.tracks[0].instrument.program,label,n,max});
      return reference;
    },
    onImprovement:preview=>{
      const report=preview.diagnostics.presetSearch;
      assert(report.interim);
      assert.equal(report.pendingChecks,1);
      assert.equal(preview.diagnostics.examples.length,1);
      assert.equal(preview.auditions.length,1);
      assert.equal(preview.auditions[0].before,before);
      assert.equal(preview.auditions[0].after,preview.clip);
      assert.equal(preview.trials,report.runs.reduce((n,r)=>n+r.trials,0));
      assert(preview.waveAfter.correlation>=preview.waveBefore.correlation);
      assert(preview.diagnostics.after<preview.diagnostics.before);
      assert(preview.error<preview.initialError);
      assert(!seen.some(r=>r.label.startsWith('Checking')));
      snapshots.push({preview,count:seen.length,report:JSON.stringify(report)});
    }
  },[{...seed,clips:[before]}],{...meta,profiles:{cached:4,rendered:8}});
  const first=snapshots[0];
  assert(first);
  assert(first.count<=seen.findIndex(r=>r.program===picked.program));
  assert.equal(first.preview.trials,result.diagnostics.presetSearch.firstPreviewTrial);
  assert.equal(first.report,JSON.stringify(first.preview.diagnostics.presetSearch));
  assert.deepEqual(result.diagnostics.presetSearch.profiles,{cached:4,rendered:8});
  assert.equal(result.diagnostics.presetSearch.interim,undefined);
  assert.deepEqual(result.diagnostics.examples.map(e=>e.validation),[false,true]);
  assert.equal(result.alternatives.length,0,'identical samples need only one listening choice');
  assert.equal(seen.filter(r=>r.label.startsWith('Checking')).length,1);
  assert.deepEqual(o.session.tracks[0],t);
});

test('a joint early preset win stays auditionable after abort without editing the score or running check-only work',async()=>{
  const {o,t,seed,reference,before}=fixture();
  const original=JSON.stringify(o.session);
  const controller=new AbortController();
  let snapshot,checks=0;
  await assert.rejects(comparePresetBranches({...o,signal:controller.signal,
    examples:[{...o,label:'Hold',validation:true}],
    render:async(project,n,limit,label)=>{
      if(label.startsWith('Checking'))checks++;
      return before;
    },onImprovement:r=>{snapshot=r;controller.abort();}
  },[seed],meta),{name:'AbortError'});
  assert.equal(checks,0);
  assert.equal(snapshot.clip,reference);
  assert.equal(snapshot.auditions[0].before,before);
  assert.equal(snapshot.diagnostics.presetSearch.selected.program,picked.program);
  assert.equal(snapshot.diagnostics.presetSearch.pendingChecks,1);
  assert.equal(applyMatch(t,snapshot.patch).instrument.program,picked.program);
  assert.equal(JSON.stringify(o.session),original);
});

test('long losing branches release exploration slots for one verified alternative within the shared cap',async()=>{
  const {o,seed,before,reference}=fixture();
  const seeds=[34,35,36,37].map(program=>({...seed,patch:gm(program,'Bass '+program),clips:[before]}));
  const attempts=[];
  const result=await comparePresetBranches({...o,locked:[],maxTrials:100,
    render:async(p,n,max)=>{
      const program=p.tracks[0].instrument.program;
      attempts.push({n,max,program});
      return program===initial.program?reference:before;
    }
  },seeds,meta);
  const {runs,budget}=result.diagnostics.presetSearch;
  assert.equal(budget,100);
  assert.equal(attempts.length,result.trials);
  assert.equal(runs.reduce((n,r)=>n+r.limit,0),budget);
  assert.equal(runs.reduce((n,r)=>n+r.trials,0),result.trials);
  assert(runs.every(r=>r.trials<=r.limit));
  assert(!runs[0].earlyStop);
  assert(runs.some(r=>r.earlyStop>=12));
  assert.equal(runs.filter(r=>r.reallocated).length,1);
  assert(runs[3].reallocated>=8&&runs[3].reallocated<=12);
  assert(!runs[4].limit);
  assert.deepEqual(attempts.map(t=>t.program),runs.flatMap(r=>Array(r.trials).fill(r.patch.program)));
  for(const [i,t] of attempts.entries()){
    assert.equal(t.n,i+1);
    assert.equal(t.max,budget);
  }
  assert.equal(result.diagnostics.presetSearch.selected.program,initial.program);
});

test('the loaded voice gets the first renders before a single deferred bank scan',async()=>{
  const {o,seed,before,reference}=fixture();
  const order=[];
  const fit=await comparePresetBranches({...o,maxTrials:24,locked:[],render:async project=>{
    const alt=project.tracks[0].instrument.program===34;
    order.push(alt?'alternate':'active');
    return alt?reference:before;
  }},[],{screened:0,warnings:[],verificationRenders:0},async()=>{
    order.push('scan');
    return {seeds:[seed,seed],info:{...meta,profiles:{cached:5,rendered:0}}};
  });
  const d=fit.diagnostics.presetSearch;
  assert.equal(order[0],'active');
  assert.equal(order.filter(x=>x==='scan').length,1);
  assert(!order.slice(order.indexOf('scan')).includes('active'));
  assert.equal(d.runs.length,2);
  assert.equal(d.profiles.cached,5);
  assert.equal(d.runs.reduce((n,r)=>n+r.limit,0),24);
  assert(fit.trials<=24);
  assert.equal(d.selected.program,34);
});
test('the preview order needs a measured contact advantage on an unlocked phase path',async()=>{
  const {preferAligned}=load('audio/preset-attack');
  const {o,t}=fixture();
  const {diagnostics}=await comparePresetBranches({...o,maxTrials:1},[],meta);
  const pair={target:o.before,played:o.before,key:48,motion:diagnostics.examples[0].before.motion,delay:0};
  const fields=matchFields(t,'deep','instrument');
  const turn={phase1:130};
  assert(preferAligned(pair,turn,{},fields));
  assert(!preferAligned(pair,{},turn,fields));
  assert(!preferAligned(pair,turn,{},fields.filter(f=>f.id!=='contour.phase1')));
  assert(!preferAligned({...pair,motion:undefined},turn,{},fields));
  assert(!preferAligned(pair,{}, {},fields));
});
