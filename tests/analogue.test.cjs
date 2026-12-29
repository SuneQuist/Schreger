const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const load = name => require(path.join(process.env.STUDIO_TEST_BUILD || path.resolve('.test-build'), name));
const { StudioDSP } = load('audio/studio-dsp');
const { cleanMix, hasEffects, analogueControls } = load('core/mix');
const { createProject, parseProject } = load('core/project');
const { matchFields, panelLock, isLocked } = load('audio/match-fields');
const { searchSettings, settingIndex } = load('ui/sound-search');

const fx = { ...cleanMix, transformer:80, grain:40, drift:90 };
const sine = (hz, level, n=48000) => Float32Array.from({length:n}, (_,i) => level*Math.sin(2*Math.PI*hz*i/48000));
function run(dsp, a, b=a, size=a.length, offset=0) {
  const l = new Float32Array(a.length), r = new Float32Array(a.length);
  for (let i=0; i<a.length; i+=size) {
    const part = x => x.subarray(i,i+size);
    dsp.process(part(a), part(b), part(l), part(r), i+offset);
  }
  return [l,r];
}

test('analogue texture is optional, instrument-only and persists within validated limits', () => {
  const score = createProject(), track = score.tracks[0];
  const save = () => parseProject(JSON.stringify(score));
  assert.deepEqual(save(), score);
  track.mixEffects = fx;
  assert.deepEqual(save(), score);
  for (const key of analogueControls) {
    for (const value of [-1, 101, '70']) {
      track.mixEffects = { ...cleanMix, [key]:value };
      assert.throws(save);
    }
    track.mixEffects = { ...cleanMix, [key]:100 };
    assert.deepEqual(save(), score);
    score.mixEffects = track.mixEffects;
    assert.throws(save);
    delete score.mixEffects;
  }
});

test('each colour needs signal, respects hard pan and returns to exact bypass at zero', () => {
  const a = sine(260,.31,9000), silent = new Float32Array(a.length);
  for (const key of analogueControls) {
    const dsp = new StudioDSP(48000), settings = { ...cleanMix,[key]:100 };
    assert.ok(hasEffects(settings));
    dsp.update({settings});
    assert.deepEqual(run(dsp,silent),[silent,silent]);
    const [l,r] = run(dsp,a,silent);
    assert.deepEqual(r,silent);
    assert.notDeepEqual(l,a);
    assert.ok(l.every(Number.isFinite));
    assert.deepEqual(run(dsp,silent),[silent,silent]);
    const off = {...settings,[key]:0};
    assert.ok(!hasEffects(off));
    dsp.update({settings:off});
    assert.deepEqual(run(dsp,a),[a,a]);
  }
});

test('stereo texture is reproducible with pre-roll, changing block sizes and transport resets', () => {
  const first = new StudioDSP(48000), second = new StudioDSP(48000);
  const a = sine(155,.2), silent = new Float32Array(500);
  for (const dsp of [first,second]) dsp.update({settings:fx});
  run(first,silent);
  const reference = run(first,a,a,128,500);
  assert.deepEqual(reference[0],reference[1]);
  assert.deepEqual(reference,run(second,a,a,257));
  second.update({stop:true});
  assert.deepEqual(reference,run(second,a));
  second.update({transport:{seed:26,start:0,volume:1}});
  assert.notDeepEqual(reference,run(second,a));
});

test('transformer emphasizes the second harmonic, rejects DC and keeps highs out of the shaper', () => {
  function residual(hz,level) {
    const dsp = new StudioDSP(48000), a = sine(hz,level,12000);
    dsp.update({settings:{...cleanMix,transformer:100}});
    const [l] = run(dsp,a);
    return l.slice(6000).map((v,i)=>v-a[i+6000]);
  }
  function amplitude(a,hz) {
    let x = 0, y = 0;
    for (let i=0;i<a.length;i++) {
      const t = 2*Math.PI*hz*i/48000;
      x += a[i]*Math.cos(t); y += a[i]*Math.sin(t);
    }
    return 2*Math.hypot(x,y)/a.length;
  }
  const bass = residual(120,.25);
  assert.ok(amplitude(bass,240) > 3*amplitude(residual(120,.125),240));
  assert.ok(amplitude(bass,0) < .00001);
  assert.ok(amplitude(residual(18000,.8),12000) < .00001);
});

test('Deep only includes active analogue inserts, each searchable and lockable', () => {
  const [track] = createProject().tracks;
  const index = settingIndex('other');
  for (const key of analogueControls) {
    track.mixEffects = { ...cleanMix,[key]:45 };
    const id = 'effects.' + key;
    const find = (depth,scope) => matchFields(track,depth,scope).find(f=>f.id===id);
    const field = find('deep','combined');
    assert.equal(field.panel,'Effects');
    assert.ok(isLocked(field,[panelLock('Effects')]) && isLocked(field,[id]));
    assert.equal(searchSettings(index,field.label)[0].panel,'effects');
    assert.equal(find('deep','notes'),undefined);
    assert.equal(find('detailed','instrument'),undefined);
    track.mixEffects = field.set(track,0).mixEffects;
    assert.equal(find('deep','combined'),undefined);
  }
});
