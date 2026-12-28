const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=name=>require(path.join(process.env.STUDIO_TEST_BUILD || path.resolve('.test-build'),name));
const {BassModel}=load('audio/bass-model');
const {StringBridge}=load('audio/string-circuit');
const {DEFAULT_ARTICULATION}=load('core/articulation');
const {defaultVibration, pickupPreset, readPhysical}=load('core/physical');
const {frettedPreset}=load('core/modelling');
const {createProject, parseProject}=load('core/project');
const rate=44100;
const cc=new Int16Array(128);
cc[7]=12800; cc[10]=8192; cc[11]=16256; cc[74]=9600;
const channel={midiControllers:cc,systemParameters:{gain:1,isMuted:false,fineTune:0},
  midiParameters:{pitchWheel:8192,pitchWheelRange:48,pressure:0}};
const slots=new Map([[0,0],[1,1]]);
function stroke(kind='slap',open=43,opts={}) {
  const physical={...frettedPreset('bass'),vibration:defaultVibration(),...opts};
  return {kind,open,fret:0,seed:42,duration:1,stringId:'bass/0/'+open,
    settings:{...DEFAULT_ARTICULATION,blend:100,variation:0,physical}};
}
function run(model,count,block=128) {
  const out=[0,1].map(()=>[new Float32Array(count),new Float32Array(count)]);
  for(let i=0;i<count;i+=block) model.render([channel,channel],1,slots,out,i,Math.min(block,count-i));
  return out.map(pair=>pair[0]);
}
function sample(s,v=100,count=16000,block=128) {
  const model=new BassModel(rate);
  model.press(0,s.open+s.fret,v,s);
  return run(model,count,block)[0];
}
function power(x,start=0,end=x.length){
  let sum=0;
  for(let i=start;i<end;i++) sum += x[i]**2;
  return sum/(end-start);
}

test('electric settings and bridge survive native saves, strict validation and full bypass',()=>{
  const project=createProject();
  const s=stroke('pop',43,{electronics:pickupPreset('split')});
  const p=s.settings.physical;
  project.tracks[0].articulation=s.settings;
  assert.deepEqual(parseProject(JSON.stringify(project)).tracks[0].articulation.physical,p);
  for (const invalid of [{coil:'wire'},{active:'true'},{angle:-32},{cable:1501},{magnet:NaN},{blend:-1}])
    assert.throws(()=>readPhysical({...p,electronics:{...p.electronics,...invalid}}));
  assert.throws(()=>readPhysical({...p,vibration:{...p.vibration,body:Infinity}}));
  p.electronics=undefined;
  p.vibration.enabled=false;
  assert.deepEqual(sample(s),sample(stroke('pop',43,{vibration:undefined})));
  s.settings.blend=0;
  assert.equal(power(sample(s)),0);
});

test('hold E1, pop G2, choke only E, then let G ring after its written end',()=>{
  const b=new BassModel(rate);
  const low={...stroke('finger',28),expression:{release:'choke'}};
  const high={...stroke('pop'),expression:{release:'ring'}};
  b.press(0,28,100,low);
  run(b,6000);
  b.press(1,43,100,high);
  const [e,g]=run(b,6500);
  assert.ok(power(e)>1e-6 && power(g)>1e-6);
  assert.equal(b.size,2);
  b.lift(0,28);
  b.lift(1,43);
  const [choked,ring]=run(b,12000);
  assert.equal(power(choked,400),0);
  assert.ok(power(ring,9000)>1e-6);
  assert.equal(b.size,1);
  b.clear(1);
  assert.equal(b.size,0);
});

test('restrikes transfer motion on the played course and on its independently detuned partner',()=>{
  function restrike(oldVelocity,block) {
    const s=stroke('pop');
    const p=s.settings.physical;
    p.companion={...p.companion,enabled:true};
    const b=new BassModel(rate);
    b.press(0,43,oldVelocity,s);
    run(b,4127,block);
    b.lift(0,43);
    b.press(0,45,91,{...s,fret:2});
    assert.equal(b.size,2);
    const [main,pair]=b.voices;
    assert.notEqual(main.x,pair.x);
    assert.notEqual(main.fundamental,pair.fundamental);
    assert.equal(main.bridge,pair.bridge);
    return [main.x[0],pair.x[0],...run(b,600,block)[0]];
  }
  const a=restrike(72,127), b=restrike(124,127);
  assert.notEqual(a[0],b[0]); assert.notEqual(a[1],b[1]);
  assert.deepEqual(a,restrike(72,59));
});

test('delayed damping preserves the original attack, changes actual string motion and follows the selected curve',()=>{
  const s=stroke();
  const damp=(delay,pressure=100,fade=0,curve='smooth')=>sample({...s,strike:'slap',mute:'dead',
    expression:{delay,pressure,fade,curve}},100,21000);
  const a=damp(0), b=damp(80), c=damp(300), free=sample(s,100,21000);
  assert.deepEqual(b.slice(0,3500),free.slice(0,3500));
  assert.deepEqual(c.slice(0,13200),free.slice(0,13200));
  assert.ok(power(a,1800,3300)<power(b,1800,3300)*.02);
  assert.ok(power(b,6000,9500)<power(c,6000,9500)*.01);
  assert.ok(power(c,17500)<power(free,17500)*.01);
  assert.ok(power(damp(80,24),6300,8000)>power(b,6300,8000));
  assert.ok(power(damp(80,100,150),4800,7900)>power(damp(80,100,150,'snap'),4800,7900));
  assert.deepEqual(damp(80,0),free);
});

test('bend, vibrato and tremolo share a timed motion while contact at the midpoint suppresses odd harmonics',()=>{
  const s={...stroke('pick'),transition:'bend',bend:4};
  const move={onset:100,span:150,rate:6};
  const vibrato={...move,vibrato:60};
  const bare=sample({...s,expression:move}), pitch=sample({...s,expression:vibrato});
  const both={...s,expression:{...vibrato,tremolo:75}};
  const x=sample(both);
  assert.deepEqual(bare.slice(0,4350),x.slice(0,4350));
  assert.notDeepEqual(bare,pitch);
  assert.ok(power(x,5000,10500)<power(pitch,5000,10500));
  assert.deepEqual(x,sample(both,100,16000,97));
  const b=new BassModel(rate);
  b.press(0,43,100,{...s,expression:{harmonic:100}});
  run(b,6200);
  const {x:pos,y:vel}=b.voices[0];
  assert.ok(Math.hypot(pos[1],vel[1])>5*Math.hypot(pos[0],vel[0]));
});

test('velocity and technique excite upper modes that persist in the vibrating string without an added noise layer',()=>{
  function ratio(kind,velocity,frames,materialDecay) {
    const s=stroke(kind), b=new BassModel(rate);
    Object.assign(s.settings,{contact:0,friction:0,buzz:0});
    s.settings.physical.material.decay=materialDecay;
    b.press(0,43,velocity,s);
    run(b,frames);
    const {x,y,modes}=b.voices[0];
    assert.equal(modes,36);
    return (power(x,20,modes)+power(y,20,modes))/(power(x,0,modes)+power(y,0,modes));
  }
  const finger=ratio('finger',100,7800,38), slap=ratio('slap',100,7800,38), pop=ratio('pop',100,7800,38);
  assert.ok(slap>4*finger && pop>slap);
  assert.ok(pop>ratio('pop',55,7800,38));
  assert.ok(pop>4*ratio('pop',100,7800,78));
  // Fret contact can still redistribute energy during the first few
  // cycles. Check later decay against the sustained sound, not first touch.
  const tail=ratio('pop',100,23000,38);
  assert.ok(tail>1e-4 && tail<pop);
});

test('the pickup senses the modes and every circuit control changes the electric signal',()=>{
  const p=pickupPreset('single');
  const render=patch=>sample(stroke('pick',43,{electronics:{...p,...patch}}),102,4200);
  const reference=render({});
  for(const [k,v] of Object.entries({angle:15,width:99,height:78,blend:5,magnet:91,cable:900,
    tone:44,volume:50,active:true,resonance:77,coil:'double'})){
    assert.notDeepEqual(reference,render({[k]:v}),k);
  }
  assert.notDeepEqual(render({coil:'split'}),render({coil:'double'}));
  assert.equal(power(render({volume:0})),0);
});

test('a passive bridge trades energy between ringing strings without copying or accumulating it',()=>{
  const bridge=new StringBridge('bass',rate,11,defaultVibration());
  const a=Float64Array.of(1,.25), b=Float64Array.of(0,0);
  const sin=Math.sin(.008),cos=Math.cos(.008);
  for (let i=0; i<12000; i++) {
    bridge.connect(i,a,2,sin,cos);
    bridge.connect(i,b,2,sin,cos);
    const energy=power(a)*2+power(b)*2+bridge.x**2+bridge.y**2;
    assert.ok(energy<=1.0625+1e-10);
  }
  assert.ok(power(b)>1e-10);
  const s=stroke('finger');
  const off=sample(stroke('finger',43,{vibration:{...defaultVibration(),coupling:0}}));
  assert.notDeepEqual(sample(s),off);
});

test('extreme extended strings stay finite across sample rates and release promptly under dense repeated strikes',()=>{
  for (const r of [22050,48000,96000]) {
    const b=new BassModel(r);
    const s=stroke('pop',28,{quality:'high',electronics:{...pickupPreset('single'),height:100,magnet:100,cable:50,active:true},
      vibration:{...defaultVibration(),coupling:100}});
    Object.assign(s.settings.physical.strings,{sympathy:100,tension:0,action:0});
    Object.assign(s.settings.physical.material,{harmonics:100,resonance:100,damping:0,decay:0});
    for(let i=0;i<64;i++){
      const slot=i%8;
      b.press(0,28+slot,127,{...s,seed:i+1,stringId:'part/0/'+slot,expression:{release:'choke',vibrato:90,rate:15}});
      const [x]=run(b,128);
      assert.ok(x.every(n=>Number.isFinite(n) && Math.abs(n)<2));
      assert.ok(b.size<=8);
    }
    for(let i=0;i<8;i++) b.lift(0,28+i);
    run(b,Math.ceil(r*.02));
    assert.equal(b.size,0);
  }
});
