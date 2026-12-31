const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),id));
const {describeMotion,compareMotion}=load('audio/attack-motion');
const {strikeDecision,mainStrike,strikeTolerance,losesStrike}=load('audio/attack-fit');

test('marker uncertainty leaves the measured gate centred and the energy profile independent of gain',()=>{
  const rate=48000;
  const x=Float32Array.from({length:4800},(_,i)=>i<48?0:.2*Math.cos(i*.02)+.08*Math.sin(i*.4)+.04*Math.sin(i*.97));
  const describe=left=>describeMotion({rate,left,right:left},{start:0,end:.1,notes:[{key:43}]});
  const result=compareMotion(describe(x),describe(x.map(v=>v*2)),0);
  for(const g of result.onsets){
    assert.equal(g.jitter.length,5);
    assert.equal(g.jitter[2],g.correlation);
    assert.ok(g.correlation>.99999&&g.jitter[0]<g.correlation);
  }
  assert.ok(result.strikeTolerance>0);
  assert.ok(result.attackProfile.slices<1e-6&&result.attackProfile.totals<1e-6);
});

function report(main=.75){
  return {onsets:[{percent:1,correlation:.3},{percent:5,correlation:.4},{percent:10,correlation:main}],
    a:{quietMs:1,mainMs:4},b:{quietMs:1,mainMs:2},polarity:1,strikeTolerance:.012,
    attackProfile:{slices:.14,totals:.05},fixed:{frames:{aFrame:20,bFrame:24,count:480},full:.7,low:.8,mid:.4,high:.35}};
}
test('a trade needs measured marker sensitivity, contact support and the same fixed window',()=>{
  const a=report(),b=report(.736);
  assert.equal(strikeDecision(a,a),'protected');
  assert.equal(strikeDecision(a,b),'contact');
  b.fixed.full=.72;
  assert.equal(strikeDecision(a,b),'trade');
  assert.ok(losesStrike(a,b));
  assert.equal(mainStrike(b),.736);
  assert.equal(strikeDecision(a,{...b,fixed:undefined}),'missing');
  assert.equal(strikeDecision(a,{...b,polarity:-1}),'polarity');
  assert.equal(strikeDecision(a,{...b,strikeTolerance:0}),'outsideTolerance');
  assert.equal(strikeTolerance(a,{...b,strikeTolerance:1}),.025);
  assert.equal(strikeDecision(a,{...b,b:{quietMs:1,mainMs:8.5}}),'contact');
  b.attackProfile.totals=.11;
  assert.equal(strikeDecision(a,b),'balance');
  b.attackProfile.totals=.05;
  b.onsets[0].correlation=.1;
  assert.equal(strikeDecision(a,b),'contact');
  b.fixed.frames.bFrame++;
  assert.equal(strikeDecision(a,b),'missing');
});

test('Deep keeps a one-frame gate shift available for audition without promoting it',async()=>{
  const {matchReference}=load('audio/match-reference');
  const {matchFields}=load('audio/match-fields');
  const {createProject,PPQ,makeNote}=load('core/project');
  const {objectiveKeys}=load('audio/match-objectives');
  const seconds=.1;
  function hit(mode){
    const rate=48000;
    const x=Float32Array.from({length:4800},(_,i)=>{
      const t=i-60;
      if(i<10)return 0;
      if(t<0||(t===0&&mode==='later'))return .025;
      if(t===0)return .05;
      const p=f=>Math.cos(2*Math.PI*f*t/rate);
      return .27*p(110)+(mode==='base'&&t<480 ? .057 : .08)*p(3000)+.03*p(7300);
    });
    return {rate,left:x,right:x};
  }
  const reference=hit('ref'),before=hit('base'),after=hit('later');
  const session=createProject(),track=session.tracks[0];track.notes=[makeNote(43,0,PPQ,90)]
  const locked=matchFields(track,'deep','notes').map(f=>f.id).filter(k=>k!=='contour.midPulse');
  const priorities=Object.fromEntries(objectiveKeys.map(k=>[k,['attack','contactWave','energyTiming','waveform'].includes(k)?100:0]));
  const m=await matchReference({session,seconds,before,reference,depth:'deep',scope:'notes',locked,priorities,naturalness:0,
    signal:new AbortController().signal,render:async ({tracks:[t]})=>t.notes[0].contour?.midPulse>0?after:before});
  assert.equal(m.error,m.initialError);
  assert.equal(m.diagnostics.onsetFrontier,1);
  const trade=m.alternatives.find(t=>t.result.diagnostics.tradeOff);
  assert.ok(trade&&trade.result.error<m.error);
  assert.equal(track.notes[0].contour?.midPulse??0,0);
});
