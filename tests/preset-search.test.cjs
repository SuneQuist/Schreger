const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),id));
const {gm,createProject,makeTrack,makeNote,parseProject,patchId}=load('core/project');
const {calibration,profileKey,profileSignal,compareProfiles,validProfile}=load('audio/preset-profile');
const {presetAllowed,scoreDry,pickFinalists,verifyFinalists,orderFinalists,withPreset}=load('audio/preset-selection');
const {familyOf,modelTuning}=load('core/modelling');
const {interpretBass}=load('core/auto-performance');
const {exportMidi}=load('export/midi'),{parseMidi}=load('core/import/midi');
const {exportMusicXml}=load('export/musicxml'),{parseMusicXml}=load('core/import/musicxml');
global.DOMParser=require('@xmldom/xmldom').DOMParser;
const bass=gm(33,'Finger Bass'),picked=gm(34,'Pick Bass');
const other={...picked,program:37,bankId:'a'.repeat(64),name:'Pop Bass'};
const song=createProject(),t=makeTrack(bass);
t.notes=[makeNote(31,0,220,110),makeNote(43,240,180,102)];
song.tracks=[t];
function tone(bright=0,level=1,shift=0,rate=32000){
  const left=Float32Array.from({length:Math.round(.42*rate)+shift},(_,i)=>{
    const x=(i-shift)/rate;
    return x<0?0:level*(Math.sin(2*Math.PI*98*x)+bright*Math.sin(2*Math.PI*980*x))*Math.exp(-5*x);
  });
  return {left,right:left,rate};
}
const sample=tone(),target=profileSignal(sample,43),bright=profileSignal(tone(.9),43);
test('dry cache identities cover bytes, bank address, kit, pitch, strength, length and algorithm, ignoring names',()=>{
  const [a,b,c]=calibration(43,90);
  assert.notEqual(b.velocity,a.velocity);
  assert.notEqual(c.key,a.key);
  assert.equal(calibration(127,30)[2].key,120);
  assert.throws(()=>calibration(-1,99));assert.throws(()=>calibration(0,0));
  const k=profileKey('x',bass,a);
  assert.equal(k,profileKey('x',{...bass,name:'renamed'},a));
  const variants=[profileKey('x',bass,a,'next'),profileKey('y',bass,a),
    ...[{isDrum:true},{program:1},{bankMSB:1},{bankLSB:1}].map(o=>profileKey('x',{...bass,...o},a)),
    ...[{key:42},{velocity:54},{durationMs:80}].map(o=>profileKey('x',bass,{...a,...o}))];
  assert.ok(!variants.includes(k));assert.equal(new Set(variants).size,variants.length);
});
test('gain and leading silence leave the profile stable, upper motion and stereo differences are measurable',()=>{
  const like=profileSignal(tone(0,.1,640),43);
  assert.ok(validProfile(target)&&validProfile(like));
  assert.equal(compareProfiles(target,target).score,0);
  assert.ok(compareProfiles(target,like).score<.001);
  assert.ok(compareProfiles(target,bright).score>5);
  const x=tone();
  const reversed=profileSignal({...x,right:x.left.map(v=>-v)},43);
  assert.ok(reversed.frames[0].width>.99);
  assert.ok(compareProfiles(target,reversed).parts.space>.95);
  assert.ok(compareProfiles(target,profileSignal(tone(0,1,0,48000),43)).score<1.5);
});
test('missing keys, corrupt profiles, nonfinite signals and silent regions never rank',()=>{
  assert.equal(profileSignal(tone(0,0),43),null);
  const s=tone();s.left[2]=NaN;
  assert.equal(profileSignal(s,43),null);
  assert.ok(!validProfile({...target,frames:[]}));
  assert.ok(!validProfile({...target,frames:[{...target.frames[0],bands:[0]}]}));
  assert.ok(!validProfile({...target,level:Infinity}));
  assert.equal(scoreDry({patch:bass,profiles:[target,null]},'bank',[target,bright],[0,1]),undefined);
});
test('multiple training gestures vote equally even at repeated keys and velocities',()=>{
  const row=scoreDry({patch:bass,profiles:[target,bright]},'bank',[target,bright,bright],[0,1,0]);
  assert.equal(row.dry,compareProfiles(bright,target).score/3);
  assert.equal(row.scores.length,3);
  assert.ok(!row.scores[0]&&!row.scores[1]);
});
test('family scope, bank identity and parked layer protection survive wider searches',()=>{
  const piano=gm(0,'Piano');
  assert.ok(presetAllowed(t,other,'family'));
  assert.ok(!presetAllowed(t,piano,'family'));
  assert.ok(presetAllowed(t,piano,'all'));
  assert.ok(!presetAllowed(t,gm(0,'Kit',true),'all'));
  for(const settings of [{variation:{alternate:picked}},{articulation:{physical:{companion:{alternate:picked}}}},
        {modelling:{strings:{electric:{physical:{companion:{alternate:picked}}}}}}]){
    const track={...t,...settings};
    assert.throws(()=>withPreset(track,other),/bank-specific/);
    assert.equal(presetAllowed(track,picked,'all'),!settings.variation);
    assert.ok(presetAllowed(track,gm(36,'Slap Bass'),'all'));
  }
  assert.equal(withPreset(t,bass),t);
});
test('a change of bank preserves implicit string tuning and embedded settings without mutating the part',()=>{
  const track={...t,instrument:{...bass,layout:'tablature'},name:'My low line',
    notes:[t.notes[0],{...t.notes[1],fingering:{string:0},articulation:'pop',protected:true}],
    autoPerformance:{enabled:true,style:'funk',variation:20}};
  const before=JSON.stringify(track),next=withPreset(track,other);
  assert.equal(JSON.stringify(track),before);
  assert.equal(next.name,track.name);
  assert.equal(next.notes,track.notes);assert.equal(next.sound,track.sound);
  assert.deepEqual(modelTuning(next),modelTuning(track));
  assert.equal(familyOf(withPreset(track,gm(0,'Piano'))),'bass');
  assert.deepEqual(interpretBass(next,song),interpretBass(track,song));
  const p={...song,tracks:[next]};
  for(const clone of [parseProject(JSON.stringify(p)),parseMidi(exportMidi(p,true)).embeddedProject,
                      parseMusicXml(exportMusicXml(p,true)).embeddedProject]){
    const copy=clone.tracks[0];
    assert.equal(patchId(copy.instrument),patchId(other));
    assert.deepEqual(copy.notes,next.notes);assert.deepEqual(copy.autoPerformance,next.autoPerformance);
    assert.deepEqual(modelTuning(copy),modelTuning(track));
  }
});
const row=(patch,dry)=>({patch,dry,bank:'Fixture',profiles:[target],scores:[dry]});
test('dry screening keeps the current patch and full native sound determines the winner',async()=>{
  const rows=pickFinalists([row(picked,2),row(bass,30),row(other,4)],bass,1);
  assert.deepEqual(rows.map(r=>r.patch),[bass,picked]);
  const result=await verifyFinalists(rows,t,[{key:43}],[target],new AbortController().signal,
    async track=>track===t?sample:tone(.9),()=>{});
  assert.equal(result.choices[0].patch,bass);
  const close=orderFinalists([{patch:picked,score:1},{patch:bass,score:1.04}],bass);
  assert.equal(close[0].patch,bass);
});
test('failed candidates are excluded and cancellation cuts off all remaining renders',async()=>{
  const rows=[row(bass,10),row(other,7)];
  const c=new AbortController();
  const result=await verifyFinalists(rows,t,[{key:43}],[target],c.signal,
    async track=>track===t?tone(0,0):sample,()=>{});
  assert.equal(result.errors.length,1);assert.equal(result.choices[0].patch,other);
  let count=0;
  await assert.rejects(verifyFinalists(rows,t,[{key:43}],[target],c.signal,
    async()=>{count++;c.abort();return sample},()=>{}),{name:'AbortError'});
  assert.equal(count,1);
});

test('sample-only comparisons accept nonphysical families and model-only still requires a model',()=>{
  const {auditionSource}=load('audio/reference');
  const synth=makeTrack(gm(15,'Dulcimer'));
  assert.equal(auditionSource(synth,'sample').instrument,synth.instrument);
  assert.throws(()=>auditionSource(synth,'model'),/instrument model/);
});
