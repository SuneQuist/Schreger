const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const build=process.env.STUDIO_TEST_BUILD || path.resolve('.test-build');
const {describeSpectrum,compareSpectrum,spectrumEdges}=require(path.join(build,'audio/match-spectrum.js'));
const {inspectStage}=require(path.join(build,'audio/inspection-analysis.js'));

function clip({rate=48000,seconds=.224,level=1,hz=6250,tail=.5,delay=0,treble=.1}={}) {
  const offset=Math.round(delay*rate);
  const left=Float32Array.from({length:Math.round(seconds*rate)},(_,i)=>{
    if(i<offset)return 0;
    const t=(i-offset)/rate;
    return level*(.22*Math.cos(2*Math.PI*320*t)+treble*(t<.08?1:tail)*Math.cos(2*Math.PI*hz*t));
  });
  return {rate,left,right:left.map(x=>-x)};
}
const describe=c=>describeSpectrum(c,[{start:0,end:c.left.length/c.rate}]);
const spectrum=c=>describe(c).features[0];
const close=(a,b,tol=1e-10)=>assert.ok(Math.abs(a-b)<tol,a+' vs '+b);

test('the 5–20 kHz decay diagnostic uses the same onset and stereo power as Signal inspection',()=>{
  const c=clip({delay:.003});
  const audio={numberOfChannels:2,sampleRate:c.rate,length:c.left.length,getChannelData:i=>i?c.right:c.left};
  const measure=(startMs,endMs)=>inspectStage({audio},{pitchHz:320,lowHz:5000,highHz:20000,startMs,endMs});
  const p=spectrum(c);
  assert.deepEqual(spectrumEdges,[20,100,250,500,1000,2000,5000,10000,16000,20000]);
  close(p.onsetMs,3);
  assert.ok(p.highReliable);
  close(p.highChangeDb,10*Math.log10(measure(80,180).bandPower/measure(0,40).bandPower));
  close(p.highChangeDb,-6.02,.08);
  close(p.shares.reduce((a,b)=>a+b),1);
  assert.deepEqual(p.phases.map(x=>x.name),['impact','attack','early','sustain','late']);
  assert.ok(p.rolloffHz>6000 && p.rolloffHz<6500);
  assert.ok(p.centroidHz>320 && p.centroidHz<p.rolloffHz);
});

test('the high band can fade independently of the attack, and the whole-note comparison penalizes over-brightening',()=>{
  const a=describe(clip()), b=describe(clip({tail:1})), c=describe(clip({hz:12000}));
  const phase=(profile,name)=>profile.features[0].phases.find(x=>x.name===name);
  assert.deepEqual(phase(a,'attack'),phase(b,'attack'));
  assert.ok(phase(b,'sustain').power[6]>3.9*phase(a,'sustain').power[6]);
  assert.ok(compareSpectrum(a,b).temporal>.04);
  assert.ok(compareSpectrum(a,c).balance>.2);
  assert.ok(c.features[0].centroidHz>a.features[0].centroidHz);
  const scaled=describe(clip({level:.125}));
  assert.deepEqual(compareSpectrum(a,scaled),{balance:0,temporal:0,perWindow:[{balance:0,temporal:0}]});
  const otherRate=compareSpectrum(a,describe(clip({rate:44100})));
  assert.ok(otherRate.balance<.01 && otherRate.temporal<.01);
});

test('short, released, low-bandwidth and edge-dominated notes do not claim a reliable 180 ms measurement',()=>{
  const p=spectrum(clip({seconds:.072}));
  assert.equal(p.highChangeDb,null);
  assert.ok(!p.highReliable);
  close(p.phases.at(-1).endMs,72);
  for(const rate of [8000,16000,32000]) {
    const low=spectrum(clip({rate,hz:3000}));
    assert.equal(low.upperHz,rate/2);
    assert.equal(low.highChangeDb,null);
  }
  assert.ok(!spectrum(clip({treble:0})).highReliable);
  const phrase=describeSpectrum(clip({seconds:.48}),[
    {start:0,end:.224,release:.19},{start:.224,end:.48,release:.344}
  ]);
  assert.equal(phrase.features.length,2);
  const [a,b]=phrase.features;
  assert.ok(a.highReliable && !b.highReliable);
  assert.equal(a.phases.at(-1).name,'release');
  close(a.phases.at(-1).startMs,190);
  close(b.phases.at(-1).startMs,120);
  assert.equal(b.highChangeDb,null);
  assert.equal(compareSpectrum(phrase,phrase).temporal,0);
});

test('spectral errors stay finite and bounded on silence, sparse phrases and missing bands',()=>{
  const silent=describe(clip({level:0})), note=describe(clip());
  assert.equal(compareSpectrum(silent,silent).balance,0);
  assert.equal(compareSpectrum(note,silent).temporal,1);
  assert.equal(compareSpectrum(silent,note).balance,1);
  for(const seconds of [.00003,.015,.05,.22,.52]){
    const c=describe(clip({seconds,rate:16000}));
    for(const error of [compareSpectrum(note,c),compareSpectrum(c,note)]) {
      assert.ok(error.temporal>=0 && error.temporal<=1 && error.balance>=0 && error.balance<=1);
    }
    assert.deepEqual(JSON.parse(JSON.stringify(c)),c);
  }
  assert.throws(()=>compareSpectrum(silent,describeSpectrum(clip(),[])),/same note windows/);
  const bad=clip();
  bad.left[30]=NaN;
  assert.throws(()=>describe(bad),/invalid audio/);
});
