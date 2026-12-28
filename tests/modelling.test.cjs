const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const load = name => require(path.join(process.env.STUDIO_TEST_BUILD || path.resolve('.test-build'), name + '.js'));
const { createProject, makeNote, parseProject, gm, PPQ } = load('core/project');
const { DEFAULT_ARTICULATION } = load('core/articulation');
const { defaultStruck,impactFor } = load('core/struck');
const { activeImpact,changeFamily,familyOf,frettedPreset,highQualityRender,modelTuning,withImpact } = load('core/modelling');
const { buildPlan } = load('audio/plan');
const { activeStroke,replacesSample,auditionStroke } = load('audio/articulation');
const { velocityProject,velocityReadings,VELOCITIES } = load('audio/velocity-test');
const { exportMidi } = load('export/midi');
const { exportMusicXml } = load('export/musicxml');
const { parseMidi } = load('core/import/midi');
const { parseMusicXml } = load('core/import/musicxml');
global.DOMParser = require('@xmldom/xmldom').DOMParser;

function fixture() {
  const song=createProject();
  let t=changeFamily(song.tracks[0],'bass');
  t.articulation={...DEFAULT_ARTICULATION,physical:frettedPreset('bass')};
  t.articulation.physical.frets.residual=55;
  t.notes=[makeNote(38,0,PPQ/6,92)];
  const kit=defaultStruck('drums');
  kit.overrides={38:{...impactFor(kit,38),technique:'brush'}};
  t=withImpact(changeFamily(t,'drums'),kit);
  song.tracks=[t];
  return {song,t};
}
test('parked string, contact and active drum profiles round-trip via native and embedded files',()=>{
  const {song,t}=fixture();
  const plain=structuredClone(song);
  delete plain.tracks[0].modelling;
  const json=JSON.stringify(song);
  const reopened=parseProject(json);
  assert.deepEqual(reopened,JSON.parse(json));
  for (const [write,read] of [[exportMidi,parseMidi],[exportMusicXml,parseMusicXml]]) {
    assert.deepEqual(read(write(song,true)).embeddedProject,reopened);
    assert.deepEqual(write(song),write(plain));
  }
  const bass=changeFamily(reopened.tracks[0],'bass');
  assert.equal(bass.articulation.physical.frets.residual,55);
  assert.equal(activeImpact(bass),undefined);
  assert.deepEqual(activeImpact(changeFamily(bass,'drums')),activeImpact(t));
  assert.equal(JSON.stringify(song),json);
});
test('existing gestures retain RC23 routing until switching family and automatic tuning follows new guitar families',()=>{
  const song=createProject(), t=song.tracks[0];
  assert.equal(familyOf(t),'piano');
  t.notes=[{...makeNote(40,0,PPQ,98),articulation:'slap'}];
  assert.equal(familyOf(t),'bass');
  assert.equal(buildPlan(song).events.find(e=>e.on).stroke.kind,'slap');
  song.tracks[0]=changeFamily(t);
  assert.equal(familyOf(song.tracks[0]),'piano');
  assert.ok(!activeStroke(buildPlan(song).events.find(e=>e.on).stroke));
  assert.deepEqual(modelTuning(changeFamily(t,undefined,gm(25,'Acoustic Guitar'))),[64,59,55,50,45,40]);
  assert.equal(familyOf(changeFamily(t,'flute',gm(33,'Bass'))),'flute');
});
test('a SoundFont change retires obsolete companion programs on parked models',()=>{
  const {t}=fixture();
  const c=t.modelling.strings.bass.physical.companion;
  c.alternate={name:'Pick',program:34,bankMSB:0,bankLSB:0};
  const moved=changeFamily(t,'drums',{...t.instrument,bankId:'alternate'});
  assert.equal(changeFamily(moved,'bass').articulation.physical.companion.alternate,undefined);
  assert.equal(c.alternate.name,'Pick');
});
test('invalid family IDs, mistyped profiles and nonphysical fret parameters cannot load',()=>{
  for (const corrupt of [
    m=>m.override='__proto__',m=>m.impacts.drums.family='keys',
    m=>m.strings.bass.physical.frets.residual=-1,m=>m.impacts.drums.overrides[38].hardness=200,
    m=>m.strings.flute=m.strings.bass
  ]){
    const {song,t}=fixture();
    corrupt(t.modelling);
    assert.throws(()=>parseProject(JSON.stringify(song)));
  }
});
test('editable strike cell is isolated, shared by scheduled strokes and consistent with preview',()=>{
  const {song,t}=fixture();
  const plan=buildPlan(song,true), stroke=plan.events.find(e=>e.on).stroke;
  const cell=plan.impacts.get(t.id);
  assert.notEqual(cell,activeImpact(t));
  assert.equal(cell,stroke.struck);
  assert.equal(replacesSample(stroke),false);
  assert.deepEqual(auditionStroke(t,38,92).struck,cell);
  cell.blend=100;
  assert.ok(replacesSample(stroke));
  cell.blend=0;
  assert.ok(!activeStroke(stroke));
  assert.equal(activeImpact(t).blend,65);
  assert.equal(activeImpact(highQualityRender(song).tracks[0]).quality,'high');
  assert.equal(activeImpact(t).quality,'standard');
  const bass=changeFamily(t,'bass');
  bass.articulation.physical.quality='eco';
  assert.equal(highQualityRender({...song,tracks:[bass]}).tracks[0].articulation.physical.quality,'high');
  assert.equal(bass.articulation.physical.quality,'eco');
});
test('velocity lab isolates one strike per second, preserves original project and switches sources',()=>{
  const {t}=fixture(), before=structuredClone(t);
  for(const mode of ['sample','current','model']){
    const song=velocityProject(t,38,'normal',mode,true,12345);
    const events=buildPlan(parseProject(JSON.stringify(song))).events.filter(e=>e.on);
    assert.deepEqual(events.map(e=>e.time),VELOCITIES.map((_,i)=>i));
    assert.deepEqual(song.tracks[0].notes.map(n=>n.velocity),VELOCITIES);
    assert.equal(activeStroke(events[0].stroke),mode!=='sample');
    if(mode!=='sample'){
      assert.equal(replacesSample(events[0].stroke),mode==='model');
      assert.equal(impactFor(events[0].stroke.struck,38).variation,0);
    }
  }
  const song=velocityProject(changeFamily(t,'bass'),33,'slap','model',true,1);
  assert.equal(song.tracks[0].articulation.physical.companion.enabled,false);
  assert.equal(song.tracks[0].notes[2].articulation,'slap');
  assert.deepEqual(t,before);
});
test('stereo velocity analysis measures energy, rejects a partial file and matches RMS without clipping',()=>{
  const rate=16384, pcm=new Int16Array(2*rate*8);
  assert.throws(()=>velocityReadings(pcm.subarray(0,-2),rate));
  for(let i=1;i<8;i++) for(let n=0;n<rate;n++){
    const t=2*Math.PI*n/rate;
    const value=(i+1)*2000*(Math.sin(t*200)+(i===6?.10:.05)*Math.sin(t*3000));
    pcm[(i*rate+n)*2]=Math.round(value);
    pcm[(i*rate+n)*2+1]=-Math.round(value);
  }
  const {rows,matched}=velocityReadings(pcm,rate);
  assert.equal(rows[0].delta,null);
  assert.equal(rows[5].delta,0);
  assert.ok(Math.abs(rows[6].delta-5.988)<.04);
  const out=velocityReadings(matched,rate).rows;
  assert.ok(out.slice(1).every(row=>row.peak<=30000 && Math.abs(row.level-out[5].level)<.05));
  assert.ok(out[0].rms===0 && out[0].level===null);
});
test('live history accepts impact tweaks but restarts on a new family, enabling or disabling',()=>{
  const {canApplySoundHistory}=load('ui/sound-history');
  const {song,t}=fixture();
  const next=structuredClone(song);
  activeImpact(next.tracks[0]).overrides[38].hardness=20;
  assert.ok(canApplySoundHistory(song,next));
  activeImpact(next.tracks[0]).enabled=false;
  assert.ok(!canApplySoundHistory(song,next));
  assert.ok(!canApplySoundHistory(next,song));
  assert.ok(!canApplySoundHistory(song,{...song,tracks:[changeFamily(t,'bass')]}));
});
test('new imported guitar edits get six strings and ambiguous custom layouts recover their settings',()=>{
  const {beginStrings,changeLayout}=load('core/modelling');
  const t=createProject().tracks[0];
  t.instrument=gm(27,'Guitar');
  assert.equal(modelTuning(beginStrings(t)).length,6);
  t.notes=[{...makeNote(43,0,PPQ),articulation:'pick'}];
  assert.equal(modelTuning(beginStrings(t)).length,4);
  const guitar=changeFamily(t,undefined,{...gm(0,'Alpha'),bankId:'custom',layout:'tablature'});
  guitar.articulation={...DEFAULT_ARTICULATION,physical:frettedPreset('acoustic')};
  const bowed=changeLayout(guitar,'strings');
  assert.equal(bowed.articulation,undefined);
  assert.equal(familyOf(bowed),'bowed');
  assert.deepEqual(changeLayout(bowed,'tablature').articulation,guitar.articulation);
});
