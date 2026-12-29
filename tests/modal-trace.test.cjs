const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const load = name => require(path.join(process.env.STUDIO_TEST_BUILD || path.resolve('.test-build'), name));
const {StringProbe} = load('audio/string-probe');
const {BassModel} = load('audio/bass-model');
const {frettedPreset} = load('core/modelling');
const {defaultVibration, defaultFrets} = load('core/physical');
const {DEFAULT_ARTICULATION} = load('core/articulation');

const pair = size => [new Float32Array(size), new Float32Array(size)];
function capture(frames) {
  return {free:pair(frames), vibration:pair(frames), pickup:pair(frames), excitation:[]};
}

test('Modal energy uses oscillator coordinates while local displacement divides by the modal frequency ratio', () => {
  const x = Float64Array.of(0, .04, 100), y = Float64Array.of(.03, 0, 100);
  const report = {position:.25, modes:2, partials:[]};
  const subject = new StringProbe(x,y,report,{y,fretEnabled:false});
  subject.tune(100, 2, 44100, Float64Array.of(1,2), Float64Array.of(1,2.1,1.5),
    Float64Array.of(.99,.99,.99), Float64Array.of(1,-1.2));
  const d = report.diagnostics;
  assert.ok(Math.abs(d.initialEnergy-.0025) < 1e-14);
  assert.ok(Math.abs(d.peakDisplacement-.04/2.1) < 1e-14);
  assert.ok(Math.abs(d.peakVelocity-.03/Math.sqrt(2)) < 1e-14);
  assert.equal(d.bandwidthHz,210);
  assert.equal(report.partials[1].weight,-1.2);
  assert.deepEqual(d.frames[0].actual, Float32Array.of(.0009,.0016));
  assert.deepEqual(d.frames[0].free, d.frames[0].actual);
});

test('Time trace follows retuning and contact separately from the free state, without changing its inputs', () => {
  const x = Float64Array.of(.04, .02, 0), y = Float64Array.of(.03, 0, 0);
  const report = {position:.5, modes:2, partials:[]};
  const probe = new StringProbe(x,y,report,{y,fretEnabled:false});
  const harmonics = Float64Array.of(1,31), ratios = Float64Array.of(1,32,1.5);
  const re = Float64Array.of(1,1,1), im = new Float64Array(3);
  const data = capture(100);
  probe.tune(100, 2, 10000, harmonics, ratios, re);
  const d = report.diagnostics;
  y[0] = -.05;
  for(let i=0;i<5;i++) probe.sample(data,i,re,im,x,0,1,1,1,0);
  assert.equal(d.frames[1].ms,.5);
  assert.ok(Math.abs(d.frames[1].actual[0]-.0041) < 1e-9);
  assert.ok(Math.abs(d.frames[1].free[0]-.0025) < 1e-9);
  assert.equal(d.peakVelocity,.05);
  assert.deepEqual(y, Float64Array.of(-.05,0,0));
  assert.deepEqual(x, Float64Array.of(.04,.02,0));
  probe.tune(160,1,10000,harmonics,ratios,re);
  x[1] = 0;
  for(let i=5;i<10;i++) probe.sample(data,i,re,im,x,0,1,1,1,0);
  assert.equal(d.frames[2].fundamental,160);
  assert.equal(d.frames[2].active,1);
  assert.equal(d.frames[2].actual[1],0);
  assert.equal(d.frames[2].free[1],0);
  assert.equal(report.partials[1].hz,3200);
  assert.equal(report.partials[1].n,31);
  assert.deepEqual(d.frames[0].actual, Float32Array.of(.0025,.0004));
});

function render({enabled=true,evolving=true,impact=80,velocity=124,action=5}={}) {
  const rate = 44100, frames = Math.round(rate*.224);
  const model = new BassModel(rate), data = capture(frames), out = [pair(frames)];
  const p = frettedPreset('bass');
  p.frets = {...defaultFrets(),enabled};
  p.vibration = {...defaultVibration(),enabled:evolving};
  p.contact.impact = impact;
  p.strings.action = action;
  p.quality = 'high';
  const settings = {...DEFAULT_ARTICULATION,blend:100,variation:0,physical:p};
  const stroke = {kind:'pop',open:43,fret:0,neighbour:38,seed:1,duration:.224,stringId:'a/0/0',settings};
  const cc = new Int16Array(128);
  cc[7]=12800; cc[10]=8192; cc[11]=16256; cc[74]=8192;
  const channel = {midiControllers:cc,systemParameters:{gain:1,isMuted:false,fineTune:0},
    midiParameters:{pitchWheel:8192,pitchWheelRange:48,pressure:0}};
  model.press(0,43,velocity,stroke,undefined,data);
  model.render([channel],1,new Map(),out,0,frames,data,0);
  return structuredClone(data.excitation[0]);
}

test('String inspection distinguishes omitted Classic modes, a disabled reaction and an unreached crown',()=>{
  const classic = render({evolving:false});
  assert.equal(classic.diagnostics.quality,'high');
  assert.equal(classic.diagnostics.allocated,30);
  assert.equal(classic.partials.at(-1).n,57);
  assert.equal(classic.diagnostics.contact.points.length,1);
  const off = render({enabled:false}).diagnostics;
  assert.equal(off.fretEnabled,false);
  assert.equal(off.contact,undefined);
  const silent = render({impact:0}).diagnostics;
  assert.equal(silent.fretEnabled,true);
  assert.equal(silent.impact,0);
  assert.equal(silent.contact,undefined);
  const gentle = render({velocity:25,action:100});
  assert.equal(gentle.impacts,0);
  assert.ok(gentle.diagnostics.contact.points.every(c=>c.minGap>0));
  assert.equal(gentle.diagnostics.contact.firstMs,undefined);
});

test('An isolated open Pop reports intermodal motion, the first contact episode and a bounded time trace',()=>{
  const strike = render(), d = strike.diagnostics;
  assert.ok(strike.impacts>0);
  const c = d.contact;
  assert.equal(c.points.reduce((v,p)=>v+p.impacts,0),strike.impacts);
  assert.ok(c.firstMs>0 && c.firstMs<224);
  assert.ok(c.maxImpulse>0 && c.dissipated>0);
  assert.equal(c.before.length,strike.modes);
  assert.equal(c.after.length,strike.modes);
  assert.notDeepEqual(c.before,c.after);
  assert.ok(d.frames.length>10 && d.frames.length<200);
  assert.ok(d.frames[0].fundamental>d.frames.at(-1).fundamental);
  assert.notDeepEqual(d.frames.at(-1).actual,d.frames.at(-1).free);
  for(const frame of d.frames) {
    assert.equal(frame.actual.length,strike.modes);
    assert.ok(frame.actual.every(x=>Number.isFinite(x) && x>=0));
    assert.ok(frame.free.every(x=>Number.isFinite(x) && x>=0));
  }
});

