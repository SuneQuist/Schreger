const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const load = name => require(path.join(process.env.STUDIO_TEST_BUILD || path.resolve('.test-build'), name));
const { createProject, makeNote, parseProject, gm, makeTrack, PPQ, DEFAULT_DRUM_CLARITY } = load('core/project');
const { readContour, resolvedContour } = load('core/contour');
const { ContourVoice } = load('audio/contour-voice');
const { motionHints, motionField, sharedMotion } = load('audio/harmonic-motion');
const { matchFields, panelLock } = load('audio/match-fields');
const { matchReference, applyMatch } = load('audio/match-reference');
const { canApplySoundHistory } = load('ui/sound-history');
const { settingIndex } = load('ui/sound-search');

const rate=24000;
const signal=(config={},hz=440,level=.09,seconds=.25)=>{
  const v=new ContourVoice(rate,69,config);
  const left=Float32Array.from({length:rate*seconds},(_,i)=>{
    const angle=2*Math.PI*hz*i/rate;
    return v.process(level*(Math.sin(angle)+.48*Math.sin(2*angle)+.25*Math.sin(3*angle)));
  });
  return {left,right:left.map(v=>-v),rate};
};

test('phase moves a single harmonic, drift settles, and the tail responds to the original input',()=>{
  function measure(settings,center) {
    const {left}=signal(settings);
    let s=0,c=0;
    for(let i=0;i<left.length;i++) {
      const t=i/rate, d=Math.abs(t-center);
      if(d>.018) continue;
      const x=left[i]*(.5+.5*Math.cos(Math.PI*d/.018));
      s+=Math.sin(2*Math.PI*440*t)*x;
      c+=Math.cos(2*Math.PI*440*t)*x;
    }
    return {phase:Math.atan2(c,s)*180/Math.PI,level:Math.hypot(s,c)};
  }
  assert.ok(Math.abs(measure({phase1:90},.1).phase-90)<3);
  assert.ok(Math.abs(measure({phase2:90},.1).phase)<3);
  const moving={settle1:-90,tail1:-10};
  const half=measure(moving,.07), late=measure(moving,.21), dry=measure({},.07);
  assert.ok(Math.abs(half.phase+45)<4 && Math.abs(late.phase+81)<4);
  assert.ok(Math.abs(20*Math.log10(half.level/dry.level)+5)<.5);
  assert.ok(late.level<half.level*.74);
  assert.deepEqual(signal(moving),signal(moving));
  assert.ok(signal(moving,440,0).left.every(x=>x===0));
  assert.throws(()=>readContour({phase1:181}));
  assert.throws(()=>readContour({settle2:121}));
  assert.throws(()=>readContour({tail3:-12.1}));
  assert.equal(readContour({phase2:0,tail2:0}),undefined);
});

test('motion analysis tolerates inverted stereo and ignores silence, missing bands and short attacks',()=>{
  const dry=signal(), target=signal({phase2:75,tail2:-7,settle2:80});
  const hints=motionHints(target,dry,69);
  for(const name of ['phase','tail','settle']) assert.ok(hints.has('contour.'+name+'2'));
  assert.ok(!hints.has('contour.phase7'));
  assert.equal(motionHints(signal({},440,0),dry,69).size,0);
  assert.equal(motionHints(signal({},440,.09,.04),dry,69).size,0);
  assert.equal(motionHints(target,dry,127).size,0);
  const same=sharedMotion([hints,new Map(),hints]);
  for(const [id,{step,weight}] of hints){
    assert.ok(Math.abs(step-same.get(id).step)<1e-8);
    assert.equal(same.get(id).weight,2*weight);
  }
});

test('Deep explores only unlocked harmonics, retains the SoundFont and skips chords and protected notes',async()=>{
  const song=createProject(), t=song.tracks[0];
  t.notes=[makeNote(69,0,PPQ,98)];
  const original=structuredClone(song);
  const fields=(depth='deep')=>matchFields(t,depth,'notes');
  const mot=f=>motionField.test(f.id);
  assert.equal(fields().filter(mot).length,24);
  for (const depth of ['quick','detailed']) assert.ok(!fields(depth).some(mot));
  const locked=fields().filter(f=>f.id!=='contour.phase2').map(f=>f.id);
  const run=extra=>matchReference({scope:'notes',depth:'deep',locked,session:song,seconds:.25,
    signal:new AbortController().signal,before:signal(),reference:signal({phase2:68}),
    render:async s=>signal(s.tracks[0].notes[0].contour),...extra});
  const result=await run();
  assert.ok(result.trials>0 && result.error<result.initialError);
  const next=applyMatch(t,result.patch);
  assert.deepEqual(next.instrument,t.instrument);
  assert.deepEqual(Object.keys(next.notes[0].contour),['phase2']);
  assert.ok(next.notes[0].contour.phase2>0);
  assert.equal(next.contour,undefined);
  assert.deepEqual(song,original);
  await assert.rejects(run({locked:[...locked,panelLock('Shaping')]}),/Unlock/);
  t.notes[0].protected=true;
  await assert.rejects(run(),/protected/);
  t.notes[0].protected=false;
  t.notes.push(makeNote(76,0,PPQ,89));
  assert.equal((await run()).trials,0);
  t.instrument=gm(0,'Standard kit',true);
  assert.ok(!fields().some(mot));
});

test('track and note motion and explicit drum bypass survive native, MIDI and MusicXML round trips',()=>{
  global.DOMParser=require('@xmldom/xmldom').DOMParser;
  const song=createProject(),t=song.tracks[0];
  t.contour={phase2:170,tail2:5};
  t.notes=[{...makeNote(69,0,PPQ,98),contour:{phase2:-340,tail2:-12,settle2:56}}];
  const kit=makeTrack(gm(0,'Kit',true));
  song.tracks.push(kit);
  assert.equal(parseProject(JSON.stringify(song)).tracks[1].drumClarity,undefined);
  const saved=structuredClone(song);
  kit.drumClarity=0;
  assert.ok(canApplySoundHistory(saved,song));
  assert.equal(DEFAULT_DRUM_CLARITY,65);
  assert.equal(settingIndex('other',true).filter(x=>x.label==='Drum clarity').length,1);
  assert.ok(!settingIndex('other').some(x=>x.label==='Drum clarity'));
  const mid=load('core/import/midi').parseMidi(load('export/midi').exportMidi(song,true)).embeddedProject;
  const xml=load('core/import/musicxml').parseMusicXml(load('export/musicxml').exportMusicXml(song,true)).embeddedProject;
  for (const {tracks:[u,d]} of [parseProject(JSON.stringify(song)),mid,xml]) {
    assert.equal(d.drumClarity,0);
    assert.deepEqual(resolvedContour(u.contour,u.notes[0].contour),{phase2:-170,tail2:-7,settle2:56});
  }
  kit.drumClarity=101;
  assert.throws(()=>parseProject(JSON.stringify(song)));
});
