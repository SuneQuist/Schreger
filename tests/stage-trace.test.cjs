const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {masterDelayFrames,inspectTrace}=require(path.join(process.env.STUDIO_TEST_BUILD || path.resolve('.test-build'),'audio/stage-trace.js'));

const sine=(hz,t)=>Math.cos(2*Math.PI*hz*t);
function clip({upper=.2,level=1,delay=0,rate=48000,ms=210}={}){
  const left=Float32Array.from({length:Math.round(ms*rate/1000)+delay},(_,i)=>{
    const t=(i-delay)/rate;
    return t<0?0:level*(.37*sine(100,t)+.3*sine(200,t)+upper*sine(3150,t)+.04*sine(8080,t));
  });
  return {left,right:left.map(x=>-x),rate};
}
const stage=(name,path,clip,latencyFrames=0)=>({name,path,latencyFrames,
  audio:{sampleRate:clip.rate,numberOfChannels:2,getChannelData:i=>i?clip.right:clip.left}});
const trace=stages=>({strike:{startMs:0},stages,attacks:[]});

test('safety delay is independent of gesture and adds only an active limiter',()=>{
  assert.equal(masterDelayFrames(48000),288);
  assert.equal(masterDelayFrames(96000,{limiter:{enabled:false,truePeak:true,lookahead:7}}),576);
  assert.equal(masterDelayFrames(48000,{limiter:{enabled:true,truePeak:true,lookahead:4}}),512);
  assert.equal(masterDelayFrames(48000,{limiter:{enabled:true,truePeak:false,lookahead:4}}),480);
});

test('the trace compensates known latency, preserves gesture and uses one normalization per tap',()=>{
  const ref=clip({delay:80}),tap=clip({delay:288,level:.25}),original=tap.left.slice();
  const report=inspectTrace(ref,trace([
    stage('SoundFont','Sample',clip({delay:96})),
    stage('Final output','Bus',tap,288)
  ]),100);
  const [sample,out]=report.rows;
  assert.equal(report.referenceMs,80/48);
  assert.equal(out.quietMs,0);
  assert.equal(out.delayMs,6);
  assert.equal(sample.mainMs,2);
  assert.ok(Math.abs(out.delta.upper)<1e-8);
  assert.ok(Math.abs(out.readings.upper.rawDb-report.target.readings.upper.rawDb+12.0412)<1e-3);
  assert.deepEqual(tap.left,original);
  assert.ok(!JSON.stringify(report).includes('"left"'));
});

test('the first output-direction gap is located independently on each path',()=>{
  const ref=clip(),weak=clip({upper:.04}),strong=clip({upper:.45});
  const report=inspectTrace(ref,trace([
    stage('Free vibration','Model',strong),stage('String vibration','Model',ref),
    stage('Pickup response','Model',weak),stage('Physical model','Model',weak),
    stage('SoundFont','Sample',weak),stage('Combined signal','Bus',ref),
    stage('Instrument EQ','Bus',weak),stage('Final output','Bus',weak)
  ]),100);
  const upper=report.metrics.find(m=>m.key==='upper');
  assert.ok(upper.final<-10);
  assert.deepEqual(upper.first,['Pickup response','SoundFont','Instrument EQ']);
});

test('the trace refuses missing attacks and unresolved or incomplete readings',()=>{
  const ref=clip(),short=clip({ms:60}),silent=clip({level:0});
  const stages=[stage('Final output','Bus',ref)];
  assert.equal(inspectTrace(ref,{stages,attacks:[]},100),undefined);
  assert.equal(inspectTrace(silent,trace(stages),100),undefined);
  assert.equal(inspectTrace(short,trace(stages),100).rows[0].delta.upper,null);
  assert.equal(inspectTrace(ref,{...trace(stages),releaseMs:10},100).rows[0].delta.developing,null);
  assert.equal(inspectTrace(ref,{...trace(stages),strike:{startMs:0,drum:true}},100).rows[0].delta.octave,null);
  assert.equal(inspectTrace(ref,trace([stage('Final output','Bus',clip({rate:16000}))]),100).rows[0].delta.contact,null);
  assert.equal(inspectTrace(ref,trace([stage('Final output','Bus',silent)]),100).rows[0].delta.upper,null);
});

test('octave companion uses pitch-follow, dispersion, pickup sign and the correct delayed mode age',()=>{
  const ref=clip(),s=trace([stage('Final output','Bus',ref)]);
  s.strike.fingerprint={blend:100,modes:[{hz:2200,db:5,key:43,follow:50}]};
  s.strike.companion={offset:12,interval:12};
  s.attacks=[{key:43,course:1,partials:[{n:16,hz:3205,weight:-1.35}],
    diagnostics:{frames:[{ms:0,fundamental:200},{ms:118,fundamental:196,active:1,actual:[.2]},
      {ms:130,fundamental:192,active:1,actual:[.1]}]}}];
  const result=inspectTrace(ref,s,100);
  const mode=result.modes.find(x=>x.target.label.startsWith('Band 1'));
  assert.ok(Math.abs(mode.target.hz-2200*Math.SQRT2)<1e-8);
  assert.equal(mode.ageMs,118);
  assert.equal(mode.nearest.weight,-1.35);
  assert.equal(mode.nearest.hz,3205*196/200);
  assert.ok(Math.abs(mode.nearest.stretchHz-4.9)<1e-8);
});
