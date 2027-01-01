const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const load = name => require(path.join(process.env.STUDIO_TEST_BUILD || path.resolve('.test-build'), name));
const { StereoProcessor } = load('audio/processing');
const { readProcessing, defaultProcessing, slapEq, slapCompressor, eqResponse, eqCompensation, hasProcessing } = load('core/processing');

const rate = 48000;
const sine = (frequency, peak = .1, hz = rate) => i => peak * Math.sin(i * 2 * Math.PI * frequency / hz);
const near = (x, y, tolerance = .025) => assert.ok(Math.abs(x - y) < tolerance, x + ' versus ' + y);
function feed(processor, count, input, reference, block = 128) {
  const l = new Float32Array(count), r = new Float32Array(count);
  const a = Float32Array.from(l, (_, i) => input(i));
  const b = reference && Float32Array.from(l, (_, i) => reference(i));
  for (let n = 0; n < count; n += block) {
    const source = a.subarray(n, n + block);
    const dry = b?.subarray(n, n + block);
    processor.process(source, source, l.subarray(n, n + block), r.subarray(n, n + block), dry, dry);
  }
  assert.deepEqual(l, r);
  return l;
}

test('Insert settings and slap presets round-trip with strict bounds and independent defaults', () => {
  const s = defaultProcessing(true);
  assert.equal(hasProcessing(s), false);
  s.eq = slapEq(); s.compressor = slapCompressor();
  assert.equal(hasProcessing(s), true);
  assert.deepEqual(s.eq.bands.map(b => b.frequency), [35, 70, 180, 700, 1500, 5000]);
  assert.deepEqual(s.eq.bands.map(b => b.gain), [0, -4, 2, -1, 2, 3]);
  assert.equal(s.compressor.sidechain, 68);
  assert.deepEqual(readProcessing(JSON.parse(JSON.stringify(s)), true), s);
  assert.throws(() => readProcessing(s, false));
  for (const [object, key, value] of [[s.eq, 'enabled', 1], [s.eq, 'bands', []], [s.eq.bands[0], 'type', 'unknown'],
    [s.eq.bands[1], 'frequency', 0], [s.eq.bands[3], 'q', NaN], [s.compressor, 'ratio', .3],
    [s.limiter, 'ceiling', 1], [s.limiter, 'lookahead', 21]]) {
    const original = object[key]; object[key] = value;
    assert.throws(() => readProcessing(s, true));
    object[key] = original;
  }
  s.eq.bands[0].frequency = 5000;
  assert.equal(slapEq().bands[0].frequency, 35);
});

test('Disabled chains are sample-transparent with and without metering', () => {
  const signal = sine(997, 1.1);
  const p = new StereoProcessor(rate);
  p.set(defaultProcessing(true));
  const left = feed(p, 8192, signal);
  assert.deepEqual(left, Float32Array.from(left, (_, i) => signal(i)));
  assert.equal(p.meters().clipping, true);
  p.monitoring = false;
  p.set(undefined);
  assert.deepEqual(feed(p, 8192, signal), left);
  assert.equal(p.meters().peak, -Infinity);
  p.monitoring = true;
  assert.equal(p.meters().integrated, -Infinity);
});

test('All six EQ filter types agree with the plotted coefficients and compensation', () => {
  const s = defaultProcessing(), eq = s.eq;
  eq.enabled = true;
  for (const type of ['bell', 'lowshelf', 'highshelf', 'lowpass', 'highpass', 'notch']) {
    eq.bands[2] = { enabled: true, type, frequency: 850, gain: 5, q: .7 };
    const p = new StereoProcessor(rate);
    p.set(s);
    feed(p, 4800, sine(1000)); p.meters();
    feed(p, 4800, sine(1000));
    const m = p.meters();
    near(m.rms + 23.0103, eqResponse(eq, 1000, rate));
    eq.bands[2].enabled = false;
    near(eqResponse(eq, 1000), 0);
  }
  eq.bands[2] = { enabled: true, type: 'bell', frequency: 1000, gain: 10, q: .5 };
  eq.autoGain = true;
  assert.ok(eqCompensation(eq) < -1);
  eq.enabled = false;
  near(eqCompensation(eq), 0);
});

test('Linked compressor uses a detector-only high-pass and supports parallel dry mix', () => {
  function run(sidechain, mix) {
    const p = new StereoProcessor(rate);
    p.set({ ...defaultProcessing(), compressor: { ...slapCompressor(), sidechain, mix, attack: .1, threshold: -26 } });
    feed(p, 24000, sine(40, .65)); p.meters();
    feed(p, 12000, sine(40, .65));
    return p.meters();
  }
  const full = run(0, 100), high = run(800, 100), dry = run(0, 0), half = run(0, 50);
  assert.ok(full.compressorReduction > 12);
  assert.ok(high.compressorReduction < 1);
  assert.ok(dry.rms > half.rms && half.rms > full.rms);
  near(high.rms, dry.rms, .15);
});

test('Dynamics meters sample each stage after EQ and before the limiter', () => {
  const p = new StereoProcessor(rate), settings = defaultProcessing(true);
  settings.eq.enabled = true;
  Object.assign(settings.eq.bands[2], { frequency: 1000, gain: 6 });
  Object.assign(settings.compressor, { enabled: true, ratio: 1, makeup: 3 });
  Object.assign(settings.limiter, { enabled: true, ceiling: -1, threshold: -20 });
  p.set(settings);
  feed(p, 9600, sine(1000)); p.meters();
  feed(p, 9600, sine(1000));
  const m = p.meters();
  near(m.inputPeak, -20); near(m.compressorInput, -14);
  near(m.compressorOutput, -11); near(m.limiterInput, -11);
  near(m.outputPeak, -1.1, .05);
  assert.equal(p.meters().compressorOutput, -Infinity);
});

test('K-weighted level reference at several rates, short-term, integrated gating, silence, reset', () => {
  for (const hz of [44100, 48000]) {
    const p = new StereoProcessor(hz);
    feed(p, hz * 3, sine(1000, .1, hz));
    const m = p.meters();
    near(m.peak, -20); near(m.rms, -23.0103);
    for (const value of [m.momentary, m.shortTerm, m.integrated]) near(value, -20, .04);
    feed(p, 2 * hz, sine(1000, .001, hz));
    const quiet = p.meters();
    near(quiet.integrated, -20, .45);
    near(quiet.momentary, -60, .04);
    p.reset();
    feed(p, hz * .5, () => 0);
    assert.equal(p.meters().integrated, -Infinity);
  }
  const hot = new StereoProcessor(rate);
  feed(hot, rate, sine(1000, 10000));
  near(hot.meters().integrated, 80, .05);
});

test('A/B matches the tapped dry reference to measured wet loudness without affecting project controls', () => {
  const p = new StereoProcessor(rate);
  p.monitoring = false;
  feed(p, rate, sine(1000, .1), sine(1000, .025));
  p.monitoring = true;
  p.compare(true);
  feed(p, rate, sine(1000, .1), sine(1000, .025)); p.meters();
  feed(p, 9600, sine(1000, .1), sine(1000, .025));
  const m = p.meters();
  near(m.matchGain, 12.041, .05);
  near(m.peak, -20, .05);
});

test('True peak sees intersample energy and the limiter bounds it across lookahead and block sizes', () => {
  const wave = i => 1.3 * Math.sin(Math.PI * .25 + i * Math.PI / 2);
  const raw = new StereoProcessor(rate);
  feed(raw, 8000, wave);
  const unprocessed = raw.meters();
  assert.ok(unprocessed.peak < 0 && unprocessed.truePeak > 2);
  for (const lookahead of [0, 4, 20]) {
    const s = defaultProcessing(true);
    Object.assign(s.limiter, { enabled: true, lookahead, release: 5, input: 6 });
    const p = new StereoProcessor(rate);
    p.set(s);
    const signal = i => i % 1777 === 0 ? 13 : wave(i);
    const limited = feed(p, 24000, signal);
    const m = p.meters();
    assert.ok(m.limiterReduction > 12);
    assert.ok(m.peak <= -1 && m.truePeak <= -1, String(m.truePeak));
    assert.equal(m.clipping, false);
    p.reset(); p.monitoring = false;
    assert.deepEqual(feed(p, limited.length, signal, undefined, 73), limited);
  }
});

test('Changing live settings and bypass settles without dropping audio or leaving non-finite states', () => {
  const p = new StereoProcessor(rate), s = defaultProcessing(true);
  const constant = () => .15;
  feed(p, 256, constant);
  for (let i = 0; i < 20; i++) {
    s.eq.enabled = true;
    Object.assign(s.eq.bands[0], { type: 'bell', frequency: i % 2 ? 80 : 18000, q: 4, gain: i % 2 ? 8 : -8 });
    s.compressor.enabled = i % 2 === 0;
    Object.assign(s.limiter, { enabled: true, lookahead: i });
    p.set(s);
    const out = feed(p, 256, constant);
    assert.ok(out.every(Number.isFinite));
  }
  p.set(undefined);
  const out = feed(p, 10000, constant);
  near(out.at(-1), .15, .0001);
});

test('first offline batch waits for every instrument effect port before rendering',async()=>{
  const { InstrumentRoutes }=load('audio/instrument-routes');
  const { MasterEffects }=load('audio/master-effects');
  const waiting=[];
  const node=()=>({port:{postMessage({type,port}){assert.equal(type,'flush');waiting.push(port);}}});
  const routes=new InstrumentRoutes(node(),{});
  const effects=Object.create(MasterEffects.prototype);
  effects.studio=node();
  effects.stage={inspectionNode:node()};
  routes.inserts.set('bass',{effects});
  let done=false;
  const first=routes.flush(true).then(()=>done=true);
  assert.equal(waiting.length,3);
  const ack=()=>{const p=waiting.shift();p.postMessage(true);p.close();};
  ack();ack();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(done,false);
  ack();await first;
  assert.equal(done,true);
  const next=routes.flush();
  assert.equal(waiting.length,1);
  ack();await next;
});

test('Closing the display keeps PCM, A/B gain, loudness and limiter state exact through edits',()=>{
  for(const hz of [44100,48000,96000]){
    const reference=new StereoProcessor(hz),candidate=new StereoProcessor(hz);
    candidate.truePeakDisplay=false;
    const run=(count)=>{
      const lengths=[128,64,256,47];
      for(let j=0;j<count;j++){
        const n=lengths[j%lengths.length];
        const left=Float32Array.from({length:n},(_,i)=>.71*Math.sin((i+13*j)*.92));
        const right=Float32Array.from(left,x=>x*-.34);
        const dryLeft=Float32Array.from(left,x=>x*.35);
        const dryRight=Float32Array.from(right,x=>x*.57);
        const render=p=>{
          const l=new Float32Array(n),r=new Float32Array(n);
          p.process(left,right,l,r,dryLeft,dryRight);
          return [l,r];
        };
        assert.deepEqual(render(candidate),render(reference));
      }
      const {truePeak,...expected}=reference.meters();
      const {truePeak:hidden,...actual}=candidate.meters();
      assert.equal(hidden,-Infinity);
      assert.ok(Number.isFinite(truePeak));
      assert.deepEqual(actual,expected);
    };
    const settings=defaultProcessing(true);
    for(const p of [candidate,reference])p.set(settings);
    run(350);
    for(const p of [candidate,reference])p.compare(true);
    run(75);
    for(const p of [candidate,reference]){p.compare(false);p.reset();}
    run(20);
    settings.eq=slapEq();
    settings.compressor=slapCompressor();
    Object.assign(settings.limiter,{enabled:true,truePeak:true,input:10,threshold:-16});
    for(const p of [candidate,reference])p.set(settings);
    run(100);
    for(const p of [candidate,reference])p.set(undefined);
    run(15);
    for(const p of [candidate,reference])p.reset();
    run(20);
    candidate.truePeakDisplay=true;
    const wave=i=>1.3*Math.sin(Math.PI*.25+i*Math.PI/2);
    assert.deepEqual(feed(candidate,6000,wave),feed(reference,6000,wave));
    assert.ok(candidate.meters().truePeak>2);
  }
});

test('Overlapping peak displays share the interpolator and release it exactly once',()=>{
  const {ProcessingStage}=load('audio/processing-stage');
  const stage=new ProcessingStage({context:{startRendering(){}},connect(){}},{},{},'insert');
  const sent=[];
  stage.node={port:{postMessage:m=>sent.push(m)}};
  const first=stage.showTruePeak(),second=stage.showTruePeak();
  first();first();
  assert.deepEqual(sent,[{type:'truePeakDisplay',value:true}]);
  second();second();
  const next=stage.showTruePeak();
  next();
  assert.deepEqual(sent.map(m=>m.value),[true,false,true,false]);
});

test('Opening the peak display mid-note recovers the full interpolation history',()=>{
  for(const processing of [false,true]){
    const visible=new StereoProcessor(rate),lazy=new StereoProcessor(rate);
    const s=defaultProcessing(true);
    Object.assign(s.limiter,{enabled:processing,input:4,lookahead:0});
    lazy.truePeakDisplay=false;
    for(const p of [visible,lazy])p.set(s);
    for(const n of [128,77,5,3]){
      const signal=i=>.76*Math.sin(i*.65+n);
      assert.deepEqual(feed(lazy,n,signal,signal,n),feed(visible,n,signal,signal,n));
    }
    visible.meters();lazy.meters();
    lazy.truePeakDisplay=true;
    for(let i=0;i<20;i++){
      const signal=()=>.001;
      assert.deepEqual(feed(lazy,1,signal),feed(visible,1,signal));
      assert.deepEqual(lazy.meters(),visible.meters());
    }
  }
});
