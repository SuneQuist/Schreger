const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const load = name => require(path.join(process.env.STUDIO_TEST_BUILD || path.resolve('.test-build'), name));
const { StruckModel } = load('audio/struck-model');
const { STRUCK_FAMILIES, DRUM_TECHNIQUES, defaultStruck, impactFor, readStruck } = load('core/struck');
const rate = 44100;
function channel() {
  const cc = new Int16Array(128);
  cc[7] = 12800; cc[10] = 8192; cc[11] = 16256; cc[74] = 16256;
  return { midiControllers:cc, midiParameters:{pitchWheel:8192, pitchWheelRange:12, pressure:0},
    systemParameters:{gain:1,isMuted:false,fineTune:0} };
}
function hit(family, values = {}, seed = 127) {
  return { stringId:'track/voice', seed, duration:.42, struck:{ ...defaultStruck(family), blend:100, ...values } };
}
function signal(stroke, key, velocity = 100, frames = 12000, block = 128, events = [], ch = channel(), clarity) {
  const out = [[new Float32Array(frames),new Float32Array(frames)]];
  const model = new StruckModel(rate);
  model.press(0,key,velocity,stroke,undefined,clarity);
  let frame = 0;
  for (const [at,event] of [...events,[frames]]) {
    while (frame<at) {
      const n = Math.min(block,at-frame);
      model.render([ch],1,new Map(),out,frame,n);
      frame += n;
    }
    event?.(model,ch);
  }
  return out[0][0];
}
function rms(data, i0=0, i1=data.length) {
  let sum = 0;
  for(let i=i0;i<i1;i++) sum += data[i]**2;
  return Math.sqrt(sum / (i1-i0));
}
function amplitude(data,hz) {
  let a = 0, b = 0;
  for (let i=0; i<data.length; i++) {
    a += data[i] * Math.sin(i*2*Math.PI*hz/rate);
    b += data[i] * Math.cos(i*2*Math.PI*hz/rate);
  }
  return 2 * Math.hypot(a,b) / data.length;
}

test('struck settings validate complete independent drum overrides and reject invalid keys or controls',()=>{
  const s = defaultStruck('drums');
  s.overrides = {38:{ ...impactFor(s,38), noise:91, technique:'rim' }};
  const decoded = readStruck(JSON.parse(JSON.stringify(s)));
  assert.deepEqual(decoded,s);
  assert.equal(impactFor(decoded,38).noise,91);
  assert.equal(impactFor(decoded,36).noise,s.noise);
  for (const patch of [{family:'unknown'},{quality:'ultra'},{enabled:1},{pickup:'unknown'},
    {hardness:101},{mass:-1},{blend:22.3},{noise:NaN},{technique:'ghosted'},
    {family:'piano'},{overrides:{42:{}}},{overrides:{38:{...s.overrides[38],technique:true}}}])
    assert.throws(()=>readStruck({...s,...patch}));
  for (const key of ['0.1','01','-1','128','__proto__','length'])
    assert.throws(()=>readStruck({...s,overrides:{[key]:s.overrides[38]}}));
});

test('all struck families have exact bypass, seeded block-independent response and continuous blend',()=>{
  for (const name of STRUCK_FAMILIES) {
    const key = name === 'drums' ? 38 : 57;
    const full = signal(hit(name),key);
    assert.ok(full.every(Number.isFinite));
    assert.ok(rms(full)>.001,name);
    assert.deepEqual(full,signal(hit(name),key,100,12000,73));
    assert.notDeepEqual(full,signal(hit(name,{},32),key));
    assert.deepEqual(signal(hit(name,{variation:0}),key),signal(hit(name,{variation:0},32),key));
    assert.ok(rms(full) > 2*rms(signal(hit(name),key,32)),name);
    assert.equal(rms(signal(hit(name,{blend:50}),key)),rms(full)/2);
    for(const patch of [{blend:0},{enabled:false}]) assert.equal(rms(signal(hit(name,patch),key)),0);
    assert.equal(rms(signal({...hit(name),sampleOnly:true},key)),0);
    assert.equal(rms(signal(hit(name),key,0)),0);
    const muted = channel();
    muted.midiControllers[11] = 0;
    assert.equal(rms(signal(hit(name),key,100,4000,128,[],muted)),0);
  }
});

test('piano, tine, reed and bell keep a tuned fundamental, follow pitch bend and differ in upper modes',()=>{
  const tones = [hit('piano'), hit('keys'), hit('keys',{pickup:'reed'}), hit('metal')];
  for (const s of tones) {
    const x = signal(s,69);
    assert.ok(amplitude(x,440) > 3*amplitude(x,448));
    const bent = channel(); bent.midiParameters.pitchWheel += 4096;
    const y = signal(s,69,100,12000,128,[],bent);
    assert.ok(amplitude(y,440*Math.SQRT2) > 3*amplitude(y,440));
  }
  assert.ok(amplitude(signal(tones[1],69),880)>1.5*amplitude(signal(tones[2],69),880));
  const soft = signal(hit('piano',{hardness:0}),69), hard = signal(hit('piano',{hardness:100}),69);
  assert.ok(amplitude(hard,1320)/amplitude(hard,440) > 1.5*amplitude(soft,1320)/amplitude(soft,440));
});

test('damper loss follows pedal travel and soft pedal lowers hammer output',()=>{
  for (const name of ['piano','keys']) {
    function tail(pedal) {
      const ch=channel(); ch.midiControllers[64] = pedal;
      const x=signal(hit(name),60,100,18000,128,[[2000,m=>m.lift(0,60)]],ch);
      return rms(x,9000);
    }
    assert.ok(tail(0)<tail(8128) && tail(8128)<tail(16256));
    const soft = channel(); soft.midiControllers[67]=16256;
    assert.ok(rms(signal(hit(name),60,100,12000,128,[],soft))<.8*rms(signal(hit(name),60)));
  }
});

test('drum kit has per-key voicing and techniques, residual energy and open-hat choke',()=>{
  const normal = hit('drums');
  const snare = signal(normal,38);
  const local = hit('drums',{overrides:{38:{...impactFor(normal.struck,38),character:0}}});
  assert.notDeepEqual(snare,signal(local,38));
  assert.deepEqual(signal(normal,36),signal(local,36));
  const levels = DRUM_TECHNIQUES.map(({id})=>rms(signal(hit('drums',{technique:id}),38)));
  assert.equal(new Set(levels).size,DRUM_TECHNIQUES.length);
  const x = signal(normal,46,100,18000,128,[[3000,m=>m.press(0,42,90,normal)]]);
  assert.ok(rms(x,12000) < rms(signal(normal,46,100,18000),12000) * .1);
  const repeat = signal(normal,38,100,10000,128,[[500,m=>m.press(0,38,100,normal)]]);
  assert.notDeepEqual(repeat.subarray(500), snare.subarray(0,9500));
});

test('polyphonic strikes route by channel, bound resonator counts and decay cleanly',()=>{
  const channels = [channel(),channel()], slots = new Map([[1,1]]);
  const buffers = () => [[new Float32Array(512),new Float32Array(512)],[new Float32Array(512),new Float32Array(512)]];
  const m = new StruckModel(48000);
  m.press(1,38,127,hit('drums'));
  const out = buffers();
  m.render(channels,1,slots,out,0,512);
  assert.equal(rms(out[0][0]),0);
  assert.ok(rms(out[1][0])>0);
  m.clear(1);
  assert.equal(m.size,0);
  for(let i=0;i<80;i++) {
    const s = hit(STRUCK_FAMILIES[i%4],{quality:'high',damping:0,hardness:100,mass:100,character:100,noise:100});
    m.press(i%2,i+20,127,s);
  }
  assert.equal(m.size,64);
  const loud = buffers();
  m.render(channels,1,slots,loud,0,512);
  assert.ok(loud.flat().every(buf=>buf.every(Number.isFinite)));
  m.clear(1);m.clear(0);
  m.press(1,45,103,hit('keys'));
  m.lift(1,45);
  for(let i=0;i<120 && m.size;i++) m.render(channels,1,slots,out,0,512);
  assert.equal(m.size,0);
});

test('model clarity preserves non-kit voices and cymbals and gives the drum contact more definition',()=>{
  const render=(key,amount,family='drums',block=128)=>{
    const ch=channel();
    ch.midiControllers[74]=8192;
    return signal(hit(family),key,100,4096,block,[],ch,amount);
  };
  const attackEnergy=data=>data.subarray(1,240).reduce((sum,v,i)=>sum+(v-data[i])**2,0);
  for(const key of [35,36,38,40]) {
    const original=render(key),clear=render(key,.65);
    assert.deepEqual(original,render(key,0));
    assert.deepEqual(clear,render(key,.65,'drums',47));
    assert.ok(attackEnergy(clear)>attackEnergy(original));
    assert.deepEqual(render(key,1,'piano'),render(key,0,'piano'));
  }
  for(const key of [37,39,41,42,49]) assert.deepEqual(render(key,1),render(key,0));
});
