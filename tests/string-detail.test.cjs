const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=name=>require(path.join(process.env.STUDIO_TEST_BUILD || path.resolve('.test-build'),name));
const {BassModel}=load('audio/bass-model');
const {StringCircuit}=load('audio/string-circuit');
const {FretContact}=load('audio/fret-contact');
const {DEFAULT_ARTICULATION}=load('core/articulation');
const {newStringModel}=load('core/modelling');
const {pickupPreset,pickupDetailDefaults,fretDetailDefaults,readPhysical}=load('core/physical');
const {readNoteColour,offsetStrings}=load('core/note-colour');
const {makeTrack,gm}=load('core/project');
const {physicalControls}=load('audio/match-physical');
const {settingIndex,searchSettings}=load('ui/sound-search');
const rate=44100;
function settings(frets={},electronics={}) {
  const physical=newStringModel('bass');
  physical.electronics={...pickupPreset('single'),...electronics};
  physical.frets={...physical.frets,...frets};
  physical.strings.action=21;
  physical.contact.displacement=90;
  return {...DEFAULT_ARTICULATION,blend:100,variation:0,physical};
}

function render(settings,block=128,key=43,kind='pop',velocity=112) {
  const model=new BassModel(rate);
  const cc=new Int16Array(128);
  cc[7]=12800; cc[10]=8192; cc[11]=16256; cc[74]=9600;
  const channel={midiControllers:cc,systemParameters:{gain:1,isMuted:false,fineTune:0},
    midiParameters:{pitchWheel:8192,pitchWheelRange:48,pressure:0}};
  const frames=3600, out=[[new Float32Array(frames),new Float32Array(frames)]];
  const stroke={kind,open:43,fret:key-43,seed:1234,duration:.4,stringId:'a/0/0',electric:true,settings};
  model.press(0,key,velocity,stroke);
  for(let i=0;i<frames;i+=block) model.render([channel],1,new Map(),out,i,Math.min(block,frames-i));
  return {x:out[0][0],impacts:model.voices[0].contact?.impacts ?? 0};
}
const same=(a,b)=>a.every((x,i)=>x===b[i]);
const power=xs=>xs.reduce((sum,x)=>sum+x*x,0);

test('neutral coil and fret settings retain the existing model exactly and all ten knobs are validated',()=>{
  const base=settings();
  const neutral=settings(fretDetailDefaults,pickupDetailDefaults);
  assert.deepEqual(readPhysical(base.physical),base.physical);
  assert.deepEqual(readPhysical(neutral.physical),neutral.physical);
  assert.deepEqual(render(base),render(neutral));
  const track=makeTrack(gm(36,'Slap Bass 1'));
  track.articulation=base;
  const fields=new Map(physicalControls(track).map(f=>[f.id,f]));
  const search=settingIndex('bass');
  const offsets={};
  let tuned=track;
  for (const [section,controls] of Object.entries({electronics:pickupDetailDefaults,frets:fretDetailDefaults})) {
    for(const [key,value] of Object.entries(controls)) {
      const field=fields.get(section+'.'+key);
      assert.equal(field.value,value);
      assert.equal(field.note,true);
      assert.equal(field.panel,'Strings');
      assert.equal(searchSettings(search,field.label)[0].panel,'strings');
      const next=value===100 ? 47 : 81;
      tuned=field.set(tuned,next);
      offsets[field.id]=next-value;
      const invalid=structuredClone(base.physical);
      invalid[section][key]=101;
      assert.throws(()=>readPhysical(invalid),/Invalid physical/);
    }
  }
  const note=readNoteColour({profile:'bass:material',offsets});
  assert.deepEqual(offsetStrings(base,note.offsets),tuned.articulation);
  assert.deepEqual(readPhysical(tuned.articulation.physical),tuned.articulation.physical);
  assert.deepEqual(base,settings());
});

test('each pickup has independent frequency response, aperture and distance before magnetic saturation',()=>{
  for (const [blend,active,other] of [[0,'bridge','neck'],[100,'neck','bridge']]) {
    const coil=patch=>render(settings({},{blend,...patch})).x;
    const dry=coil({});
    for(const [key,value] of [['Distance',95],['Aperture',94],['Tone',30]]) {
      assert.ok(!same(dry,coil({[active+key]:value})),active+key);
      assert.ok(same(dry,coil({[other+key]:value})),other+key);
    }
    assert.ok(power(coil({[active+'Distance']:90}))<power(coil({[active+'Distance']:5})));
  }
  const circuit=new StringCircuit({...pickupPreset('double'),saturation:90,blend:50},rate,39,43,0);
  assert.equal(circuit.sense(.07,-.07),0);
  assert.ok(circuit.sense(.3,.3)<10*circuit.sense(.03,.03));
});

test('chatter follows real contact, changes later rebounds and stays deterministic between processing block sizes',()=>{
  const clear=settings();
  const reference=render(clear);
  assert.ok(reference.impacts>0);
  for(const key of ['chatter','reboundTime','texture']) {
    const changed=render(settings({[key]:97}));
    assert.ok(!same(reference.x,changed.x),key);
  }
  const detail=settings({chatter:95,texture:93,reboundTime:81},{saturation:88,neckTone:70,bridgeDistance:34});
  const first=render(detail);
  assert.deepEqual(first,render(detail,41));
  assert.ok(first.x.every(Number.isFinite));
  const soft=settings();
  soft.physical.strings.action=100;
  const untouched=render(soft,128,43,'finger',25);
  assert.equal(untouched.impacts,0);
  soft.physical.frets.chatter=100;
  assert.deepEqual(render(soft,128,43,'finger',25),untouched);
});

test('a moving crown spends only incoming string energy, including during contact and release',()=>{
  const contact=new FretContact({...settings().physical.frets,chatter:100,reboundTime:100,texture:100},
    rate,Float64Array.of(1,2,3,4,5),.01,0,1,1,1,1,true,true);
  contact.tune(2*Math.PI*98/rate,4);
  const x=new Float64Array(5), y=Float64Array.of(.06,0,0,0,0);
  const initial=power(y);
  for(let i=0;i<1000;i++) {
    x[0]=.115*Math.sin(i*.039);
    contact.scatter(x,y,1,.5);
    assert.ok(power(y)+contact.diagnostics.stored<=initial+1e-13);
    assert.equal(y[4],0);
  }
  assert.ok(contact.impacts>=2);
});
