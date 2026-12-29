const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const load = name => require(path.join(process.env.STUDIO_TEST_BUILD || path.resolve('.test-build'), name));
const { createProject, makeNote, PPQ } = load('core/project');
const { resolvedContour } = load('core/contour');
const { ContourVoice } = load('audio/contour-voice');
const { matchFields } = load('audio/match-fields');
const { applyMatch, matchReference } = load('audio/match-reference');
const { objectiveKeys } = load('audio/match-objectives');

const off=Object.fromEntries(objectiveKeys.map(key=>[key,0]));
function locks(track,allowed) {
  const ids=new Set(allowed.map(k=>'contour.'+k));
  return matchFields(track,'deep','instrument').map(f=>f.id).filter(id=>!ids.has(id));
}
// Only the high oscillator changes in the synthetic reference, and only from
// 40 to 80 ms. Every trial uses the actual sample-side ContourVoice filters.
function example(key,boost,seconds=.2) {
  const session=createProject(),t=session.tracks[0];
  t.id='track';
  t.notes=[{...makeNote(key,0,PPQ,90),id:'note-'+key,contour:{gain2:2}}];
  t.contour={sampleAttack:.5};
  return {label:'note-'+key,session,seconds,before:render(t,seconds),reference:render(t,seconds,boost)};
}
function render(track,seconds,boost=0) {
  const n=track.notes[0], rate=48000;
  const tone=440*2**((n.key-69)/12);
  const gain=10**(boost/20);
  const c=new ContourVoice(rate,n.key,resolvedContour(track.contour,n.contour),undefined,n.velocity,undefined,'sample');
  const left=Float32Array.from({length:Math.round(seconds*rate)},(_,i)=>{
    const t=i/rate, angle=2*Math.PI*t;
    const ring=t>=.04&&t<.08?gain:1;
    return c.process(.28*Math.sin(angle*tone)*Math.exp(-2*t)+
      .055*Math.cos(angle*7500)*Math.exp(-6*t)*ring);
  });
  return {rate,left,right:left};
}
function options(main,overrides={}) {
  return {...main,scope:'instrument',depth:'deep',signal:new AbortController().signal,
    naturalness:0,
    render:async({tracks:[t]},i,total,label,seconds)=>render(t,seconds),
    ...overrides};
}
function early(score) {
  return score.perWindow[0].rows.find(r=>r.name==='early').high.delta;
}

test('Deep fits an early high-band deficit jointly and retained patches reproduce their previews',async()=>{
  const main=example(43,4),[t]=main.session.tracks;
  const original=structuredClone(t);
  const unlocked=['strike','air','fast','slow','transition'];
  const changes=[],proposals=[];
  const result=await matchReference(options(main,{
    scope:'notes',locked:locks(t,unlocked),priorities:{...off,ring:100,attack:30,temporal:40},
    onImprovement:match=>changes.push(match),
    render:async({tracks:[trial]},index,total,label,seconds)=>{
      assert.ok(index<=total);
      assert.equal(trial.instrument,t.instrument);
      assert.deepEqual(trial.contour,t.contour);
      const edits=trial.notes[0].contour;
      proposals.push(edits);
      assert.equal(edits.gain2,2);
      assert.equal(edits.ring,undefined);
      assert.ok(Object.keys(edits).every(k=>k==='gain2'||unlocked.includes(k)));
      return render(trial,seconds);
    }
  }));
  assert.ok(result.diagnostics.coordinated>0);
  // A coordinated timing probe is required. Its exact acceptance depends
  // on the other objectives and should never override a stronger trial.
  assert.ok(proposals.some(p=>p.air>0 && p.strike<0 && p.transition && p.slow));
  assert.ok(changes.some(match=>{
    const edit=match.patch.notes.get(t.notes[0].id);
    return edit['contour.air']>0 && edit['contour.strike']<0;
  }));
  const [take]=result.diagnostics.examples;
  assert.ok(early(take.phaseBefore)<-3);
  assert.ok(Math.abs(early(take.phaseAfter))<Math.abs(early(take.phaseBefore))*.6);
  assert.ok(result.components.ring<result.initialComponents.ring);
  assert.ok(result.alternatives.length>0);
  const snapshots=[result,...result.alternatives.map(a=>a.result)];
  const seen=new Set();
  for(const candidate of snapshots) {
    assert.ok(candidate.error<candidate.initialError);
    assert.equal(candidate.patch.instrument,undefined);
    const kept=applyMatch(t,candidate.patch);
    const rendered=render(kept,main.seconds);
    assert.deepEqual(rendered,candidate.clip);
    assert.deepEqual(rendered,candidate.auditions[0].after);
    const edits=JSON.stringify(kept.notes[0].contour);
    assert.ok(!seen.has(edits));
    seen.add(edits);
  }
  assert.deepEqual(t,original);
});

test('one shared patch fits multiple takes, with conflicting validation audio excluded from search',async()=>{
  const main=example(43,4), second=example(46,3,.19);
  const validation={...example(41,-6,.18),validation:true};
  const base=options(main,{
    locked:locks(main.session.tracks[0],['air','transition']),
    priorities:{...off,ring:100},
    examples:[second]
  });
  const sequence=[];
  const fit=await matchReference({...base,render:async({tracks:[t]},index,total,label,seconds)=>{
    sequence.push([t.notes[0].key,t.contour.air,t.contour.transition,label]);
    return render(t,seconds);
  }});
  const calls=[];
  const check=await matchReference({...base,examples:[validation,second],
    render:async({tracks:[t]},index,total,label,seconds)=>{
      assert.ok(index<=total);
      calls.push([t.notes[0].key,t.contour.air,t.contour.transition,label]);
      return render(t,seconds);
    }
  });
  assert.equal(check.trials,fit.trials);
  assert.equal(check.diagnostics.renders,calls.length);
  assert.deepEqual(calls.slice(0,sequence.length),sequence);
  const holdouts=calls.slice(sequence.length);
  assert.equal(holdouts.length,1+check.alternatives.length);
  assert.ok(holdouts.every(([key])=>key===41));
  assert.deepEqual(check.patch,fit.patch);
  assert.equal(check.error,fit.error);
  assert.deepEqual(check.alternatives.map(a=>a.result.patch),fit.alternatives.map(a=>a.result.patch));
  const [a,b,v]=check.diagnostics.examples;
  assert.ok(a.after.error<a.before.error && b.after.error<b.before.error);
  assert.ok(v.validation && v.after.error>v.before.error);
  assert.equal(check.diagnostics.after,(a.after.error+b.after.error)/2);
  assert.equal(check.diagnostics.after,check.components.ring);
  assert.equal(check.patch.notes.size,0);
  assert.deepEqual(Object.keys(check.patch.instrument).sort(),['contour.air','contour.transition']);
  for(const [i,take] of [main,second,validation].entries()) {
    const changed=applyMatch(take.session.tracks[0],check.patch);
    assert.deepEqual(render(changed,take.seconds),check.auditions[i].after);
  }
});

test('zero matching priorities cannot trigger a coordinated trial or a validation render',async()=>{
  const main=example(43,4);
  await assert.rejects(matchReference(options(main,{
    priorities:off,
    examples:[{...example(46,3),validation:true}],
    render:()=>assert.fail('an all-zero objective should stop before rendering')
  })),/priority/);
});

