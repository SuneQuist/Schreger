const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=name=>require(path.join(process.env.STUDIO_TEST_BUILD || path.resolve('.test-build'),name));
const {BassModel}=load('audio/bass-model');
const {FretContact}=load('audio/fret-contact');
const {DEFAULT_ARTICULATION}=load('core/articulation');
const {DEFAULT_PHYSICAL, defaultFrets, FRET_MATERIALS, readPhysical}=load('core/physical');
const {createProject, parseProject}=load('core/project');
const rate=44100;
const cc=new Int16Array(128);
cc[7]=12800; cc[10]=8192; cc[11]=16256; cc[74]=9600;
const channel={midiControllers:cc,systemParameters:{gain:1,isMuted:false,fineTune:0},
  midiParameters:{pitchWheel:8192,pitchWheelRange:48,pressure:0}};
function stroke(frets=defaultFrets()) {
  const physical={...structuredClone(DEFAULT_PHYSICAL),enabled:true,frets};
  return {kind:'slap',open:33,fret:0,seed:42,duration:1,stringId:'a',
    settings:{...DEFAULT_ARTICULATION,blend:100,variation:0,physical}};
}
function run(model,count,block=128) {
  const slots=new Map(), out=[[new Float32Array(count),new Float32Array(count)]];
  for(let i=0;i<count;i+=block) model.render([channel],1,slots,out,i,Math.min(block,count-i));
  return out[0][0];
}
function sample(s,v=100,count=rate,block=128) {
  const model=new BassModel(rate);
  model.press(0,33,v,s);
  const x=run(model,count,block);
  return {x,impacts:model.voices[0]?.contact?.impacts??0};
}
function power(x,start=0,end=x.length){
  let sum=0;
  for(let i=start;i<end;i++) sum += x[i]**2;
  return sum/(end-start);
}
// Relative energy in the 1–20 kHz band, integrated from the autocorrelation
// using a tapered sinc kernel. The denominator removes differences in level.
function highBand(x){
  const total=power(x)*x.length;
  let band=total*38000/rate;
  for(let lag=1;lag<128;lag++){
    const a=lag*Math.PI;
    const kernel=(Math.sin(a*40000/rate)-Math.sin(a*2000/rate))/a;
    let corr=0;
    for(let i=lag;i<x.length;i++) corr+=x[i]*x[i-lag];
    band+=kernel*(1+Math.cos(a/128))*corr;
  }
  return 10*Math.log10(band/total);
}
test('fret settings are optional, round-trip fully and reject malformed fields',()=>{
  const existing=structuredClone(DEFAULT_PHYSICAL);
  assert.deepEqual(readPhysical(existing),existing);
  const project=createProject();
  project.tracks[0].articulation=stroke().settings;
  assert.deepEqual(parseProject(JSON.stringify(project)).tracks[0].articulation,project.tracks[0].articulation);
  for(const invalid of [{enabled:1},{material:'wire'},{direction:-1},{friction:1.5},
    {hardness:101},{restitution:NaN},{residual:Infinity}]){
    assert.throws(()=>readPhysical({...existing,frets:{...defaultFrets(),...invalid}}));
  }
  const old=stroke();
  delete old.settings.physical.frets;
  assert.deepEqual(sample(old).x,sample(stroke({...defaultFrets(),enabled:false})).x);
  assert.equal(power(sample({...old,settings:{...old.settings,blend:0}}).x),0);
});
test('unilateral force is passive, redistributes velocity across modes and never drives the sympathetic neighbour',()=>{
  for (const material of FRET_MATERIALS) {
    const f=new FretContact({...defaultFrets(),material},rate,Float64Array.of(1,2,3,4,5),.01,0,1,1,1,1);
    f.tune(2*Math.PI*55/rate,4);
    const x=Float64Array.of(-.04,0,0,0,0), y=Float64Array.of(.025,0,0,0,0);
    f.scatter(x,y,1,0);
    assert.deepEqual([...y],[.025,0,0,0,0]);
    x[0]=.04;
    const input=power(y);
    f.scatter(x,y,1,0);
    assert.ok(y[0]<.025 && y[1]!==0 && y[2]!==0);
    for(let i=0;i<64;i++){
      f.scatter(x,y,1,.65);
      assert.ok(power(y)<=input+1e-14);
      assert.equal(y[4],0);
    }
    assert.equal(f.impacts,1);
    x[0]=0;
    f.scatter(x,y,1,0);
    assert.ok(power(y)<input);
  }
});
test('soft A1 remains clear while hard attacks cross a fixed fret threshold and change tone after level matching',()=>{
  const s=stroke();
  assert.equal(sample(s,36).impacts,0);
  const soft=sample(s,76), medium=sample(s,100), hard=sample(s,106);
  assert.ok(medium.impacts>1 && hard.impacts>1);
  assert.ok(highBand(soft.x)<highBand(medium.x)-2);
  assert.ok(highBand(hard.x)>highBand(soft.x)+2.5);
  const tail=x=>power(x,17000,22000)/power(x,0,4096);
  assert.ok(tail(soft.x)>tail(hard.x)*1.15);
  s.settings.physical.strings.action=100;
  assert.equal(sample(s,127).impacts,0);
  s.settings.physical.strings.action=0;
  assert.ok(sample(s,76).impacts>medium.impacts);
});
test('moving the pickup changes output without changing collisions, and the reaction is audible with noise off',()=>{
  const s=stroke();
  Object.assign(s.settings,{contact:0,friction:0,buzz:0});
  const base=sample(s,100,10000);
  assert.ok(base.impacts>0);
  s.settings.physical.strings.pickup=88;
  const moved=sample(s,100,10000);
  assert.equal(base.impacts,moved.impacts);
  assert.notDeepEqual(base.x,moved.x);
  s.settings.physical.contact.impact=0;
  const isolated=sample(s,100,10000);
  assert.equal(isolated.impacts,0);
  assert.notDeepEqual(isolated.x,moved.x);
  s.settings.physical.contact.impact=50;
  s.settings.physical.frets.direction=0;
  assert.ok(sample(s,100,10000).impacts<base.impacts);
});
test('a same-string restrike inherits only remaining vibration, with stable output at different block sizes',()=>{
  function repeat(v,id,block) {
    const s=stroke(), model=new BassModel(rate);
    s.settings.variation=24;
    model.press(0,33,v,s);
    run(model,4000,block);
    model.lift(0,33);
    model.press(0,33,90,{...s,stringId:id});
    return run(model,14000,block).slice(11500,11800);
  }
  assert.deepEqual(repeat(86,'a',128),repeat(86,'a',91));
  assert.notDeepEqual(repeat(86,'a',128),repeat(117,'a',128));
  // Releases of the old string eventually become silent on another string.
  assert.deepEqual(repeat(86,'b',128),repeat(117,'b',128));
});
test('dense strokes at extreme settings stay bounded and settle on release across sample rates and qualities',()=>{
  for(const r of [22050,44100,48000,96000]){
    for(const quality of ['eco','standard','high']){
      const s=stroke({...defaultFrets(),restitution:100,hardness:100,direction:100,residual:100});
      const p=s.settings.physical;
      Object.assign(s.settings,{buzz:100,contact:100,strength:100,stiffness:100,position:0,variation:100});
      Object.assign(p.strings,{action:0,gauge:0,tension:0,pickup:0});
      Object.assign(p.contact,{hardness:100,impact:100,displacement:100});
      Object.assign(p.material,{harmonics:100,resonance:100,damping:0});
      p.quality=quality;
      const model=new BassModel(r);
      for(let i=0;i<15;i++){
        const key=i%3===2?100:33;
        model.press(0,key,127,{...s,seed:i+1});
        assert.equal(model.size,1);
        assert.ok(run(model,600).every(n=>Number.isFinite(n) && Math.abs(n)<.24));
        model.lift(0,key);
      }
      run(model,Math.ceil(r*.4));
      assert.equal(model.size,0);
    }
  }
});
