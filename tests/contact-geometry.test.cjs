const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const load = name => require(path.join(process.env.STUDIO_TEST_BUILD || path.resolve('.test-build'), name));
const {FretContact} = load('audio/fret-contact');
const {BassModel} = load('audio/bass-model');
const {defaultFrets, defaultVibration, FRET_MATERIALS} = load('core/physical');
const {frettedPreset} = load('core/modelling');
const {DEFAULT_ARTICULATION} = load('core/articulation');

function fixture({rate=44100, fret=0, evolving=true, observe=true, material='steel'}={}) {
  const ratios = Float64Array.from({length:37}, (_,i) => i + 1);
  const c = new FretContact({...defaultFrets(),material}, rate, ratios, .026, fret, 1, 1, 1, 1, evolving, observe);
  c.tune(2 * Math.PI * 98 / rate, 36);
  return c;
}

test('Classic observes its original effective fret. Evolving positions track the sounding length and end of the neck',()=>{
  const classic = fixture({evolving:false}).diagnostics;
  assert.equal(classic.points.length, 1);
  assert.equal(classic.points[0].position, .84);
  assert.equal(classic.points[0].clearance, .026 * .54);
  const {points} = fixture().diagnostics;
  assert.deepEqual(points.map(p => Math.round(-12 * Math.log2(p.position))), [1,3,8]);
  assert.ok(points[0].clearance < points[1].clearance && points[1].clearance < points[2].clearance);
  assert.ok(fixture({fret:12}).diagnostics.points[1].clearance < points[1].clearance);
  assert.equal(fixture({fret:22}).diagnostics.points.length, 1);
  assert.equal(fixture({fret:24}).diagnostics.points.length, 0);
  assert.equal(fixture({observe:false}).diagnostics, undefined);
});

test('A fast approaching mode can graze an Evolving crown even with both sample endpoints below it',()=>{
  const f = fixture({fret:23});
  const [p] = f.diagnostics.points;
  const phase = 1.2;
  const x = Float64Array.of(.028 * Math.cos(phase)), y = Float64Array.of(.028 * Math.sin(phase));
  const initial = y[0];
  const end = x[0]*Math.cos(2*phase) + y[0]*Math.sin(2*phase);
  assert.ok(Math.max(end, x[0]) * Math.sin(Math.PI*p.position) < p.clearance);
  f.tune(2 * phase, 1);
  f.scatter(x,y,1,0);
  assert.equal(f.impacts, 1);
  assert.ok(f.diagnostics.maxImpulse > 0 && p.minGap < 0);
  assert.ok(Math.abs(y[0]) < initial);
});

test('Simultaneous crowns conserve modal work plus stored and dissipated energy across material and sample-rate changes',()=>{
  for (const rate of [22050,44100,48000,96000]) for (const material of FRET_MATERIALS) {
    const f = fixture({rate,material}), d = f.diagnostics;
    const x = new Float64Array(37), y = new Float64Array(37);
    x[0] = -.12;
    const initial = x[0]**2;
    const re = x.map((_,i)=>Math.cos(2*Math.PI*98*(i+1)/rate));
    const im = x.map((_,i)=>Math.sin(2*Math.PI*98*(i+1)/rate));
    // Lossless rotations isolate the irreversible work at contact.
    for (let j=0; j<rate*.025; j++) {
      for (let n=0; n<36; n++) {
        const a = x[n]*re[n] + y[n]*im[n];
        y[n] = y[n]*re[n] - x[n]*im[n];
        x[n] = a;
      }
      f.scatter(x,y,1,.6);
      let energy = 0;
      for (let n=0; n<36; n++) energy += x[n]**2 + y[n]**2;
      assert.ok(Math.abs(energy + d.stored + d.dissipated - initial) < 1e-12);
      assert.ok(energy <= initial + 1e-12);
      assert.equal(y[36], 0);
    }
    assert.ok(d.points.filter(p=>p.impacts).length >= 2);
    assert.equal(d.points.reduce((count,p)=>count+p.impacts,0), f.impacts);
    assert.ok(d.firstMs > 0 && d.dissipated > 0 && d.transferred > 0);
    assert.equal(d.before.length,36);
    assert.equal(d.after.length,36);
    assert.ok(d.before[0] > d.after[0] && d.after.slice(1).some(v=>v>0));
  }
});

function strike({kind='pop', velocity=98, action=43, direction=72, impact=50, enabled=true, displacement=50}={}) {
  const p = frettedPreset('bass');
  p.vibration = defaultVibration();
  p.strings.action = action;
  Object.assign(p.frets, {enabled,direction});
  Object.assign(p.contact, {impact,displacement});
  const settings = {...DEFAULT_ARTICULATION, variation:0, blend:100, physical:p};
  const model = new BassModel(44100);
  const pair = () => [new Float32Array(4000),new Float32Array(4000)];
  const tap = {free:pair(), vibration:pair(), pickup:pair(), excitation:[]};
  const cc = new Int16Array(128);
  cc[7]=12800; cc[10]=8192; cc[11]=16256; cc[74]=8192;
  const channel = {midiControllers:cc,systemParameters:{gain:1,isMuted:false,fineTune:0},
    midiParameters:{pitchWheel:8192,pitchWheelRange:48,pressure:0}};
  model.press(0,43,velocity,{kind,open:43,fret:0,seed:1,duration:.2,stringId:'g/0',settings},undefined,tap);
  model.render([channel],1,new Map(),[pair()],0,4000,tap);
  return tap.excitation[0];
}

test('Open-string clearances explain missed contacts, and neither a Pop nor a Slap forces an impact',()=>{
  for (const kind of ['pop','slap']) {
    const hard = strike({kind,velocity:124,action:15});
    assert.ok(hard.impacts > 0 && hard.diagnostics.contact.maxImpulse > 0);
    const soft = strike({kind,velocity:40});
    assert.equal(soft.impacts,0);
    assert.ok(soft.diagnostics.contact.points.every(p =>
      Math.abs(p.clearance - p.maxDisplacement - p.minGap) < 1e-12 && p.minGap > 0));
    assert.deepEqual(soft.diagnostics.contact.before,[]);
    assert.equal(soft.diagnostics.contact.firstMs,undefined);
    assert.equal(strike({kind,action:100,velocity:124}).impacts,0);
    assert.equal(strike({kind,direction:0}).impacts,0);
    assert.equal(strike({kind,displacement:0}).impacts,0);
    assert.equal(strike({kind,enabled:false}).diagnostics.contact,undefined);
    assert.equal(strike({kind,impact:0}).diagnostics.contact,undefined);
  }
});
