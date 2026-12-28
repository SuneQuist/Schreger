const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const load = name => require(path.join(process.env.STUDIO_TEST_BUILD || path.resolve('.test-build'), name));
const {BassModel} = load('audio/bass-model');
const {inspectStage} = load('audio/inspection-analysis');
const {frettedPreset} = load('core/modelling');
const {defaultVibration, pickupPreset} = load('core/physical');
const {DEFAULT_ARTICULATION} = load('core/articulation');

const pair = size => [new Float32Array(size), new Float32Array(size)];
function capture(size) {
  return { free:pair(size), vibration:pair(size), pickup:pair(size), circuitIn:pair(size), excitation:[] };
}
const cc = new Int16Array(128);
cc[7]=12800; cc[10]=8192; cc[11]=16256; cc[74]=8192;
const channel = {midiControllers:cc, systemParameters:{gain:1,isMuted:false,fineTune:0},
  midiParameters:{pitchWheel:8192,pitchWheelRange:48,pressure:0}};
const slots = new Map();

// Direct string bus with no downstream effects, MIDI variation or sample layer.
// All sweeps use a fresh instrument and the same start, tone and note length.
function render({kind='pop',open=43,fret=0,velocity=98,rate=44100,quality='standard',evolving=true,
  harmonics=100,decay=0,pickup=10,impact=50,coil,action=43,observe=true,block=128,
  length=.224,offset=0,isolated=false,noise=true}={}) {
  const physical = frettedPreset('bass');
  if (evolving) physical.vibration = defaultVibration();
  if (coil) physical.electronics = pickupPreset(coil);
  if (isolated) {
    physical.strings.sympathy=0;
    physical.vibration.coupling=0;
  }
  physical.quality=quality;
  Object.assign(physical.contact,{hardness:85,impact});
  Object.assign(physical.material,{harmonics,decay});
  Object.assign(physical.strings,{pickup,action});
  const settings = {...DEFAULT_ARTICULATION,blend:100,variation:0,physical};
  if (!noise) Object.assign(settings,{buzz:0,contact:0,friction:0});
  const stroke = {kind,open,fret,neighbour:open-5,seed:1234,duration:length,stringId:'a/0/0',settings};
  const frames = Math.round(rate*length);
  const model = new BassModel(rate), out=pair(frames);
  const probe = observe ? capture(frames+offset) : undefined;
  model.press(0,open+fret,velocity,stroke,undefined,probe);
  for (let i=0; i<frames; i+=block)
    model.render([channel],1,slots,[out],i,Math.min(block,frames-i),probe,offset);
  return {out,probe,report:probe?.excitation[0],voice:model.voices[0]};
}

function reading(pair,startMs=0,endMs=224) {
  const audio = {sampleRate:44100,numberOfChannels:2,length:pair[0].length,getChannelData:i=>pair[i]};
  return inspectStage({name:'String',audio,onsetMs:0},{pitchHz:98,lowHz:3000,highHz:3300,startMs,endMs});
}
const bandChange = pair => reading(pair,80,180).bandDb - reading(pair,0,40).bandDb;
const upperEnergy = report => report.partials.reduce((sum,p)=>sum+(p.hz>=1000?p.energy:0),0);

test('String taps are read-only, deterministic across block boundaries and absent during ordinary rendering',()=>{
  for (const options of [{},{evolving:false},{coil:'single',quality:'high'}]) {
    const direct = render({...options,observe:false});
    const a=render(options), b=render({...options,block:73,offset:37});
    assert.equal(direct.voice.observer,undefined);
    assert.deepEqual(a.out,direct.out);
    assert.deepEqual(b.out,direct.out);
    assert.deepEqual(a.report,b.report);
    for(const stage of ['free','vibration','pickup','circuitIn']) for(let c=0;c<2;c++) {
      const delayed=b.probe[stage][c];
      assert.ok(delayed.slice(0,37).every(x=>x===0));
      assert.deepEqual(delayed.slice(37),a.probe[stage][c]);
    }
  }
});

test('Fresh Pop starts lifted from rest. The other strikes have distinct energy and release directions',()=>{
  const [finger,pick,slap,pop]=['finger','pick','slap','pop'].map(kind=>render({kind}).report);
  assert.ok(pop.displacement<0 && pop.speed===0 && pop.impacts>0);
  assert.ok(slap.speed>0 && slap.displacement===0);
  assert.ok(finger.speed>0 && finger.displacement<0 && pick.speed>0 && pick.displacement<0);
  assert.ok(Math.abs(finger.displacement/finger.speed)>Math.abs(pick.displacement/pick.speed));
  assert.ok(upperEnergy(finger)<upperEnergy(pick) && upperEnergy(pick)<upperEnergy(slap));
  assert.ok(upperEnergy(slap)<upperEnergy(pop));
  assert.ok(upperEnergy(render({velocity:42}).report)<upperEnergy(pop));
  assert.ok(upperEnergy(render({velocity:124}).report)>upperEnergy(pop));
});

test('Fret impulses alter subsequent pitched motion without contact noise. Spatial sensing is downstream',()=>{
  const options={isolated:true,noise:false};
  const low=render(options),clear=render({...options,action:100}),neck=render({...options,pickup:95});
  assert.equal(clear.report.impacts,0);
  assert.deepEqual(clear.probe.free,clear.probe.vibration);
  assert.deepEqual(low.probe.free,clear.probe.free);
  assert.ok(low.report.impacts>0);
  const firstDifference=low.probe.free[0].findIndex((v,i)=>v!==low.probe.vibration[0][i]);
  assert.ok(firstDifference>0);
  assert.notDeepEqual(low.probe.free[0].slice(6000),low.probe.vibration[0].slice(6000));
  assert.deepEqual(low.probe.vibration,neck.probe.vibration);
  assert.notDeepEqual(low.probe.pickup,neck.probe.pickup);
  assert.notDeepEqual(low.out,neck.out);
  const bridge=render({pickup:0});
  assert.ok(reading(bridge.probe.pickup).highShare>reading(render({pickup:95}).probe.pickup).highShare);
});

test('G2 Pop sweeps separate excitation, harmonic losses and measured rise. The sparse bank skips the 32nd',()=>{
  const values=[0,25,50,75,100];
  const rows=values.map(harmonics=>render({harmonics}));
  const loss=values.map(decay=>render({decay}));
  const sparse=render({evolving:false}),high=render({quality:'high'}),bright=rows.at(-1);
  assert.deepEqual(sparse.report.partials.slice(-3).map(p=>p.n),[19,29,45]);
  assert.ok(!sparse.report.partials.some(p=>p.n===32));
  assert.ok(bright.report.partials[31].energy>0 && high.report.partials[47].energy>0);
  assert.ok(high.report.highestHz>bright.report.highestHz);
  assert.ok(reading(bright.out).highShare>reading(sparse.out).highShare);
  assert.ok(reading(bright.out).highShare>reading(rows[0].out).highShare);
  for(let i=1;i<values.length;i++) {
    assert.ok(upperEnergy(rows[i].report)>upperEnergy(rows[i-1].report));
    assert.equal(rows[i].report.riseMs,rows[0].report.riseMs);
    assert.equal(rows[i].report.partials[31].loss,rows[0].report.partials[31].loss);
    assert.equal(upperEnergy(loss[i].report),upperEnergy(loss[0].report));
    assert.ok(loss[i].report.partials[31].loss>loss[i-1].report.partials[31].loss);
  }
  assert.ok(bandChange(bright.out)>bandChange(loss.at(-1).out)+10);
  if(process.env.SCHREGER_BASS_REPORT) {
    for(const [index,row] of [sparse,...rows,...loss,high].entries()) {
      const label=index===0?'Sparse':index<=5?'Upper '+values[index-1]:index<=10?'Decay '+values[index-6]:'High';
      for(const stage of ['free','vibration','pickup','circuitIn','out']) {
        const pair=stage==='out'?row.out:row.probe[stage], r=reading(pair);
        console.log(label,stage,{shareAbove1k:r.highShare,centroid:r.centroid,rms:r.rms,peak:r.peak,
          riseMs:r.riseMs,bandChangeDb:bandChange(pair),modes:row.report.modes,contacts:row.report.impacts});
      }
    }
  }
});

test('Low strings get additional bandwidth and short strings stay below the Nyquist guard',()=>{
  for(const open of [23,28,33,38]) {
    const a=render({open}), b=render({open,quality:'high'});
    assert.ok(a.report.modes>36 && a.report.modes<=80);
    assert.ok(b.report.modes>a.report.modes && b.report.modes<=112);
    assert.equal(render({open,quality:'eco'}).report.modes,16);
  }
  for(const rate of [22050,44100,48000,96000]) {
    const {report,voice,out}=render({rate,open:64,fret:24,quality:'high',length:.04});
    assert.ok(report.highestHz<.47*rate);
    assert.ok(report.partials.every(p=>p.hz<.47*rate && p.loss>0));
    assert.ok(out[0].every(x=>Number.isFinite(x) && Math.abs(x)<.24));
    for(let i=0;i<voice.modes;i++) if(voice.lastFrequency*voice.ratios[i]>=.47*rate) {
      assert.equal(voice.x[i],0);
      assert.equal(voice.y[i],0);
    }
  }
});

test('A finger release between tuning ticks cannot restart an out-of-band harmonic',()=>{
  const rate=22050, model=new BassModel(rate), output=[pair(32)], probe=capture(32);
  const physical={...frettedPreset('bass'),vibration:defaultVibration()};
  const settings={...DEFAULT_ARTICULATION,blend:100,variation:0,physical};
  const stroke={kind:'pop',open:64,fret:24,neighbour:59,seed:1,duration:1,stringId:'a/0/0',
    settings,expression:{release:'finger'}};
  model.press(0,88,98,stroke,undefined,probe);
  model.render([channel],1,slots,output,0,16,probe);
  const bent={...channel,midiParameters:{...channel.midiParameters,pitchWheel:12630}};
  model.render([bent],1,slots,output,16,4,probe);
  const voice=model.voices[0];
  assert.ok(voice.lastFrequency<.47*rate && voice.lastFrequency*voice.ratios[1]>.47*rate);
  model.lift(0,88);
  assert.ok(Math.abs(voice.y[1])>0);
  model.render([bent],1,slots,output,20,1,probe);
  assert.equal(Math.hypot(voice.x[1],voice.y[1]),0);
});
