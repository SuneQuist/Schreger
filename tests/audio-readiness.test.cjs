const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {audioDeadline,audioLease,AudioGuard,LiveBudget,resumeAudio,watchProcessor,retireProcessor,capabilities}=
  require(path.join(process.env.STUDIO_TEST_BUILD,'audio/audio-readiness'));
test('readiness passes values and rejects with the original error',async()=>{
  assert.equal(await audioDeadline(Promise.resolve(42),'device',30),42);
  await assert.rejects(audioDeadline(Promise.reject(Error('device gone')),'device',100),/device gone/);
});
test('nonresponsive APIs time out and abort wins over late success',async()=>{
  await assert.rejects(audioDeadline(new Promise(()=>{}),'processor',10),/processor timed out/);
  const a=new AbortController();
  const work=audioDeadline(Promise.resolve(1),'work',100,a.signal);
  a.abort(Error('cancelled'));
  await assert.rejects(work,/cancelled/);
});
test('resume starts synchronously and verifies actual clock progress',async()=>{
  let called=false;
  const ctx={state:'suspended',currentTime:0,resume(){called=true;this.state='running';setTimeout(()=>this.currentTime=.002,4);return Promise.resolve();}};
  const task=resumeAudio(ctx,500);
  assert.ok(called);
  await task;
  assert.ok(ctx.currentTime>0);
});
test('a fulfilled resume and a stationary clock cannot pass startup',async()=>{
  for(const state of ['running','suspended','interrupted','closed'])
    await assert.rejects(resumeAudio({state,currentTime:12,resume:async()=>{}},10),/clock|closed/);
  await assert.rejects(resumeAudio({state:'suspended',currentTime:0,resume:()=>new Promise(()=>{})},10),/activation timed out/);
});
test('microphone leases override nested playback and restore the original category',()=>{
  const nav=global.navigator;
  const s={type:'ambient'};
  Object.defineProperty(nav,'audioSession',{value:s,configurable:true});
  try {
    const play=audioLease();assert.equal(s.type,'playback');
    const end=audioLease(true);const end2=audioLease(true);const another=audioLease();
    assert.equal(s.type,'play-and-record');
    end();end();another();assert.equal(s.type,'play-and-record');
    end2();assert.equal(s.type,'playback');
    play();assert.equal(s.type,'ambient');
    Object.freeze(s);
    audioLease()();
    assert.equal(capabilities().audioSession,'ambient');
  } finally {delete nav.audioSession;}
});
test('processor failures are scoped to a context, latched and cancel pending work',async()=>{
  const ctx={},calls=[];
  const guard=new AudioGuard(ctx,(...args)=>calls.push(args));
  const pending=audioDeadline(new Promise(()=>{}),'init',1000,guard.signal);
  const node=Object.assign(new EventTarget(),{context:ctx});
  watchProcessor(node,'Monitor');
  node.dispatchEvent(new Event('processorerror'));
  node.dispatchEvent(new Event('processorerror'));
  await assert.rejects(pending,/Monitor stopped/);
  assert.equal(calls.length,1);assert.equal(calls[0][0],'failed');
  guard.close();
  const other=new AudioGuard(ctx,()=>assert.fail('stale callback'));
  node.dispatchEvent(new Event('processorerror'));
  other.close();
});
test('interruption is delivered once, resumes cleanly, disposal removes listeners',()=>{
  const ctx=Object.assign(new EventTarget(),{state:'running',currentTime:1});
  const events=[];
  const g=new AudioGuard(ctx,s=>events.push(s));
  const change=state=>{ctx.state=state;ctx.dispatchEvent(new Event('statechange'));};
  g.start();change('interrupted');change('interrupted');change('running');g.resumed();
  change('suspended');g.close();change('closed');
  assert.deepEqual(events,['interrupted','suspended']);
});
test('performance adaptation has hysteresis and manual choices take precedence',()=>{
  const b=new LiveBudget();
  for(const t of [0,30,60,130,220])b.sample(t,30);
  assert.equal(b.reduced,false);
  b.sample(300,30);assert.equal(b.reduced,true);assert.equal(b.misses,3);
  assert.equal(b.latePercent,60);
  b.mode='full';assert.equal(b.reduced,false);
  b.mode='automatic';
  for(let i=1;i<100;i++)b.sample(300+i*30,30);
  assert.equal(b.reduced,true);b.sample(3300,30);assert.equal(b.reduced,false);
  assert.equal(b.changes,2);
  b.mode='compatibility';b.reset();assert.equal(b.reduced,true);
});

test('retired processors cannot abort a replacement on the same live device',()=>{
  const ctx={},calls=[];
  const guard=new AudioGuard(ctx,(...args)=>calls.push(args));
  const effect=Object.assign(new EventTarget(),{context:ctx});
  const replacement=Object.assign(new EventTarget(),{context:ctx});
  watchProcessor(effect,'Old');watchProcessor(replacement,'New');
  retireProcessor(effect);
  effect.dispatchEvent(new Event('processorerror'));
  assert.equal(guard.signal.aborted,false);
  replacement.dispatchEvent(new Event('processorerror'));
  assert.equal(calls.length,1);assert.match(calls[0][1],/New stopped/);
  guard.close();
});

test('health separates visible frame stalls, late timers and overdue events across playback sessions',()=>{
  const b=new LiveBudget();
  b.frame(14,false);
  b.frame(30,false);
  b.frame(40,true);
  b.frame(9000,false);
  assert.equal(b.maxFrameGapMs,16);
  b.frame(9204,false);
  assert.equal(b.slowFrames,1);
  assert.equal(b.maxFrameGapMs,204);
  b.sample(200,20);
  b.sample(283.1,20);
  assert.equal(b.maxTimerGapMs,83);
  b.dueNote(-.1);
  b.dueNote(.005);
  assert.equal(b.lateBatches,0);
  b.dueNote(.034);
  b.dueNote(.010);
  assert.equal(b.lateBatches,2);
  assert.equal(b.maxNoteDelayMs,34);
  b.reset();
  b.frame(10000,false);
  b.sample(10000,20);
  assert.deepEqual([b.slowFrames,b.maxFrameGapMs,b.maxTimerGapMs,b.lateBatches,b.maxNoteDelayMs],[0,0,0,0,0]);
});
