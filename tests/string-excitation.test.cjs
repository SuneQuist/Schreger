const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const load = name => require(path.join(process.env.STUDIO_TEST_BUILD || path.resolve('.test-build'), name));
const {BassModel} = load('audio/bass-model');
const {exciteString, stringStrain} = load('audio/string-excitation');
const {createProject, gm, parseProject} = load('core/project');
const {newStringModel, frettedPreset} = load('core/modelling');
const {DEFAULT_ARTICULATION} = load('core/articulation');
const {auditionSource} = load('audio/reference');
const {velocityProject} = load('audio/velocity-test');
const {strokeFor} = load('audio/articulation');

const cc = new Int16Array(128);
cc[7]=12800; cc[10]=8192; cc[11]=16256; cc[74]=8192;
const channel = {midiControllers:cc, systemParameters:{gain:1,isMuted:false,fineTune:0},
  midiParameters:{pitchWheel:8192,pitchWheelRange:48,pressure:0}};
const pair = size => [new Float32Array(size), new Float32Array(size)];
function play({physical=newStringModel('bass'), kind='pop', velocity=98, electric=true, frames=5000,
  variation=0, settings={}, previous, key=43, extra={}}={}) {
  const model=previous ?? new BassModel(44100);
  const output=pair(frames);
  const probe={free:pair(frames),vibration:pair(frames),pickup:pair(frames),excitation:[]};
  const stroke={kind,open:43,fret:key-43,neighbour:38,seed:1234,duration:.4,stringId:'a/0/0',electric,
    settings:{...DEFAULT_ARTICULATION,blend:100,variation,physical,...settings},...extra};
  model.press(0,key,velocity,stroke,undefined,probe);
  model.render([channel],1,new Map(),[output],0,frames,probe);
  return {model,voice:model.voices[0],report:probe.excitation[0],probe,output};
}
const total = a => a.reduce((sum,n)=>sum+n*n,0);
const close = (x,y,eps=1e-10)=>assert.ok(Math.abs(x-y)<eps, x+' differs from '+y);

test('First model setup, Reference and Velocity Test agree. Saved legacy choices are never auto-upgraded',()=>{
  const project=createProject(), t=project.tracks[0];
  for (const family of ['bass','electric','acoustic','nylon']) {
    t.instrument=gm(family==='bass'?36:24,'Strings');
    t.modelling={override:family};
    const preset=newStringModel(family);
    preset.companion.alternate=undefined; // Both auditions explicitly clear a sampled partner.
    assert.ok(preset.vibration.enabled && preset.frets.enabled);
    assert.deepEqual(auditionSource(t,'model').articulation.physical,preset);
    assert.deepEqual(velocityProject(t,43,'pop','model',true,1).tracks[0].articulation.physical,preset);
    assert.equal(t.articulation,undefined);
    const note={key:43,start:0,id:'p',articulation:'pop'};
    const stroke=strokeFor(t,note,0,{open:43,fret:0,string:0},DEFAULT_ARTICULATION,1,.2);
    assert.equal(stroke.electric,family==='bass'||family==='electric');
  }
  t.modelling={override:'bass'};
  t.articulation={...DEFAULT_ARTICULATION,physical:frettedPreset('bass')};
  const old=parseProject(JSON.stringify(project)).tracks[0];
  assert.equal(auditionSource(old,'model').articulation.physical.vibration,undefined);
  assert.equal(velocityProject(old,43,'pop','model',true,1).tracks[0].articulation.physical.vibration,undefined);
  assert.equal(play({physical:old.articulation.physical}).report.evolving,false);
});

test('The excitation distributes fixed work across the available modes and respects contact nodes',()=>{
  for (const kind of ['pop','finger','slap','pick']) for(const count of [16,36,48,64,96,112]) {
    const x=new Float64Array(count+1),ratios=Float64Array.from(x,(_,i)=>i+1);
    for(const upper of [0,.5,1.3,2.18]){
      exciteString(x,ratios,kind,.5,120,22050,1,.5,1,upper,0,0);
      close(total(x),1);
      assert.equal(x[count],0);
      for(let i=0;i<count;i++){
        if(i%2) close(x[i],0);
        if(120*ratios[i]>=22050*.47)assert.equal(x[i],0);
      }
    }
  }
});

test('Finite contact and finite release independently soften the initial spectrum',()=>{
  const share=(hardness,duration,kind='pop')=>{
    const physical=newStringModel('bass');
    Object.assign(physical.contact,{hardness,duration});
    const {report:r}=play({physical,kind,frames:1});
    return r.partials.filter(p=>p.hz>1000).reduce((s,p)=>s+p.energy,0)/r.diagnostics.initialEnergy;
  };
  for (const kind of ['finger','pick','pop','slap']) {
    assert.ok(share(100,50,kind)>share(0,50,kind),kind);
    assert.ok(share(50,5,kind)>share(50,95,kind),kind);
  }
  assert.ok(share(75,35,'pop')>share(75,35,'finger'));
});

test('Contact bypass does not reseed or colour a clear string. No legacy buzz leaks through the pickup',()=>{
  for(const variation of [0,20]) {
    const physical=newStringModel('bass');
    physical.strings.action=100;
    const a=play({physical,variation});
    assert.equal(a.report.impacts,0);
    physical.frets.enabled=false;
    const b=play({physical,variation});
    assert.equal(b.report.frets,false);
    assert.deepEqual(b.output,a.output);
    physical.strings.action=1;
    assert.deepEqual(play({physical,variation,settings:{buzz:100}}).output,a.output);
  }
});

test('Electric sensing follows signed velocity, acoustic listening follows the displacement coordinate',()=>{
  const physical=newStringModel('bass');
  physical.frets.enabled=false;
  for(const electric of [true,false]){
    const {voice,probe,report}=play({physical,electric,frames:1});
    const coords=electric?voice.y:voice.x;
    const sum=report.partials.reduce((q,m,i)=>q+m.weight*coords[i],0);
    close(probe.pickup[0][0],Math.cos(8192/16256*Math.PI/2)*sum,1e-7);
    assert.ok(report.partials.some(m=>m.weight<0));
    assert.equal(report.diagnostics.velocityPickup,electric);
  }
});

test('Strain tracks remaining modal motion without importing collisions into the free bank',()=>{
  const n=Float64Array.of(1,2), r=Float64Array.of(1,2.5);
  const x=Float64Array.of(.03,.02), y=Float64Array.of(.04,.01);
  const full=stringStrain(x,y,n,r,1,1);
  close(full,.0025+.0005*(2/2.5)**2);
  close(stringStrain(x,y,n,r,1,.5),.25*full);
  const physical=newStringModel('bass');
  physical.strings.action=5;
  const hit=play({physical});
  assert.ok(hit.report.impacts);
  physical.frets.enabled=false;
  const clean=play({physical});
  assert.notEqual(hit.voice.strain,clean.voice.strain);
  assert.equal(hit.probe.free[0].findIndex((a,i)=>a!==clean.probe.free[0][i]),-1);
});

test('Fretting transitions carry the previous vibration and a combined Pick remains a Pick',()=>{
  for(const transition of ['hammer','pull']) {
    const to=transition==='hammer'?47:43, from=to===43?47:43;
    const change=(velocity,strike='finger')=>{
      const {model}=play({key:from,velocity});
      return play({previous:model,key:to,kind:transition,extra:{strike,transition,from},frames:128});
    };
    const a=change(50),b=change(110);
    assert.equal(a.report.gesture,transition);
    assert.equal(a.model.size,1);
    assert.notEqual(a.report.diagnostics.initialEnergy,b.report.diagnostics.initialEnergy);
    assert.equal(change(80,'pick').report.gesture,'pick');
  }
});
