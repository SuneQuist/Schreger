const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=name=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),name));
const {describePhases,comparePhases,phaseEdges,phaseOnset}=load('audio/rc37-phase');
const {measurePhase}=load('audio/rc37-meter');
const near=(x,y,tol=1e-8)=>assert.ok(Math.abs(x-y)<=tol,x+' differs from '+y);
function fixture(fn,rate=48000,seconds=.224) {
  const left=Float32Array.from({length:Math.round(seconds*rate)},(_,i)=>fn(i/rate,i));
  return {left,right:left.map(x=>-x),rate};
}
const tone=(t,hz)=>Math.cos(t*2*Math.PI*hz);
const win={start:0,end:.224,notes:[{key:43}]};
const describe=(clip,w=win,options)=>describePhases(clip,[w],measurePhase,options);
const byName=(r,name)=>r.perWindow[0].rows.find(x=>x.name===name);

test('inverted stereo, Parseval power, centred fractional edge and full-band gain invariance',()=>{
  const x=fixture(t=>.2*tone(t,5000));
  const measured=measurePhase(x);
  assert.equal(measured.powers.length,phaseEdges.length-1);
  near(measured.powers.reduce((a,b)=>a+b),.02,.00001);
  near(measured.centroidHz,5000,3);
  assert.ok(measured.powers[5]>.008&&measured.powers[6]>.008);
  const a=describe(x), b=describe({...x,left:x.right.map(v=>.125*v),right:x.left.map(v=>.125*v)});
  const result=comparePhases(a,b);
  for(const key of ['attack','ring','temporal','timing'])near(result[key],0);
  for(const r of result.perWindow[0].rows) {
    near(r.level.delta,0);
    near(r.high.delta,0);
  }
});
test('isolated onsets align independently while preserving the original signed timing error',()=>{
  const pulse=delay=>fixture((t,i)=>i<delay||i>=delay+8400?0:
    .2*tone((i-delay)/48000,1020)+.03*tone((i-delay)/48000,6100));
  const a=pulse(86),b=pulse(289);
  assert.equal(phaseOnset(a),86);
  assert.equal(phaseOnset(b),289);
  const compared=comparePhases(describe(a),describe(b));
  near(compared.perWindow[0].onsetDeltaMs,203/48);
  near(compared.temporal,0,1e-10);
  near(compared.ring,0);
  assert.ok(compared.timing>.2);
  const raw=comparePhases(describe(a,win,{align:false}),describe(b,win,{align:false}));
  assert.ok(raw.attack>.01);
  const phrase=describePhases(b,[{...win,end:.1},{...win,start:.1}],measurePhase);
  assert.ok(phrase.features.every(f=>!f.aligned));
});
test('the early-ring deficit survives matching one RMS across the clip and has its own error',()=>{
  const shape=gain=>fixture(t=>.2*Math.sin(2*Math.PI*500*t)+.025*tone(t,7500)*(t>=.04&&t<.08?gain:1));
  const a=describe(shape(1)),b=describe(shape(.5));
  const result=comparePhases(a,b);
  const early=byName(result,'early');
  near(early.high.delta,-6.02,.06);
  near(early.bands[6].delta,-6.02,.06);
  near(early.high.stepDelta,-6.02,.02);
  near(byName(result,'sustain').high.stepDelta,6.02,.02);
  near(byName(result,'attack').high.delta,0,.03);
  near(byName(result,'sustain').high.delta,0,.03);
  near(early.level.delta,0,.1);
  assert.ok(result.ring>result.attack*10);
  assert.equal(early.startMs,40);
  assert.equal(early.endMs,80);
  assert.equal(early.complete,true);
  assert.ok(byName(result,'impact').endMs===10&&byName(result,'developing').endMs===25&&byName(result,'lateAttack').endMs===40);
});
test('a short or unpitched window cannot establish a harmonic series',()=>{
  const x=fixture(t=>.1*tone(t,98));
  const a=describe(x), r=comparePhases(a,a);
  assert.equal(byName(r,'attack').resolved,false);
  assert.equal(byName(r,'early').harmonicError,null);
  assert.equal(byName(r,'sustain').resolved,true);
  near(byName(r,'sustain').harmonicError,0);
  for(const w of [{...win,drum:true},{...win,notes:[{key:43},{key:46}]}]) {
    const f=describe(x,w).features[0];
    assert.ok(f.phases.every(p=>!p.resolved&&p.harmonics===null&&p.noise===null));
  }
  const short=describe(x,{...win,release:.065});
  const c=comparePhases(short,short);
  assert.equal(byName(c,'early').complete,false);
  assert.equal(byName(c,'early').endMs,65);
  assert.equal(byName(c,'release').startMs,65);
  assert.equal(byName(c,'sustain'),undefined);
  assert.ok(byName(c,'release').complete);
});
test('off-grid power can indicate a shifted component and carries no source attribution',()=>{
  const grid=measurePhase(fixture(t=>.1*tone(t,7040)),440);
  const between=measurePhase(fixture(t=>.1*tone(t,7260)),440);
  assert.ok(grid.offGridPower<.0002);
  assert.ok(between.offGridPower>.0045);
  assert.equal(between.noisePower,between.offGridPower);
  const unresolved=measurePhase(fixture(t=>.1*tone(t,98),48000,.04),98);
  assert.equal(unresolved.offGridPower,undefined);
});
test('unavailable treble, silence, invalid input and threshold choices remain explicit',()=>{
  const limited=describe(fixture(t=>.1*tone(t,700),16000));
  const normal=describe(fixture(t=>.1*tone(t,700)));
  const c=comparePhases(limited,normal);
  assert.equal(byName(c,'early').high.a,null);
  assert.equal(byName(c,'early').high.delta,null);
  assert.equal(byName(c,'sustain').bands[8].delta,null);
  const silent=describe(fixture(()=>0));
  near(comparePhases(silent,silent).temporal,0);
  near(comparePhases(normal,silent).temporal,1);
  assert.doesNotThrow(()=>JSON.stringify(c));
  assert.throws(()=>describe(fixture(()=>NaN)));
  assert.throws(()=>describe(fixture(()=>.1),win,{threshold:-1}));
  const threshold=fixture((_,i)=>i===0?.025:i===45?.1:i===112?1:0);
  assert.equal(phaseOnset(threshold,.01),0);
  assert.equal(phaseOnset(threshold,.05),45);
  assert.equal(phaseOnset(threshold,.1),45);
});
