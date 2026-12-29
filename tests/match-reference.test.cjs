const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const load = name => require(path.join(process.env.STUDIO_TEST_BUILD || path.resolve('.test-build'),name));
const {createProject,makeNote,PPQ} = load('core/project');
const {auditionProject,colour} = load('audio/reference');
const {matchReference,applyMatch,matchSegments,clearNoteAdjustments} = load('audio/match-reference');

function example() {
  const score = createProject(), t = score.tracks[0];
  score.bpm = 120;
  t.notes = [makeNote(43,PPQ,PPQ,85),makeNote(43,2*PPQ,PPQ,94),makeNote(43,3*PPQ,PPQ,70)];
  t.sound.tone = 50;
  const selection = t.notes.map(n=>n.id);
  const session = auditionProject(score,t,{mode:'notes',selection,seconds:1});
  return {score,t,selection,session};
}

// Two calibrated attack windows with identical RMS and controllable spectra.
// A global knob cannot solve the opposing changes in this fixture.
function signal(a,b) {
  const left = Float32Array.from({length:16000},(_,i)=>{
    const ratio = (i<8000?a:b);
    if (ratio===null) return 0;
    const angle = ratio*Math.PI/200;
    return .35*(Math.cos(angle)*Math.sin(i*.025*Math.PI)+Math.sin(angle)*Math.sin(i*.35*Math.PI));
  });
  return {left,right:left,rate:16000};
}
async function render(trial) {
  const track=trial.tracks[0];
  return signal(...track.notes.map(n=>track.sound.tone+(n.noteColour?.offsets.tone??0)));
}
function setup(session){
  return {session,scope:'notes',seconds:1,reference:signal(88,12),before:signal(50,50),
    signal:new AbortController().signal,render};
}

test('match scores independent attacks, verifies the combined preview and keeps only scoped offsets',async()=>{
  const {score,t,session,selection}=example();
  const saved=JSON.stringify(score);
  const trials=[];
  const match=await matchReference({...setup(session),render:async (trial,i,limit)=>{
    assert.ok(i<=limit);
    const clip=await render(trial);
    trials.push(clip);
    return clip;
  }});
  assert.equal(JSON.stringify(score),saved);
  assert.equal(match.rows.length,2);
  assert.equal(match.error,0);
  assert.equal(match.groups,2);
  assert.ok(trials.includes(match.clip));
  assert.equal(trials.length,match.trials);
  assert.equal(match.patch.instrument,undefined);
  const track=applyMatch(t,match.patch);
  assert.deepEqual(track.notes.map(n=>n.noteColour?.offsets.tone),[38,-38,undefined]);
  assert.equal(track.notes[2],t.notes[2]);
  assert.equal(track.sound,t.sound);
  assert.equal(JSON.stringify(score),saved);
  assert.deepEqual(clearNoteAdjustments(track,selection),t);
  const partial=clearNoteAdjustments(track,[selection[0]]);
  assert.equal(partial.notes[0].noteColour,undefined);
  assert.equal(partial.notes[1],track.notes[1]);
});

test('instrument match uses shared settings and never changes the written performance',async()=>{
  const {t,session}=example();
  const match=await matchReference({...setup(session),scope:'instrument',reference:signal(12,12)});
  assert.equal(match.error,0);
  assert.equal(match.patch.notes.size,0);
  assert.equal(match.rows[0].changes[0].label,'Tone');
  const track=applyMatch(t,match.patch);
  assert.equal(track.notes,t.notes);
  assert.equal(track.sound.tone,12);
  assert.equal(t.sound.tone,50);
  assert.throws(()=>applyMatch(t,{...match.patch,profile:'bass:material'}),/changed/);
});

test('silent reference regions, protected notes and unrelated model adjustments are left alone',async()=>{
  const {session}=example();
  const [a,b]=session.tracks[0].notes;
  const trial=await matchReference({...setup(session),reference:signal(88,null)});
  assert.equal(trial.patch.notes.has(b.id),false);
  assert.equal(trial.patch.notes.get(a.id)?.tone,38);
  b.protected=true;
  const result=await matchReference(setup(session));
  assert.equal(result.patch.notes.has(b.id),false);
  a.noteColour={profile:'bass:material',offsets:{hardness:17}};
  await assert.rejects(matchReference(setup(session)),/protected/);
});

test('existing note adjustments are optimized relative to the original knobs, with no accumulation on repeats',async()=>{
  const {session}=example(),track=session.tracks[0];
  track.notes[0].noteColour={profile:colour(track).id,offsets:{tone:-38}};
  const result=await matchReference({...setup(session),before:signal(12,50),reference:signal(50,50)});
  assert.equal(result.error,0);
  assert.equal(result.rows[0].changes[0].from,12);
  assert.equal(applyMatch(track,result.patch).notes[0].noteColour,undefined);
});

test('a close baseline, no audible change or cancellation cannot produce a spurious recommendation',async()=>{
  const {session}=example();
  const noop=await matchReference({...setup(session),reference:signal(50,50),render:()=>assert.fail('unnecessary trial')});
  assert.equal(noop.trials,0);
  assert.deepEqual(noop.rows,[]);
  const flat=await matchReference({...setup(session),render:async()=>signal(50,50)});
  assert.deepEqual(flat.rows,[]);
  const job=new AbortController();
  let calls=0;
  await assert.rejects(matchReference({...setup(session),signal:job.signal,render:async trial=>{
    calls++;
    job.abort();
    return render(trial);
  }}),{name:'AbortError'});
  assert.equal(calls,1);
  session.tracks[0].automation=[{parameter:'tone',value:5,curve:'step',tick:0}];
  await assert.rejects(matchReference(setup(session)),/automated/);
});

test('match windows preserve chords, tempo changes and every attack in a dense selection',()=>{
  const {session}=example(), t=session.tracks[0];
  session.bars=8;
  session.tempoChanges=[{tick:PPQ,bpm:60}];
  t.notes.push(makeNote(56,0,500,78),makeNote(54,2*PPQ,500,40),makeNote(55,4,50,0));
  const groups=matchSegments(session,2);
  assert.deepEqual(groups.map(w=>[w.start,w.end,w.notes.length]),[[0,.5,2],[.5,1.5,1],[1.5,2,1]]);
  t.notes=Array.from({length:72},(_,i)=>makeNote(48,100*i,80,40));
  const dense=matchSegments(session,8);
  assert.equal(dense.length,24);
  assert.deepEqual(dense.flatMap(w=>w.notes),t.notes);
});

test('early review offers a verified result, and aborting cannot replace it with a later render',async()=>{
  const {session}=example(), job=new AbortController();
  const options=setup(session);
  let snapshot;
  await assert.rejects(matchReference({...options,reference:signal(96,8),signal:job.signal,
    onImprovement:result=>{snapshot=result; job.abort();}}),{name:'AbortError'});
  assert.equal(snapshot.trials,3);
  assert.ok(snapshot.error<snapshot.initialError);
  const applied=applyMatch(session.tracks[0],snapshot.patch);
  assert.deepEqual(await render({...session,tracks:[applied]}),snapshot.clip);
  const locked={...applied.notes[0],protected:true};
  const guarded=clearNoteAdjustments({...applied,notes:[locked]},[locked.id]);
  assert.equal(guarded.notes[0],locked);
});
