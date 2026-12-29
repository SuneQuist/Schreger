const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=name=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),name+'.js'));
const {SPACE_PRESETS,SURFACES,PERSPECTIVES,spacePreset,withPerspective,usesSpace,placementFor,readSpace,
  acoustics,sourceDistance,acousticPaths,spaceTail}=load('core/space');
const {RoomDSP}=load('audio/space-dsp');
const {createProject,parseProject}=load('core/project');
const {exportMidi}=load('export/midi');
const {parseMidi}=load('core/import/midi');
const {exportMusicXml}=load('export/musicxml');
const {parseMusicXml}=load('core/import/musicxml');
global.DOMParser=require('@xmldom/xmldom').DOMParser;

test('all spaces, surfaces and perspectives are bounded, optional and quiet by default',()=>{
  assert.equal(SPACE_PRESETS.length,22);
  assert.equal(SURFACES.length,14);
  assert.equal(PERSPECTIVES.length,9);
  assert.equal(usesSpace(),false);
  assert.equal(spaceTail(),0);
  assert.equal(spaceTail(spacePreset('dry')),0);
  for (const {id} of SPACE_PRESETS) {
    const room=spacePreset(id);
    assert.deepEqual(readSpace(room),room);
    assert.equal(room.ambience,undefined);
    assert.equal(usesSpace(room),id!=='dry');
    for (const p of PERSPECTIVES) {
      const s=withPerspective(room,p.id);
      assert.equal(usesSpace(s),p.id!=='direct' && id!=='dry');
      assert.deepEqual(readSpace(s),s);
      const {rt60,highRT}=acoustics(s);
      assert.ok(highRT>0 && rt60>=highRT && rt60<=6);
      for(const path of acousticPaths(s,placementFor(s,'kit'))) {
        assert.ok(path.delay>=0 && path.delay<2 && Math.abs(path.pan)<=1 && Math.abs(path.gain)<=1.01);
      }
    }
  }
  for(const {id} of SURFACES) {
    const s={...spacePreset('studio'),walls:id,ceiling:id,floor:id};
    assert.deepEqual(readSpace(s),s);
    assert.ok(acoustics(s).rt60>0);
  }
  const studio=spacePreset();
  assert.ok(acoustics(studio).rt60>acoustics(spacePreset('booth')).rt60);
  assert.ok(acoustics(spacePreset('church')).rt60>acoustics(spacePreset('hall')).rt60);
  assert.ok(acoustics({...studio,occupancy:100}).rt60<acoustics({...studio,occupancy:0}).rt60);
});

test('native, embedded MIDI and embedded XML preserve source identity, mic settings and independent ambience',()=>{
  const project=createProject();
  const id=project.tracks[0].id;
  const room=spacePreset('garage');
  room.micBlend=28;
  room.mic.pattern='eight';
  room.ambience={kind:'rain',level:27};
  room.sources[id]={...placementFor(room,id),x:14.5,angle:330};
  const next=spacePreset('church',room);
  assert.deepEqual(next.sources,room.sources);
  assert.deepEqual(next.ambience,room.ambience);
  assert.equal(next.mic.pattern,'eight');
  assert.equal(next.micBlend,28);
  const old=JSON.stringify(project);
  assert.ok(!parseProject(old).space);
  project.space=next;
  assert.deepEqual(parseProject(JSON.stringify(project)),project);
  for (const [write,read] of [[exportMidi,parseMidi],[exportMusicXml,parseMusicXml]]) {
    assert.deepEqual(read(write(project,true)).embeddedProject,project);
    assert.deepEqual(write(project),write(JSON.parse(old)));
  }
});

test('invalid room settings fail early and placement maps are safe for arbitrary IDs',()=>{
  const room=spacePreset();
  const id='__proto__',p=placementFor(room,id);
  room.sources={[id]:p};
  const result=readSpace(JSON.parse(JSON.stringify(room)));
  assert.deepEqual(placementFor(result,id),p);
  assert.equal(Object.getPrototypeOf(result.sources),Object.prototype);
  assert.equal(placementFor(result,'constructor').angle,180);
  for(const invalid of [{enabled:1},{geometry:'none'},{width:Infinity},{length:201},{height:1.9},{air:NaN},
    {walls:'paint'},{late:-1},{micBlend:105},{mic:{...room.mic,pattern:'unknown'}},
    {sources:{bad:{...p,x:-1}}},{listener:{...room.listener,gain:40}},
    {ambience:{kind:'rain',level:55.5}},{ambience:{kind:'mp3',level:20}}]) {
    assert.throws(()=>readSpace({...room,...invalid}),/Invalid recording space/);
  }
});

test('distance changes level, arrival time and air losses and the same motion shifts each wall independently',()=>{
  const s=spacePreset('hall');
  s.width=10;s.length=20;s.height=4;
  s.listener={...s.listener,x:50,y:50,height:1,kind:'neutral',pattern:'omni'};
  const a={...placementFor(s,'one'),x:20,y:30,height:1,directionality:0};
  const b={...a,x:80};
  const p=acousticPaths(s,a), opposite=acousticPaths(s,b);
  assert.equal(sourceDistance(s,a),5);
  assert.equal(p[0].delay,5/343);
  assert.equal(p[0].pan,-opposite[0].pan);
  assert.equal(p.find(v=>v.face==='left').delay,Math.hypot(7,4)/343);
  assert.equal(p.find(v=>v.face==='left').delay,opposite.find(v=>v.face==='right').delay);
  assert.ok(opposite.find(v=>v.face==='left').delay>p.find(v=>v.face==='left').delay);
  const near=acousticPaths(s,{...a,x:50,y:46})[0];
  assert.ok(near.gain>p[0].gain && near.treble>p[0].treble && near.delay<p[0].delay);
  const fixed=acousticPaths({...s,compensate:true},a)[0];
  assert.ok(Math.abs(fixed.gain-near.gain)<1e-8);
  assert.equal(fixed.delay,p[0].delay);
  const field=acousticPaths({...s,geometry:'open'},a);
  assert.deepEqual(field.map(p=>p.face),['direct','floor']);
  const hard=acousticPaths({...s,walls:'glass'},a)[1];
  const soft=acousticPaths({...s,walls:'curtains'},a)[1];
  assert.ok(hard.gain>soft.gain && hard.treble>soft.treble);
  assert.ok(acousticPaths(s,a,{...s.listener,pattern:'eight',angle:180})[0].gain<0);
  assert.equal(acousticPaths(s,{...a,send:0}).length,1);
});

function ring(s,block,rate=44100) {
  const dsp=new RoomDSP(rate,{...acoustics(s),late:s.late,stereo:s.stereo});
  const n=2*rate, input=new Float32Array(n), a=new Float32Array(n),b=new Float32Array(n);
  input[0]=1;
  for(let i=0;i<n;i+=block) {
    const inBlock=input.subarray(i,i+block);
    dsp.process(inBlock,inBlock,a.subarray(i,i+block),b.subarray(i,i+block));
  }
  return [a,b];
}
const power=(a,start=0,end=a.length)=>a.subarray(start,end).reduce((sum,v)=>sum+v*v,0);
test('shared late field is stable, stereo, reproducible and independent of block size',()=>{
  const church=spacePreset('church');
  const [a,b]=ring(church,128);
  assert.deepEqual(ring(church,513),[a,b]);
  assert.ok(power(a,44100)>.00001 && power(a,44100)<power(a,0,44100));
  assert.ok(power(ring(spacePreset('booth'),128)[0],44100)<1e-10);
  assert.notDeepEqual(a,b);
  const [l,r]=ring({...church,stereo:0},128,22050);
  assert.deepEqual(l,r);
  const loud={...church,width:160,length:200,height:50,walls:'metal',floor:'water',ceiling:'glass',
    late:100,air:0,decay:100,occupancy:0,scattering:100};
  assert.ok(acoustics(loud).rt60===6);
  for(const channel of ring(loud,128,48000)) assert.ok(power(channel)>0 && power(channel)<2);
});

test('a kit defaults to Direct without changing its saved placement, instrument pan or MIDI automation',()=>{
  const {gm,makeTrack}=load('core/project');
  const {directKit}=load('core/space');
  const {canApplySoundHistory}=load('ui/sound-history');
  const p=createProject(), kit=makeTrack(gm(0,'Standard kit',true));
  kit.sound.pan=17;
  kit.automation=[{tick:0,parameter:'pan',value:-32,curve:'step'}];
  p.tracks.push(kit);
  p.space=spacePreset('field');
  p.space.sources[kit.id]={...placementFor(p.space,kit.id,1,2),x:82};
  const old=parseProject(JSON.stringify(p));
  assert.equal(old.tracks[1].drumInRoom,undefined);
  assert.ok(directKit(old.tracks[1]));
  assert.ok(!directKit(p.tracks[0]));
  const session=JSON.stringify(old);
  for(const enabled of [true,false]){
    const next=JSON.parse(session);
    next.tracks[1].drumInRoom=enabled;
    assert.ok(canApplySoundHistory(old,next) && canApplySoundHistory(next,old));
    const native=parseProject(JSON.stringify(next));
    const midi=parseMidi(exportMidi(native,true)).embeddedProject;
    const xml=parseMusicXml(exportMusicXml(native,true)).embeddedProject;
    for(const result of [native,midi,xml]){
      assert.equal(directKit(result.tracks[1]),!enabled);
      assert.deepEqual(result.space,old.space);
      assert.deepEqual(result.tracks[1],{...old.tracks[1],drumInRoom:enabled});
    }
  }
  kit.drumInRoom='false';
  assert.throws(()=>parseProject(JSON.stringify(p)));
});

test('the reference audition only includes the room on kits that requested it',()=>{
  const {gm,makeTrack}=load('core/project');
  const {auditionProject,auditionInfo}=load('audio/reference');
  const p=createProject(), kit=makeTrack(gm(0,'Standard kit',true));
  p.tracks=[kit]; p.space=spacePreset('studio');
  const q={mode:'pitch',key:38,velocity:100,seconds:.25,room:true,path:'current',selection:[]};
  const direct=auditionProject(p,kit,q);
  assert.equal(direct.space,undefined);
  assert.ok(!auditionInfo(direct).stages.includes('Recording Space'));
  const stage=auditionProject(p,{...kit,drumInRoom:true},q);
  assert.ok(usesSpace(stage.space));
  assert.ok(auditionInfo(stage).stages.includes('Recording Space'));
});
