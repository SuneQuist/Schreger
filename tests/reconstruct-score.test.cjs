const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),id));
const {gm,makeTrack,makeNote,createProject,PPQ,patchId}=load('core/project');
const {naturalOptions,reconstructScore,inferRole}=load('core/reconstruct-score');
const {INSTRUMENT_REVISION,readInstrumentProfile}=load('core/instrument-profile');
const {defaultSustained}=load('core/sustained');
const {defaultStruck}=load('core/struck');
const {readNoteColour}=load('core/note-colour');
const {readContour}=load('core/contour');
const clock=PPQ/2;
const contour=[60,62,64,67,65,64,62];
function track(program=0,name='Grand Piano',keys=contour,vel=126,step=clock,length=clock){
  const t=makeTrack(gm(program,name,name==='Drum Kit'));
  t.notes=keys.map((key,i)=>({...makeNote(key,i*step,length,Array.isArray(vel)?vel[i]:vel),
    entryVelocity:'authored',entryDuration:'authored'}));
  return t;
}
const arrangement=(...tracks)=>({...createProject(),bpm:120,bars:16,seed:456,tracks});
const plan=(track,options={})=>reconstructScore(arrangement(track),{...naturalOptions,...options})[0];
function velocities(t,r=plan(t)) {
  const values=new Map(r.notes.map(n=>[n.id,n.velocity]));
  return t.notes.map(n=>values.get(n.id)??n.velocity);
}
test('seven uniform authored 126 notes are recentered by phrase, never rewritten on inference',()=>{
  const t=track(),p=arrangement(t),copy=structuredClone(p);
  const a=reconstructScore(p,naturalOptions);
  assert.deepEqual(p,copy);
  assert.deepEqual(a,reconstructScore(p,naturalOptions));
  const values=velocities(t,a[0]);
  assert.match(a[0].diagnosis,/Uniform velocity 126/);
  assert.ok(Math.max(...values)<115&&Math.min(...values)>40);
  assert.ok(values[3]>values[1]&&values[3]>values[6]);
  const subtle=velocities(t,plan(t,{style:'subtle'}));
  assert.ok(subtle.every((v,i)=>v>values[i]&&v<=126));
  assert.equal(plan(t,{strength:0}).notes.length,0);
  assert.deepEqual(plan(t,{velocity:false,expression:false,articulation:false}).notes,[]);
  assert.deepEqual(a[0].notes.map(n=>n.id),t.notes.map(n=>n.id));
  assert.ok(a[0].notes.every(n=>!n.length&&!n.delay&&n.reason));
});
test('flat 64, low, narrow and clipped runs are distinguished from played dynamics and ramps',()=>{
  for(const v of [64,15,127,[78,80,78,79,80,78,79],[127,126,126,126,127,126,127]]){
    const t=track(0,'Piano',contour,v),vel=velocities(t);
    assert.ok(new Set(vel).size>3);
    assert.ok(Math.max(...vel)<127&&Math.min(...vel)>20);
  }
  for(const v of [[66,83,60,117,78,102,40],[70,71,72,73,74,75,76],[94,94,94,120,94,94,94]]){
    const t=track(0,'Piano',contour,v);
    if(v[0]===94)assert.equal(velocities(t)[3],120);
    else assert.deepEqual(velocities(t),v);
  }
  const sparse=track(0,'Piano',[60],126);
  assert.deepEqual(velocities(sparse),[126]);
  const controlled=track(82,'Synth Lead');
  assert.deepEqual(plan(controlled,{timing:true,length:true}).notes,[]);
});
test('CC expression, modulation, written dynamics, manual and protected decisions are honored',()=>{
  for(const parameter of ['expression','modulation','pressure']){
    const t=track();t.automation=[{parameter,value:75,tick:0,curve:'step'}];
    const before=structuredClone(t);
    assert.equal(plan(t).notes.length,0);
    assert.ok(plan(t,{respect:false}).notes.length);
    assert.deepEqual(t,before);
  }
  const t=track();
  Object.assign(t.notes[0],{protected:true});
  Object.assign(t.notes[1],{writtenDynamic:true});
  Object.assign(t.notes[2],{writtenControl:true});
  Object.assign(t.notes[3],{notation:{articulation:'accent'}});
  Object.assign(t.notes[4],{autoHold:true});
  t.intelligence={version:1,mode:'natural',decisions:[{id:t.notes[5].id,choice:'written'}]};
  assert.deepEqual(plan(t).notes.map(n=>n.id),[t.notes[6].id]);
  assert.deepEqual(plan(t,{respect:false}).notes.map(n=>n.id),[1,2,6].map(i=>t.notes[i].id));
});
test('saved musicians, voice layers, auto bass, explicit phrase and both ends of a link have priority',()=>{
  const t=track(33,'Finger Bass',[33,35,37,35,33]);
  t.notes[1].articulation='hammer';
  t.intelligence={version:1,mode:'natural',decisions:[{id:t.notes[4].id,choice:'keep',decision:{from:t.notes[3].id}}]};
  assert.deepEqual(plan(t,{timing:true,length:true}).notes.map(x=>x.id),[t.notes[2].id]);
  for(const policy of [{musician:{}},{feel:{}},{automation:[{parameter:'expression'}]},
    {autoPerformance:{enabled:true}},{stringTiming:{}},{variation:{}},{sections:[{start:0,duration:960,musician:{}}]}]){
    assert.deepEqual(plan({...t,...policy}).notes,[]);
  }
  assert.deepEqual(reconstructScore({...arrangement(t),ensemble:{enabled:true}},naturalOptions)[0].notes,[]);
});
test('piano upper and bass voices frame lighter inner voices, within-note swells stay on held families',()=>{
  const t=track(0,'Piano',[48,60,64,67,72],64,0,PPQ*2);
  const a=velocities(t);
  assert.ok(a[4]>a[0]&&a[0]>a[2]);
  assert.equal(inferRole(t),'harmony');
  for(const [id,name] of [[40,'Violin'],[73,'Flute'],[56,'Trumpet'],[66,'Sax'],[52,'Choir']]){
    const voice=track(id,name,[69,69,69,69],64,PPQ*2,PPQ*2),part=plan(voice);
    const swells=part.notes.map(n=>n.swell);
    assert.ok(swells.every(s=>s>0&&s<=3));
    assert.ok(new Set(swells).size>1);
    assert.deepEqual(plan(voice,{expression:false}).notes.filter(n=>n.swell),[]);
  }
  for(const [id,name] of [[0,'Piano'],[45,'Pizzicato Strings'],[24,'Nylon Guitar'],[32,'Bass'],[112,'Metal']]){
    const part=plan(track(id,name,contour,64,PPQ*2,PPQ*2));
    assert.ok(!part.notes.some(n=>n.swell));
  }
});
test('drum kit keeps grid and drum hierarchy, bass supports the kick and chords leave room for melody',()=>{
  const drums=track(0,'Drum Kit',[36,42,38,42,36,42,38,42],90,clock,150);
  const drumPart=plan(drums,{timing:true,length:true}),hits=velocities(drums,drumPart);
  assert.ok(hits[0]>hits[1]&&hits[2]>hits[3]);
  assert.ok(drumPart.notes.every(n=>!n.delay&&!n.length&&!n.swell));
  const bass=track(33,'Finger Bass',[36,36,36,36],70);
  const chords=track(0,'Accompaniment',[48,60,64,67],64,0);
  const melody=track(73,'Flute',contour,70);
  const [b,c]=reconstructScore(arrangement(bass,chords,drums,melody),naturalOptions);
  assert.ok(velocities(bass,b)[0]>velocities(bass)[0]);
  assert.ok(velocities(chords,c)[1]<velocities(chords)[1]);
});
test('a loud bass run never triggers slap on velocity alone, Funk octave pairs need playable positions',()=>{
  const straight=track(33,'Finger Bass',[33,45,33,45],126,480,420);
  assert.ok(plan(straight).notes.every(n=>!n.articulation));
  const repeated=track(36,'Slap Bass',[33,33,33,33],126,480,420);
  assert.ok(plan(repeated).notes.every(n=>!n.articulation));
  const funk=track(36,'Slap Bass',[33,45,33,45],126,480,420),picked=plan(funk).notes;
  assert.deepEqual(picked.map(n=>n.articulation),['slap','pop','slap','pop']);
  assert.ok(picked[0].fingering.string!==picked[1].fingering.string);
  assert.ok(plan(funk,{articulation:false}).notes.every(n=>!n.articulation&&!n.fingering));
  const impossible=track(36,'Slap Bass',[12,24,12,24],126);
  assert.ok(plan(impossible).notes.every(n=>!n.articulation));
});
test('guitar rolls reverse direction, all timing respects clearance, meters and release limits',()=>{
  const t=track(25,'Steel String Guitar',[48,52,55,60,48,52,55,60],76,0,360);
  for(const n of t.notes.slice(4))n.start=clock;
  const p={...arrangement(t),bpm:140,meterChanges:[{bar:1,timeSignature:[6,8]}],tempoChanges:[{tick:480,bpm:120}]};
  const [a]=reconstructScore(p,{...naturalOptions,timing:true,length:true});
  const delays=a.notes.map(n=>n.delay??0);
  assert.ok(delays[0]<delays[3]&&delays[4]>delays[7]);
  assert.ok(a.notes.every(n=>n.length>=300&&n.length<360));
  assert.ok(a.notes.every(n=>Math.abs(n.delay??0)<=96));
  t.notes[0].protected=true;
  const [b]=reconstructScore(p,{...naturalOptions,timing:true,length:true});
  assert.ok(!b.notes.slice(0,3).some(n=>n.delay||n.length));
  t.sections=[{id:'one',name:'A',start:1920,sourceStart:0,duration:960}];
  const [c]=reconstructScore(p,{...naturalOptions,timing:true,length:true});
  assert.ok(!c.notes.some(n=>n.delay||n.length));
});
test('real model control names are validated for physical winds, strings, keys and drums',()=>{
  for(const [id,name,family,held] of [[40,'Violin','bowed',true],[73,'Flute','flute',true],
    [0,'Piano','piano',false],[0,'Drum Kit','drums',false]]){
    const t=track(id,name,contour,80,960,900);
    t.modelling=held?{sustained:{[family]:defaultSustained(family)}}:{impacts:{[family]:defaultStruck(family)}};
    const part=plan(t);
    assert.ok(part.notes.some(n=>n.noteColour));
    for(const n of part.notes){
      if(n.noteColour)assert.deepEqual(readNoteColour(n.noteColour),n.noteColour);
      if(n.contour)assert.deepEqual(readContour(n.contour,true),n.contour);
    }
  }
});
test('measured local velocity slopes change intensity without crossing a layer on compensation',()=>{
  const t=track(0,'Piano',Array(9).fill(60),80);
  const proto={key:60,firstKey:60,lastKey:60,low:55,high:110,voices:1,loops:1,root:60,
    stretch:0,crest:7,attackMs:5,decayDb:-3,releaseDb:-35,centroid:800,texture:.12,
    harmonics:[.32,.08,.07,0,0,.03],motion:.04,width:.15,phase:.89,repeat:1,
    pitchSpan:3,deviation:1,body:true,strike:false,confidence:.85};
  const digest='a'.repeat(64);
  const regions=[56,63,70,83,96,109].map(velocity=>({...proto,velocity,level:-45+velocity*.4}));
  const profile=readInstrumentProfile({version:1,revision:INSTRUMENT_REVISION,digest,patch:patchId(t.instrument),
    rate:48000,family:'piano',regions});
  const old=velocities(t);
  assert.ok(profile);
  t.intelligence={version:1,mode:'natural',profile};
  const adjusted=velocities(t);
  assert.notDeepEqual(adjusted,old);
  assert.ok(adjusted.every((v,i)=>v>=55&&v<=110&&Math.abs(v-old[i])<=5));
  t.intelligence.profile={...profile,patch:'generaluser:0:0:0:7'};
  assert.deepEqual(velocities(t),old);
});
test('shared source windows keep identity, separate repeated motifs can develop and large work stays deterministic',()=>{
  const t=track(40,'Violin',[60,62,67,60,62,67],80,clock,420);
  for(const n of t.notes.slice(3))n.start+=PPQ;
  const values=velocities(t);
  assert.notDeepEqual(values.slice(0,3),values.slice(3));
  t.sections=[0,1,2].map(k=>({id:'s'+k,name:'A',sourceStart:0,start:k*PPQ*4,duration:PPQ*4}));
  assert.equal(plan(t).notes.length,t.notes.length);
  const dense=Array.from({length:12},(_,i)=>track(i%2?40:0,i%2?'Violin':'Piano',
    Array.from({length:768},(_,j)=>55+j%7),126,240,180));
  const p={...arrangement(...dense),bars:96};
  const a=reconstructScore(p,naturalOptions);
  assert.equal(a.reduce((sum,t)=>sum+t.notes.length,0),9216);
  assert.deepEqual(a,reconstructScore(p,naturalOptions));
});
test('plain MIDI goes through the actual importer and the seven-note study, expression CC blocks it',()=>{
  const {parseMidi}=load('core/import/midi');
  const {openImportedScore}=load('core/import/placement');
  function imported(controller){
    const events=[...(controller?[0,0xb0,controller,91]:[]),
      ...contour.flatMap(key=>[0,0x90,key,126,0x81,0x70,0x80,key,0]),0,0xff,0x2f,0];
    const head=Buffer.from([77,84,104,100,0,0,0,6,0,0,0,1,1,224,77,84,114,107,0,0,0,events.length]);
    const score=parseMidi(Buffer.concat([head,Buffer.from(events)]));
    return openImportedScore(score,[{part:score.parts[0],instrument:gm(0,'Piano')}]).project;
  }
  const p=imported(),t=p.tracks[0];
  assert.ok(t.notes.every(n=>n.entryVelocity==='authored'&&n.velocity===126));
  const result=reconstructScore(p,naturalOptions)[0];
  assert.equal(result.notes.length,7);
  assert.deepEqual(velocities(t,result),velocities(track()));
  for(const controller of [1,11]){
    const q=imported(controller);
    assert.ok(q.tracks[0].notes.every(n=>n.writtenControl));
    assert.deepEqual(reconstructScore(q,naturalOptions)[0].notes,[]);
  }
});
test('written dynamics survive actual MusicXML import, placement and proposal',()=>{
  global.DOMParser=require('@xmldom/xmldom').DOMParser;
  const {parseMusicXml}=load('core/import/musicxml');
  const {openImportedScore}=load('core/import/placement');
  const xml='<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Flute</part-name></score-part></part-list>'+
    '<part id="P1"><measure number="1"><attributes><divisions>4</divisions></attributes>'+
    '<direction><direction-type><dynamics><ff/></dynamics></direction-type></direction>'+
    ['C','D','E','D'].map(step=>'<note><pitch><step>'+step+'</step><octave>5</octave></pitch><duration>4</duration></note>').join('')+
    '</measure></part></score-partwise>';
  const score=parseMusicXml(xml);
  const p=openImportedScore(score,[{part:score.parts[0],instrument:gm(73,'Flute')}]).project;
  assert.ok(p.tracks[0].notes.every(n=>n.writtenDynamic));
  const result=reconstructScore(p,naturalOptions)[0];
  assert.match(result.diagnosis,/written dynamics/);
  assert.deepEqual(result.notes,[]);
});
test('weak and mismatched reference guidance is ignored before shaping musical touch',()=>{
  const t=track(40,'Violin');
  const written=plan(t);
  const hint={version:1,family:'bowed',source:'phrase',examples:6,confidence:.82,attack:.9,dynamics:1,connection:.8};
  t.intelligence={version:1,mode:'natural',reference:{...hint,confidence:.21}};
  assert.deepEqual(plan(t),written);
  t.intelligence.reference={...hint,family:'reed'};
  assert.deepEqual(plan(t),written);
  t.intelligence.reference=hint;
  assert.notDeepEqual(velocities(t),velocities(t,written));
  assert.ok(plan(t).reasons.some(r=>r.includes('reference')));
});
