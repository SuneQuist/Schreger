const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),id));
const {earlyMoves,pathMoves,branchCosts}=load('audio/strike-branches');
const {matchReference,applyMatch}=load('audio/match-reference');
const {matchFields}=load('audio/match-fields');
const {describeObjectives,compareObjectives,defaultPriorities}=load('audio/match-objectives');
const {createProject,makeNote,PPQ}=load('core/project');
const {auditionProject}=load('audio/reference');

test('an early deficit and an excessive second accent produce opposing moves',()=>{
  const gates=(mid,full)=>[{percent:10,mid,full}];
  const a={strike:{confidence:1},gates:gates({first10:22,first5:10,first15:30},{first10:28,first15:41})};
  const b={gates:gates({first10:9,first5:5,first15:34},{first10:28,first15:46})};
  const moves=earlyMoves({a,b});
  assert.ok(moves.some(m=>m.midPulse>0 && m.midHold>0 && m.strikeLift<0 && m.midSecond<0));
  assert.ok(earlyMoves({a:b,b:a}).length===0);
  assert.ok(earlyMoves({a:{...a,strike:{confidence:.15,fallback:true}},b}).length===0);
  assert.ok(earlyMoves({a,b:a}).every(m=>!Object.keys(m).length));
});

test('partial probes are signed, bounded and omit phase without evidence',()=>{
  const windows=[{h:5,endMs:140,deltaDb:-15,confidence:1,degrees:94,phaseConfidence:0},
    {h:6,endMs:205,deltaDb:5,confidence:.6,degrees:-48,phaseConfidence:.5}];
  const moves=pathMoves({partialScore:{windows}},true,true);
  assert.ok(moves.some(m=>m.arcBody5===9&&m.arcEnd6===-3&&m.turnEnd6===24));
  assert.ok(moves.every(m=>!('turnBody5' in m)));
  assert.ok(pathMoves({partialScore:{windows}},true,false).every(m=>Object.keys(m).every(k=>k.startsWith('arc'))));
  assert.ok(pathMoves({partialScore:{windows}},false,true).every(m=>Object.keys(m).every(k=>k.startsWith('turn'))));
  assert.deepEqual(pathMoves({},true,true),[]);
});

test('branch selection obeys disabled objectives',()=>{
  const zero=Object.fromEntries(Object.keys(defaultPriorities).map(k=>[k,0]));
  const c={...zero,noise:.9,contactWave:.1};
  assert.deepEqual(branchCosts(.2,c,zero),{strike:.2,sustain:.2});
  const m=branchCosts(.2,c,{...zero,contactWave:80,noise:10});
  assert.ok(m.sustain>.2 && m.strike<.2);
});

// A short synthetic test signal with independent contact and sustain
// responses. No recording, saved contour or G2-specific coordinates.
const rate=12000,seconds=.19,key=50;
function signal(x,y){
  const pitch=440*2**((key-69)/12);
  const left=Float32Array.from({length:Math.round(seconds*rate)},(_,i)=>{
    const t=i/rate-.009;
    if(t<0)return t>-.005?.014:0;
    const w=2*Math.PI*pitch*t;
    return .31*Math.cos(w)+.08*Math.sin(2*w)+(.02+.012*y)*Math.sin(5*w)
      +(.055+.018*x)*Math.cos(2*Math.PI*2690*t)*Math.exp(-t*135);
  });
  return {left,right:left,rate};
}

test('standard scoring keeps the classic observations, event scoring has a same-event zero',()=>{
  const x=signal(2,2),w=[{start:0,end:seconds,notes:[{key}]}];
  const classic=describeObjectives(x,w);
  const current=describeObjectives(x,w,true);
  assert.equal(classic.motion.timing.strike,undefined);
  const result=compareObjectives(current,current,defaultPriorities,undefined,undefined,0,undefined,undefined,null);
  assert.equal(result.error,0);
  assert.ok(result.motion.sameEvent.full>.99999);
  assert.equal(result.motion.sweep.length,7);
  // The signal has one resolved upper partial and ends before window three.
  assert.deepEqual(result.motion.partialScore.windows.filter(p=>p.h===5).map(p=>p.endMs),[80,140]);
  assert.equal(result.motion.leadError,0);
  assert.ok(Object.values(result.components).every(c=>c===0));
});

test('several protected seeds receive independent probes inside one budget and keep outside notes locked',async()=>{
  const song=createProject(),t=song.tracks[0];
  const n=makeNote(key,0,PPQ,93),other=makeNote(key+2,PPQ,PPQ,73);
  t.notes=[n,other];
  const session=auditionProject(song,t,{mode:'notes',selection:[n.id],seconds,path:'current'});
  const allowed=/^contour\.(arc|turn|midPulse|midFront|midSecond|midAngle|midOnset|strikeLift|recovery|tip|wood|pick|wire)/;
  const locked=matchFields(t,'deep','notes').map(f=>f.id).filter(k=>!allowed.test(k));
  const trace=[],history=[];
  const maxTrials=100;
  const result=await matchReference({session,original:t,reference:signal(3,3),before:signal(0,0),seconds,
    depth:'deep',eventAware:true,maxTrials,scope:'notes',signal:new AbortController().signal,
    locked,naturalness:0,onTrial:x=>trace.push(x),onAccepted:(trial,branch)=>history.push({trial,branch}),
    render:async({tracks:[track]},i,limit)=>{
      assert.ok(i<=maxTrials&&limit<=maxTrials);
      const c=track.notes[0].contour??{};
      assert.ok(Object.keys(c).every(k=>allowed.test('contour.'+k)));
      return signal((c.midPulse||0)+.7*(c.midFront||0)+.15*(c.tip||0),
        (c.arcBody5||0)+.2*(c.arcStart5||0)+.1*(c.arcEnd5||0));
    }});
  assert.equal(trace.length,result.trials);
  assert.ok(result.trials<=maxTrials);
  assert.ok(trace.every(x=>x.parent<x.trial));
  assert.ok(history.length>0&&history.every(a=>trace[a.trial-1].decision==='protected'));
  const branches=result.diagnostics.branches;
  assert.ok(branches?.length>=2);
  assert.equal(branches.length,new Set(branches.map(b=>b.seedTrial)).size);
  assert.ok(branches.every(b=>b.end>b.start&&b.final<=b.initial));
  assert.ok(result.error<result.initialError);
  const next=applyMatch(t,result.patch);
  assert.deepEqual(next.notes[1],other);
  assert.equal(next.notes[0].start,n.start);
  assert.equal(next.notes[0].velocity,n.velocity);
});
