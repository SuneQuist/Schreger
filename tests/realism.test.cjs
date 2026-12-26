const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const load = name => require(path.join(process.env.STUDIO_TEST_BUILD || path.resolve('.test-build'), name));
const { createProject, makeNote, parseProject, PPQ } = load('core/project');
const { natural, straight, cleanMix, profiles } = load('core/mix');
const { performanceFor } = load('audio/feel');
const { buildPlan, attackVelocity, attackAttenuation } = load('audio/plan');
const { shapeVoices } = load('audio/voice-touch');
const { Mechanics } = load('audio/mechanics');
const { StudioDSP } = load('audio/studio-dsp');

function example() {
  const p = createProject(), t = p.tracks[0];
  p.seed = 7;
  t.id = 'keys';
  t.feel = { ...natural };
  t.notes = [0, 1, 50, 95, 96, 127].map((v, i) => ({...makeNote(60, i * PPQ, PPQ / 2, v), id: 'key' + i}));
  return { p, t };
}

test('performance and studio settings round-trip, reject invalid settings and leave old projects unchanged', () => {
  const old = createProject();
  assert.deepEqual(parseProject(JSON.stringify(old)), old);
  const { p, t } = example();
  t.mixEffects = { ...cleanMix, noise: 32, profile: 'bow', brightness: 25, tail: 42, harmonics: 60, cabinet: 13, room: 20 };
  p.mixEffects = { ...cleanMix, hiss: 5, wow: 12, flutter: 6, room: 4, crosstalk: 2, mic: 18 };
  assert.deepEqual(parseProject(JSON.stringify(p)), p);
  for (const [object, key, bad] of [[t.feel,'timing',21],[t.feel,'start',-1],[t.mixEffects,'noise',101],
    [t.mixEffects,'profile','invalid'],[p.mixEffects,'hiss',-1],[p.mixEffects,'noise',5],[t.mixEffects,'wow',5]]) {
    const saved = object[key];
    object[key] = bad;
    assert.throws(() => parseProject(JSON.stringify(p)));
    object[key] = saved;
  }
});

test('same seeded attacks in editable playback and WAV, preserving velocity zero, strong accents and duration', () => {
  const { p, t } = example();
  const original = JSON.stringify(p);
  const attacks = editable => buildPlan(p, editable).events.filter(e => e.on && attackVelocity(e))
    .map(e => [e.time, attackVelocity(e), e.touch]);
  assert.deepEqual(attacks(true), attacks(false));
  const rendered = attacks(false);
  assert.equal(rendered.length, 5);
  for (let i=0; i<rendered.length; i++) {
    const [time, velocity, touch] = rendered[i];
    assert.ok(velocity >= 1 && velocity <= 127 && Math.abs(velocity-t.notes[i+1].velocity) <= 5);
    assert.ok(Math.abs(time - .5*(i+1)) <= .005);
    for (const key of Object.keys(natural)) assert.ok(Math.abs(touch[key]) <= natural[key]);
  }
  const plan = buildPlan(p);
  for (let i=0; i<plan.events.length; i+=2)
    assert.ok(Math.abs(plan.events[i+1].time - plan.events[i].time - .25) < 1e-8);
  assert.equal(JSON.stringify(p), original);
  t.feel.pitch = 0;
  assert.equal(attacks(false)[2][0], rendered[2][0]);
  p.seed++;
  assert.notEqual(attacks(false)[2][0], rendered[2][0]);
});

test('timing jitter respects simultaneous automation, preserves pitch bends and does not change note data', () => {
  const { p, t } = example();
  t.automation = ['pitch','tone','attack'].map(parameter => ({ parameter, tick: PPQ, value: 1, curve: 'step' }));
  const base = buildPlan({...p, tracks:[{...t,feel:undefined}]}).events.filter(e => e.control);
  for (let seed = 0; seed < 30; seed++) {
    const events = buildPlan({...p,seed}).events;
    assert.deepEqual(events.filter(e => e.control), base);
    assert.ok(events.find(e => e.on).time >= .5);
  }
});

test('split fade blends two layers around the written velocity, while hard splits stay stable under variation', () => {
  const { p, t } = example();
  t.variation = { mode:'velocity', threshold:96, alternate:{ name:'B', bankMSB:0, bankLSB:0, program:1 } };
  const audible = plan => plan.events.filter(e => e.on && attackVelocity(e));
  const hard = buildPlan(p,true);
  assert.deepEqual(audible(hard).map(e => hard.lanes[e.lane].track.instrument.program), [0,0,0,1,1]);
  t.variation.fade = 10;
  assert.deepEqual(parseProject(JSON.stringify(p)), p);
  const events = audible(buildPlan(p));
  assert.equal(events.length, 7);
  for (const velocity of [95,96]) {
    const pair = events.filter(e => e.velocity === velocity);
    assert.equal(pair.length, 2);
    assert.equal(attackVelocity(pair[0]),attackVelocity(pair[1]));
    const power = pair.reduce((sum,e) => sum + 10 ** (-attackAttenuation(e) / 100),0);
    assert.ok(Math.abs(power - 1) < 1e-8);
  }
});

test('voice offsets copy the generator array, keep zero-time envelopes and protect stereo transients', () => {
  const g = new Int16Array(64);
  g[34] = -32768;
  g[8] = 10000;
  const make = () => ({ generators:g, sampleData:new Float32Array(512), sample:{sampleRate:48000},loopStart:128 });
  const a = make(), b = make();
  b.sampleData[18] = .2;
  const touch = { ...natural, start:2, seed:18 };
  const [v,w] = shapeVoices([a,b],{ touch, attenuation:30 });
  assert.equal(v.generators[0],10);
  assert.equal(w.generators[0],10);
  assert.equal(v.generators[34], -32768);
  assert.ok(v.generators[36] > 0 && v.generators[38] > 0 && v.generators[8] > 10000);
  assert.equal(v.generators[52],3);
  assert.equal(v.generators[48],30);
  assert.equal(g[52],0);
  assert.equal(g[0],0);
  a.sampleData[0]=1;
  assert.equal(shapeVoices([a,b],{touch, attenuation:0})[0].generators[0],0);
  assert.equal(performanceFor(straight, 6, 'n', 1).start,0);
});

function friction(profile, velocity, sample, held=true) {
  const m = new Mechanics(48000, { ...cleanMix, profile, noise:70 });
  const l = new Float32Array(8192).fill(sample);
  const r = new Float32Array(l.length);
  m.press(60,velocity,42);
  m.process(l.subarray(0,1024),r.subarray(0,1024));
  if (!held) m.lift(60);
  m.process(l.subarray(1024),r.subarray(1024));
  assert.ok(r.every(v => v===0));
  return l;
}

test('all noise profiles follow signal, stereo, velocity and contact duration', () => {
  const power = x => x.reduce((s,n) => s+(n-.25)**2,0);
  for (const p of profiles) {
    assert.ok(friction(p,127,0).every(v=>v===0));
    const loud = friction(p,127,.25);
    assert.deepEqual(loud,friction(p,127,.25));
    assert.ok(power(loud)>power(friction(p,30,.25)));
    assert.notDeepEqual(loud,friction(p,127,.25,false));
  }
  assert.ok(power(friction('breath',110,.25).slice(-2000))>power(friction('hammer',110,.25).slice(-2000)));
});

test('recording processor has exact bypass, seeded hiss only during transport, and silent stop and mute', () => {
  const dsp = new StudioDSP(48000);
  const render = (signal=0) => {
    const a = new Float32Array(1024).fill(signal), b = new Float32Array(1024);
    dsp.process(a,b,a,b,0);
    return a;
  };
  assert.ok(render(.25).every(v=>v===.25));
  dsp.update({ settings:{...cleanMix,hiss:32} });
  assert.ok(render().every(v=>!v));
  const transport = { seed:7,start:0,volume:.7 };
  dsp.update({ transport });
  const first = render();
  assert.ok(first.some(v=>v!==0));
  dsp.update({ transport });
  assert.deepEqual(render(),first);
  dsp.update({ volume:0 });
  assert.ok(render().every(v=>!v));
  dsp.update({ stop:true,volume:1 });
  assert.ok(render().every(v=>!v));
});

test('each colour and space control changes an input signal and stays finite', () => {
  for (const key of ['cabinet','harmonics','room','mic','crosstalk','wow','flutter']) {
    const dsp = new StudioDSP(48000);
    dsp.update({ transport:{start:0,seed:1,volume:1},settings:{...cleanMix,[key]:80} });
    const signal = Float32Array.from({ length:6000 },(_,i)=>Math.sin(i*.05)*.35);
    const out = new Float32Array(6000), right = new Float32Array(6000);
    dsp.process(signal,new Float32Array(6000),out,right,0);
    assert.notDeepEqual(out,signal,key);
    assert.ok(out.every(Number.isFinite) && right.every(Number.isFinite));
    if (key==='crosstalk'||key==='room') assert.ok(right.some(v=>v!==0));
  }
});
