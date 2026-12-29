const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=name=>require(path.join(process.env.STUDIO_TEST_BUILD || path.resolve('.test-build'),name));
const {neutralExcitation}=load('core/fingerprint');
const {excitationLoad,StrikePulse}=load('audio/excitation');
const {ReleaseContact}=load('audio/string-excitation');
const {DEFAULT_ARTICULATION}=load('core/articulation');
const {newStringModel}=load('core/modelling');
const {defaultStruck,STRUCK_FAMILIES}=load('core/struck');
const {defaultSustained,SUSTAINED}=load('core/sustained');
const {BassModel}=load('audio/bass-model');
const {StruckModel}=load('audio/struck-model');
const {SustainedModel}=load('audio/sustained-model');

const rate=44100;
const active={...neutralExcitation,blend:82};
const channel={midiControllers:new Int16Array(128),systemParameters:{gain:1,isMuted:false,fineTune:0},
  midiParameters:{pitchWheel:8192,pitchWheelRange:48,pressure:0}};
channel.midiControllers[7]=12800;
channel.midiControllers[10]=8192;
channel.midiControllers[11]=16256;
channel.midiControllers[74]=9600;
const energy=a=>a.reduce((s,n)=>s+n*n,0);
function render(family,excitation,block=128,velocity=106) {
  const fretted=['bass','electric','nylon','acoustic'].includes(family);
  const struck=STRUCK_FAMILIES.includes(family);
  const Model=fretted ? BassModel : struck ? StruckModel : SustainedModel;
  const model=new Model(rate);
  const stroke={kind:'pop',open:43,fret:0,stringId:'a/0/0',seed:214,duration:.3};
  if(fretted) stroke.settings={...DEFAULT_ARTICULATION,blend:100,physical:newStringModel(family)};
  else if(struck) stroke.struck={...defaultStruck(family),blend:100};
  else stroke.sustained={...defaultSustained(family),blend:100};
  model.press(0,43,velocity,stroke,excitation && {excitation});
  const frames=1536,out=[[new Float32Array(frames),new Float32Array(frames)]];
  for(let i=0;i<frames;i+=block) model.render([channel],1,new Map(),out,i,Math.min(block,frames-i));
  return out[0][0];
}

test('zero blend bypasses all source interactions and enabled attacks are independent of block boundaries',()=>{
  for (const family of ['bass','electric','acoustic','nylon',...STRUCK_FAMILIES,...SUSTAINED]) {
    const dry=render(family);
    assert.deepEqual(render(family,{...active,blend:0,speed:5,friction:99}),dry,family);
    const wet=render(family,active);
    assert.ok(wet.every(Number.isFinite) && energy(wet)>0,family);
    assert.deepEqual(render(family,active,37),wet,family);
    assert.ok(wet.some((v,i)=>v!==dry[i]),family);
  }
});

test('each playing control changes the shape of the attack beyond a fixed gain',()=>{
  for(const family of ['bass','piano','bowed']) {
    const initial=render(family,active);
    for(const key of Object.keys(active)) {
      const other=render(family,{...active,[key]:18});
      const scale=other.reduce((s,x,i)=>s+x*initial[i],0)/energy(initial);
      const error=other.reduce((s,x,i)=>s+(x-scale*initial[i])**2,0);
      assert.ok(error>energy(initial)*1e-14,family+' '+key);
    }
  }
});

test('pressure, area and slip are coupled to effort, and a released pad cannot create string energy',()=>{
  const soft=excitationLoad(active,.24), hard=excitationLoad(active,1);
  assert.ok(hard.pressure>soft.pressure && hard.width>soft.width && hard.slip>soft.slip);
  const contact=new ReleaseContact(rate,Float64Array.of(1,2,3,4),.183,hard,false,1);
  const y=Float64Array.of(.038,-.012,.03,.004,.113);
  const before=energy(y);
  let dissipated=0;
  for(let i=0;i<5000 && !contact.done;i++) {
    if(i===18) contact.tune(3);
    dissipated+=contact.step(y)**2;
    assert.ok(energy(y)+dissipated<=before+1e-13);
  }
  assert.ok(contact.done && dissipated>0);
  assert.equal(y[4],.113);
});

test('a finite contact pulse preserves total striker impulse, including on repeated hits',()=>{
  for(const duration of [.00003,.00062,.012]) {
    const pulse=new StrikePulse(rate,duration,.83);
    for(const force of [1,.42,.68]) {
      let total=pulse.start(force);
      for(let i=0;i<500;i++) total+=pulse.step();
      assert.ok(Math.abs(total-force)<1e-10);
    }
  }
});
