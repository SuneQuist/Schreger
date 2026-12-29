const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const build = process.env.STUDIO_TEST_BUILD || path.resolve('.test-build');
const { describeObjectives, compareObjectives, defaultPriorities, objectiveKeys } =
  require(path.join(build, 'audio/match-objectives.js'));

const window = { start:0,end:.224,notes:[{key:43}] };
const single = (key,n=100) => Object.fromEntries(objectiveKeys.map(k=>[k,k===key?n:0]));
function clip(fn,rate=48000) {
  const left=Float32Array.from({ length:Math.round(rate*window.end) },(_,i)=>fn(i/rate,i));
  return { left,right:left.map(x=>-x),rate };
}
const describe = (fn,rate) => describeObjectives(clip(fn,rate),[window]);
const partial = (t,n) => Math.sin(2*Math.PI*98*t*n);
const bass = t => .45*partial(t,1)+.32*partial(t,2);
const high = t => .14*partial(t,29)+.08*partial(t,51)+.035*partial(t,122);

test('inverted stereo, gain and quiet gaps leave an exact null', () => {
  const fn=t=>t<.112 ? bass(t)+high(t) : 0;
  const windows=[{start:0,end:.112},{start:.112,end:.224}];
  const a=describeObjectives(clip(fn),windows);
  const b=describeObjectives(clip(t=>-.125*fn(t)),windows);
  const result=compareObjectives(a,b);
  assert.equal(result.error,0);
  assert.ok(result.perWindow.every(e=>e<1e-8));
  for (const k of objectiveKeys) {
    assert.equal(defaultPriorities[k],50);
    assert.ok(result.components[k]<1e-8,k);
  }
  assert.equal(compareObjectives(a,a).error,0);
});

test('sustained harmonic detail in each upper band matters after a matching strike', () => {
  for (const n of [29,51,122]) {
    const target=describe(t=>bass(t)+.08*partial(t,n));
    const short=describe(t=>bass(t)+.08*partial(t,n)*Math.exp(-Math.max(0,t-.05)*70));
    const result=compareObjectives(target,short);
    assert.ok(result.components.attack<1e-6);
    assert.ok(result.components.brightness>.15);
    assert.ok(result.components.decay>.04);
    assert.ok(result.components.harmonics>.03);
  }
});

test('distinguish the fundamental, same-band partials and mechanical contact noise', () => {
  const ref=describe(t=>bass(t)+.15*partial(t,25));
  const other=describe(t=>bass(t)+.15*partial(t,28));
  assert.ok(compareObjectives(ref,other).components.harmonics>.1);
  assert.ok(compareObjectives(ref,describe(t=>.4*partial(t,2))).components.fundamental>.5);
  let seed=4321;
  const noisy=describe(t=>bass(t)+.15*partial(t,25)+(.5-(seed=(seed*16807)%2147483647)/2147483647)*Math.exp(-t*14));
  const {components}=compareObjectives(ref,noisy);
  assert.ok(components.noise>.25 && components.attack>.15);
});

test('weighting is independent of level and reuses supplied PCM comparisons', () => {
  const a=describe(bass), b=describe(t=>bass(t)+high(t));
  const wave={correlation:-.75,lagMs:2,envelopeError:.6};
  const result=compareObjectives(a,b,{...single('waveform'),envelope:50},wave);
  assert.equal(result.components.waveform,.25);
  assert.equal(result.perComponent[0].envelope,.6);
  assert.ok(Math.abs(result.error-(.25+.3)/1.5)<1e-9);
  assert.equal(compareObjectives(a,b,single('attack',0)).error,0);
  assert.equal(compareObjectives(a,b,single('brightness')).error,result.components.brightness);
});

test('silence cannot win and brief, unequal-rate windows stay finite', () => {
  const a=describe(bass), silent=describe(()=>0);
  assert.equal(compareObjectives(silent,silent).error,0);
  assert.equal(compareObjectives(a,silent).error,1);
  assert.equal(compareObjectives(a,describe(t=>bass(t)*1e-8)).error,1);
  const loud=describe(t=>bass(t)+high(t),44100);
  const windows=[{start:0,end:.004},{start:.004,end:.05},{start:.05,end:.224}];
  const result=compareObjectives(describeObjectives(a.clip,windows),describeObjectives(loud.clip,windows));
  assert.equal(result.perComponent.length,3);
  assert.ok(result.perWindow.every(e=>e>=0 && e<=1));
  assert.throws(()=>compareObjectives(a,describeObjectives(loud.clip,windows)),/same note windows/);
});

test('isolated attacks and bodies use the same onset while PCM and timing retain the delay',()=>{
  const { compareWave }=require(path.join(build,'audio/match-wave.js'));
  const signal=delay=>clip((_,i)=>{
    const t=(i-delay)/48000;
    return t<0||t>=.17 ? 0 : .21*Math.cos(t*2*Math.PI*390)+.07*Math.cos(t*2*Math.PI*7100)*Math.exp(-t*48);
  });
  const a=describeObjectives(signal(48),[window]);
  const b=describeObjectives(signal(216),[window]);
  const result=compareObjectives(a,b);
  for (const key of ['attack','fundamental','harmonics','noise','decay','brightness','ring'])
    assert.equal(result.components[key],0,key);
  assert.equal(result.phases.perWindow[0].onsetDeltaMs,3.5);
  assert.equal(compareWave(a.features[0].part,b.features[0].part).lagMs,3.5);
  assert.equal(compareObjectives(a,b,single('timing')).error,3.5/20);
  assert.equal(compareObjectives(a,b,single('attack')).error,0);
  const chord={...window,notes:[{key:43},{key:50}]};
  const notes=[{...window,end:.1},{...window,start:.1}];
  for (const windows of [[chord],notes]) {
    const fixed=describeObjectives(signal(216),windows);
    assert.ok(fixed.phases.features.every(w=>!w.aligned));
    assert.ok(compareObjectives(describeObjectives(signal(48),windows),fixed).components.attack>0);
  }
});

test('early ringing has its own objective and disabling all added priorities restores RC36 weighting',()=>{
  const { compareSpectrum }=require(path.join(build,'audio/match-spectrum.js'));
  const sound=gain=>describe(t=>.2*Math.sin(2*Math.PI*500*t)+.025*Math.cos(2*Math.PI*7500*t)*(t>=.04&&t<.08?gain:1));
  const a=sound(1),b=sound(.5);
  const active=compareObjectives(a,b);
  const early=active.phases.perWindow[0].rows.find(r=>r.name==='early');
  assert.ok(Math.abs(early.high.delta+6.02)<.06);
  assert.equal(active.components.attack,0);
  assert.equal(active.components.timing,0);
  assert.equal(compareObjectives(a,b,single('ring')).error,early.error);
  const broad=compareSpectrum(a.spectrum,b.spectrum).perWindow[0];
  const baseline=compareObjectives(a,b,{ring:0,timing:0,body:0,peaks:0,contact:0});
  assert.equal(baseline.components.temporal,broad.temporal);
  assert.equal(compareObjectives(a,b,single('temporal')).error,broad.temporal);
  assert.equal(active.components.temporal,.4*broad.temporal+.6*active.phases.temporal);
  const previous=['attack','fundamental','harmonics','decay','noise','brightness','waveform','envelope','balance','temporal'];
  const average=previous.reduce((total,k)=>total+baseline.components[k],0)/previous.length;
  assert.ok(Math.abs(baseline.error-average)<1e-12);
  for(const key of previous.filter(k=>k!=='temporal'))
    assert.equal(baseline.components[key],active.components[key],key);
});
