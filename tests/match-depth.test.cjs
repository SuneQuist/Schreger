const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const load = name => require(path.join(process.env.STUDIO_TEST_BUILD || path.resolve('.test-build'), name));
const { createProject, makeNote, parseProject, PPQ } = load('core/project');
const { DEFAULT_ARTICULATION } = load('core/articulation');
const { newStringModel } = load('core/modelling');
const { cleanMix } = load('core/mix');
const { slapEq, slapCompressor } = load('core/processing');
const { matchFields, panelLock, isLocked, adjustField } = load('audio/match-fields');
const { applyMatch, matchReference } = load('audio/match-reference');
const { auditionProject } = load('audio/reference');

function project() {
  const song=createProject(), t=song.tracks[0];
  t.modelling={override:'bass'};
  t.articulation={...DEFAULT_ARTICULATION,blend:50,physical:newStringModel('bass')};
  t.mixEffects={...cleanMix,model:'amp',drive:38,processing:{eq:slapEq(),compressor:slapCompressor()}};
  t.notes=[makeNote(43,0,PPQ,98),makeNote(43,PPQ,PPQ,80)];
  return song;
}
function signal(x,y=0) {
  const left=Float32Array.from({length:1600},(_,i)=>
    .25*Math.cos(i*.04*Math.PI)+.003*x*Math.sin(i*.22*Math.PI)+.003*y*Math.sin(i*.67*Math.PI));
  return {left,right:left,rate:16000};
}
function options(song){
  const [t]=song.tracks, seconds=.1;
  const session=auditionProject(song,t,{mode:'notes',selection:[t.notes[0].id],seconds});
  return {session,seconds,scope:'combined',depth:'deep',before:signal(0),reference:signal(35),signal:new AbortController().signal};
}

test('modes expose the active signal path, preserve user automation and bound logarithmic moves',()=>{
  const [t]=project().tracks;
  const ids=(...a)=>matchFields(t,...a).map(f=>f.id);
  assert.deepEqual(ids('quick','notes'),['harmonics','decay','hardness','pickup']);
  const detailed=ids('detailed','notes');
  assert.ok(detailed.includes('material.density') && detailed.includes('articulation.strength'));
  assert.ok(!detailed.includes('effects.drive'));
  const deep=ids('deep','notes');
  const motion=/^contour\.(phase|settle|tail)\d+$/;
  assert.equal(deep.filter(k=>motion.test(k)).length,24);
  const layers=['contour.sampleAttack','contour.sampleSustain','contour.sampleRise','contour.samplePress','contour.sampleShoulder','contour.sampleOpen','contour.sampleLeak','contour.sampleGrip','contour.sampleKnee','contour.sampleSettle','contour.sampleSettleWidth','contour.modelAttack','contour.modelSustain'];
  assert.deepEqual(deep.filter(k=>layers.includes(k)),layers);
  const detail=['h2Body','h2Late','h2Time','impactTrim','impactAir','attackPresence','ridgeRatio','ridgeGain','peakRatio','peakGain'].map(key=>'contour.'+key);
  assert.deepEqual(deep.filter(k=>detail.includes(k)),detail);
  const attack=[...Array.from({length:7},(_,i)=>'touchReturn'+i),...Array.from({length:9},(_,i)=>'freeReturn'+i),
    'strikeLift','strikeTime','strikeWidth','recovery','recoveryTime','midSecond','airSecond','midReturn','airReturn',
    'trebleQuick','bridgeMotion','bridgeRatio','gapDepth','gapWidth','gapRatio','tip','woodTip','woodTurn','wireTip','wireTurn','pickTip','pickTurn',
    ...[1,2,3,4,5,6].flatMap(h=>['Start','Body','End'].flatMap(q=>['arc'+q+h,'turn'+q+h])),
    'lowPunch','lowAngle',
    ...['mid','air'].flatMap(b=>['Onset','Rise','Hold','Fall','Comp','Angle'].map(q=>b+q)),
    ...['presence','brilliance','sheen','airBand'].flatMap(b=>['Early','Body','Late'].map(q=>b+q)),
    'midPulse','airPulse','lowPulseTime','modeRatio','mainTune','mainLevel','mainDecay','lateRatio','lateTune','mainLate','contactShape','ringRatio','ringFocus','ringSpread','lateRingRatio','lateRingGain','lowStart','lowBody','midFront','airFront'].map(k=>'contour.'+k);
  assert.deepEqual(deep.filter(k=>attack.includes(k)).sort(),attack.sort());
  assert.deepEqual(deep.filter(k=>!attack.includes(k)&&!detail.includes(k)&&!/^(excitation|fingerprint)\./.test(k)&&!motion.test(k)&&!layers.includes(k)),detailed);
  assert.ok(deep.includes('excitation.blend') && deep.includes('fingerprint.blend'));
  assert.ok(!ids('deep','instrument',true).includes('model.blend'));
  assert.ok(!ids('deep','instrument',true).includes('sound.attack'));
  const all=matchFields(t,'deep','combined');
  assert.equal(new Set(all.map(f=>f.id)).size,all.length);
  assert.ok(all.some(f=>f.id==='effects.cabinet') && all.some(f=>f.id==='compressor.knee'));
  assert.ok(!all.some(f=>f.id.includes('master')||f.id==='sound.volume'||f.id==='sound.pitch'));
  const frequency=all.find(f=>f.id==='eq.1.frequency');
  assert.ok(adjustField(frequency,1000,.1)<2100);
  assert.equal(adjustField(frequency,19500,.1),20000);
  t.automation=[{tick:0,parameter:'tone',value:8,curve:'step'}];
  assert.ok(!ids('deep','combined').includes('tone'));
});

test('panel and individual locks guard all trials and an all-locked search never renders', async()=>{
  const song=project(), [t]=song.tracks, base=options(song);
  const fields=matchFields(t,'quick','notes');
  const locked=[panelLock('Material'),'hardness','pickup'];
  assert.ok(fields.every(f=>isLocked(f,locked)));
  await assert.rejects(matchReference({...base,depth:'quick',locked,render:()=>assert.fail()}),/Unlock/);
  const changes=[];
  const match=await matchReference({...base,depth:'quick',scope:'notes',locked:locked.slice(0,2),
    render:async({tracks:[trial]})=>{
      const offsets=trial.notes[0].noteColour.offsets;
      assert.deepEqual(Object.keys(offsets),['pickup']);
      changes.push(offsets.pickup);
      return signal(offsets.pickup);
    }});
  assert.ok(changes.length && match.rows.length);
  assert.equal(match.patch.instrument,undefined);
});

test('Deep combines one note offset with an insert, preserving locks and unselected notes after reload',async()=>{
  const song=project(), [t]=song.tracks;
  t.notes[0].noteColour={profile:'bass:material',offsets:{hardness:-4}};
  const base=options(song);
  const original=structuredClone(song);
  const locked=matchFields(t,'deep','combined').map(f=>f.id).filter(k=>!['articulation.strength','effects.drive'].includes(k));
  const result=await matchReference({...base,locked,reference:signal(23,16),
    render:async({tracks:[trial]},i,n)=>{
      assert.ok(i<=n);
      assert.equal(trial.notes[0].noteColour.offsets.hardness,-4);
      assert.equal(trial.mixEffects.processing,t.mixEffects.processing);
      return signal(trial.notes[0].noteColour.offsets['articulation.strength']??0,trial.mixEffects.drive-38);
    }});
  assert.deepEqual(song,original);
  assert.ok(result.error<1e-10);
  assert.equal(result.rows.length,2);
  assert.deepEqual(result.patch.instrument,{'effects.drive':54});
  const kept=applyMatch(t,result.patch);
  assert.equal(kept.notes[1],t.notes[1]);
  assert.equal(kept.mixEffects.drive,54);
  assert.equal(kept.articulation,t.articulation);
  const reopened=parseProject(JSON.stringify({...song,tracks:[kept]})).tracks[0];
  assert.deepEqual(reopened.notes[0].noteColour.offsets,{hardness:-4,'articulation.strength':23});
  assert.equal(reopened.mixEffects.drive,54);
});

test('Deep compares samples and reports polarity while leaving the score timeline untouched',async()=>{
  const song=project(), opts=options(song);
  const ref=opts.reference;
  const inverted=ref.left.map(x=>-x);
  const before={...ref,left:inverted,right:inverted};
  const match=await matchReference({...opts,before,render:()=>assert.fail('identical shape')});
  assert.ok(match.waveBefore.correlation<-.9999);
  assert.ok(match.error<1e-8);
  assert.equal(match.trials,0);
  assert.deepEqual(match.rows,[]);
});

test('Deep only offers trims for active sample and model layers',()=>{
  const [t]=project().tracks;
  const layerIds=(modelOnly=false)=>matchFields(t,'deep','combined',modelOnly)
    .filter(f=>/^contour\.(sample|model)/.test(f.id)).map(f=>f.id);
  const model=['contour.modelAttack','contour.modelSustain'];
  assert.deepEqual(layerIds(true),model);
  t.articulation.blend=100;
  assert.deepEqual(layerIds(),model);
  t.articulation.blend=0;
  assert.deepEqual(layerIds(),['contour.sampleAttack','contour.sampleSustain','contour.sampleRise','contour.samplePress','contour.sampleShoulder','contour.sampleOpen','contour.sampleLeak','contour.sampleGrip','contour.sampleKnee','contour.sampleSettle','contour.sampleSettleWidth']);
});
test('a cropped note can preserve its arrangement performance seed without moving its onset',()=>{
  const { buildPlan }=load('audio/plan');
  const { straight }=load('core/mix');
  const { random01 }=load('audio/feel');
  const song=project(),[t]=song.tracks;
  t.notes.length=1;
  t.feel={...straight,velocity:5,pitch:3};
  const [n]=t.notes;
  const event=()=>buildPlan(song,true).events.find(e=>e.on);
  n.start=2*PPQ;
  const original=event();
  n.performanceStart=n.start;
  n.start=0;
  const cropped=event();
  assert.ok(original.time>cropped.time);
  assert.equal(cropped.time,0);
  assert.deepEqual(cropped.touch,original.touch);
  assert.equal(cropped.stroke.seed,original.stroke.seed);
  delete n.performanceStart;
  const legacy=event();
  const seed=Math.floor(random01(song.seed,t.id+'/'+n.id+'/0',0)*4294967296);
  assert.equal(legacy.stroke.seed,seed);
  assert.equal(legacy.touch.seed,seed);
});
