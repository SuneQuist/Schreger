const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const build=process.env.STUDIO_TEST_BUILD || path.resolve('.test-build');
const {captureFingerprint,mergeFingerprints}=require(path.join(build,'audio/fingerprint-analysis.js'));
const {readFingerprint}=require(path.join(build,'core/fingerprint.js'));

const sine=(hz,t)=>Math.sin(Math.PI*2*hz*t);
function clip(fn,rate=48000,seconds=.5) {
  const left=Float32Array.from({length:Math.round(rate*seconds)},(_,i)=>fn(i/rate));
  return {left,right:left.map(x=>-x),rate};
}
function at(fp,hz) {
  const hit=fp.modes.find(m=>Math.abs(m.hz-hz)<4);
  assert.ok(hit,'Missing resonance near '+hz+' Hz');
  return hit;
}
function strike(hz,ms) {
  const base=t=>.2*sine(hz,t);
  const target=t=>base(t)+Math.exp(-t*1000/ms)*(.3*sine(1240,t)+.2*sine(hz*3,t));
  return captureFingerprint(clip(target),clip(base),Math.round(69+12*Math.log2(hz/440)));
}

test('fingerprints measure both channels, correct peaks in either direction and omit audio',()=>{
  const reference=clip(t=>.2*sine(220,t)+.3*sine(915,t));
  const before=clip(t=>.2*sine(220,t)+.3*sine(1810,t),44100);
  const saved=reference.left.slice();
  const result=captureFingerprint(reference,before,57);
  assert.ok(at(result,915).db>6);
  assert.ok(at(result,1810).db< -6);
  assert.equal(result.blend,100);
  assert.deepEqual(result.keys,[57]);
  assert.deepEqual(result,readFingerprint(JSON.parse(JSON.stringify(result))));
  assert.deepEqual(reference.left,saved);
  assert.deepEqual(result,captureFingerprint(reference,before,57));
});

test('recording gain, polarity and sample rate alone do not create a resonance',()=>{
  const signal=t=>.2*sine(220,t)+.3*sine(1240,t);
  assert.deepEqual(captureFingerprint(clip(signal),clip(t=>-.125*signal(t)),57).modes,[]);
  assert.deepEqual(captureFingerprint(clip(signal),clip(signal,44100),57).modes,[]);
});

test('estimate ring time, bandwidth and impact sensitivity from the signal',()=>{
  const transient=at(strike(220,28),660), ring=at(strike(220,200),660);
  assert.ok(transient.decay<55 && ring.decay>155 && ring.decay<260);
  assert.ok(transient.q<ring.q);
  assert.ok(transient.sensitivity>ring.sensitivity);
  assert.ok(ring.follow>95);
});

test('cross-key observations separate fixed body peaks from moving string partials',()=>{
  const a=strike(220,200), b=strike(440,200);
  const original=JSON.stringify([a,b]);
  const merged=mergeFingerprints(a,b);
  assert.equal(merged.count,2);
  assert.deepEqual(merged.keys,[57,69]);
  assert.equal(at(merged,1240).follow,0);
  assert.equal(at(merged,660).follow,100);
  assert.equal(at(merged,660).key,57);
  assert.equal(merged.modes.filter(m=>Math.abs(m.hz-1240)<4).length,1);
  assert.deepEqual(merged,readFingerprint(merged));
  assert.equal(JSON.stringify([a,b]),original);
  const repeated=mergeFingerprints(merged,b);
  assert.deepEqual(repeated.keys,[57,69]);
  assert.equal(repeated.count,3);
  assert.equal(at(repeated,660).follow,100);
});

test('unique modes lose influence while recurring evidence stays within project limits',()=>{
  const a=strike(220,200);
  const b={...a,modes:a.modes.filter(m=>m.hz<1000)};
  const result=mergeFingerprints(a,b);
  assert.equal(at(result,1240).db,at(a,1240).db/2);
  assert.equal(at(result,660).db,at(a,660).db);
  const opposite={...a,modes:a.modes.map(m=>({...m,db:-m.db}))};
  assert.deepEqual(mergeFingerprints(a,opposite).modes,[]);
  const many=clip(t=>Array.from({length:20},(_,i)=>.03*sine((i+2)*220,t)).reduce((x,y)=>x+y,0),16000,.15);
  const full=captureFingerprint(many,clip(t=>.2*sine(220,t),16000,.15),57);
  assert.equal(full.modes.length,10);
  assert.deepEqual(full,readFingerprint(full));
  assert.equal(mergeFingerprints(full,a).modes.length,10);
  assert.throws(()=>mergeFingerprints({...a,count:1_000_000},b),/million/);
});

test('silent or invalid captures are rejected before creating a profile',()=>{
  const x=clip(t=>.3*sine(110,t),16000,.08), zero=clip(()=>0,16000,.08);
  assert.throws(()=>captureFingerprint(zero,x,45),/audible/);
  assert.throws(()=>captureFingerprint(x,zero,45),/audible/);
  assert.throws(()=>captureFingerprint(x,x,128),/note/);
  assert.throws(()=>captureFingerprint({...x,rate:0},x,45),/valid/);
  x.right[0]=NaN;
  assert.throws(()=>captureFingerprint(x,zero,45),/audible/);
});
