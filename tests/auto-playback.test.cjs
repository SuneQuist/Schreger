const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),id));
global.DOMParser=require('@xmldom/xmldom').DOMParser;
const {createProject,makeTrack,makeNote,gm,parseProject}=load('core/project');
const {performanceSnapshot}=load('core/interpretation');
const {applyAutoPerformance,interpretBass}=load('core/auto-performance');
const {buildPlan}=load('audio/plan');
const {auditionProject}=load('audio/reference');
const {DEFAULT_ARTICULATION}=load('core/articulation');
function score(){
  const song=createProject(),t=makeTrack(gm(33,'Finger Bass'));
  t.autoPerformance={enabled:true,style:'funk',variation:20};
  t.notes=[makeNote(31,0,220,110),makeNote(43,240,180,102),makeNote(36,960,300,90),makeNote(41,1680,440,83)];
  t.notes[2].autoHold=true;
  t.notes[3].articulation='pick';
  t.notes[3].protected=true;
  return {...song,tracks:[t],bpm:120,bars:2,seed:176};
}
const attacks=s=>buildPlan(s,true).events.filter(e=>e.on&&!e.companion);
const art=s=>attacks(s).map(e=>e.stroke?.kind??'normal');
test('the planner reinterprets a contextual octave without editing or rescheduling the written part',()=>{
  const song=score(),before=JSON.stringify(song),track=song.tracks[0];
  const inactive={...song,tracks:[{...track,autoPerformance:{...track.autoPerformance,enabled:false}}]};
  assert.deepEqual(art(song),['slap','pop','normal','pick']);
  assert.deepEqual(art(inactive),['normal','normal','normal','pick']);
  const timing=p=>attacks(p).map(e=>[e.key,e.time,e.velocity]);
  assert.deepEqual(timing(song),timing(inactive));
  assert.equal(performanceSnapshot(inactive.tracks[0],inactive),inactive.tracks[0]);
  assert.equal(JSON.stringify(song),before);
  const old=attacks(song);
  track.notes[1].start=730;
  assert.notEqual(art(song)[1],'pop');
  assert.equal(old[1].stroke.kind,'pop');
});
test('a cropped current-path preview keeps its context, sample and synthetic probes cannot invent a gesture',()=>{
  const song=score(),t=song.tracks[0];
  const options={path:'current',mode:'notes',selection:[t.notes[1].id],seconds:.22,room:false,key:43,velocity:100,start:0};
  const get=options=>auditionProject(song,t,options);
  assert.deepEqual(art(get(options)),['pop']);
  assert.deepEqual(art(get({...options,path:'sample'})),['normal']);
  assert.deepEqual(art(get({...options,mode:'pitch'})),['normal']);
  assert.equal(t.notes[1].articulation,undefined);
  assert.equal(t.autoPerformance.enabled,true);
});
test('accepting one decision keeps written overrides and applying all produces identical full playback',()=>{
  const song=score(),t=song.tracks[0];
  const decisions=interpretBass(t,song);
  const kept=applyAutoPerformance(t,decisions,new Set([t.notes[1].id]));
  assert.equal(kept.notes[0],t.notes[0]);
  assert.equal(kept.notes[1].articulation,'pop');
  assert.equal(kept.notes[2],t.notes[2]);
  assert.equal(kept.notes[3],t.notes[3]);
  const applied=performanceSnapshot(t,song);
  assert.equal(applied.autoPerformance,undefined);
  assert.deepEqual(buildPlan({...song,tracks:[applied]}),buildPlan(song));
  const noSim={...t,articulation:{...DEFAULT_ARTICULATION,enabled:false}};
  assert.equal(interpretBass(noSim,song).size,0);
});
test('auto interpretation survives native projects, embedded MIDI and MusicXML, while plain exports keep pitches',()=>{
  const song=score();
  song.tracks[0].autoPerformance.rhythm=true;
  const copies=[parseProject(JSON.stringify(song))];
  for(const [write,read] of [[load('export/midi').exportMidi,load('core/import/midi').parseMidi],
                              [load('export/musicxml').exportMusicXml,load('core/import/musicxml').parseMusicXml]]){
    const imported=read(write(song,true));
    copies.push(imported.embeddedProject);
    const plain=read(write(song,false));
    assert.equal(plain.embeddedProject,undefined);
    assert.deepEqual(plain.parts[0].notes.map(n=>n.key),[31,43,36,41]);
  }
  for(const copy of copies){
    assert.deepEqual(copy.tracks[0].autoPerformance,song.tracks[0].autoPerformance);
    assert.equal(copy.tracks[0].notes[2].autoHold,true);
    assert.deepEqual(art(copy),art(song));
    assert.equal(copy.tracks[0].notes[0].articulation,undefined);
  }
});
test('old projects omit automatic decisions, bad settings and lock fields reject cleanly',()=>{
  const song=score(),t=song.tracks[0];
  assert.ok(!Object.hasOwn(parseProject(JSON.stringify(song)).tracks[0].autoPerformance,'rhythm'));
  delete t.autoPerformance;
  const parse=()=>parseProject(JSON.stringify(song));
  assert.ok(!Object.hasOwn(parse().tracks[0],'autoPerformance'));
  for(const patch of [{enabled:'false'},{variation:.5},{variation:-1},{variation:101},{style:'unknown'},{rhythm:1},{rhythm:'true'}]){
    t.autoPerformance={enabled:true,style:'funk',variation:0,...patch};
    assert.throws(parse);
  }
  delete t.autoPerformance;
  t.notes[0].autoHold=1;
  assert.throws(parse);
});

test('native, embedded MIDI and MusicXML round trips preserve partial approvals alongside live pickups',()=>{
  const song=score(), t=song.tracks[0];
  t.autoPerformance.rhythm=true;
  t.notes=[makeNote(30,0,120,100),makeNote(30,120,120,100),makeNote(30,240,120,100),makeNote(42,360,480,100)];
  const baseline=buildPlan(song).events;
  const kept=applyAutoPerformance(t,interpretBass(t,song),new Set([t.notes[3].id,t.notes[1].id]));
  song.tracks=[kept];
  const copies=[parseProject(JSON.stringify(song))];
  for(const [write,read] of [[load('export/midi').exportMidi,load('core/import/midi').parseMidi],
                              [load('export/musicxml').exportMusicXml,load('core/import/musicxml').parseMusicXml]]){
    copies.push(read(write(song,true)).embeddedProject);
    const plain=read(write(song,false));
    assert.equal(plain.embeddedProject,undefined);
    assert.deepEqual(plain.parts[0].notes.map(n=>n.key),[30,30,30,42]);
  }
  for(const p of copies){
    assert.deepEqual(p.tracks[0].notes.map(n=>!!n.autoKept),[false,true,false,true]);
    assert.deepEqual(art(p),['dead','dead','dead','pop']);
    assert.deepEqual(buildPlan(p).events,baseline);
    assert.equal(interpretBass(p.tracks[0],p).size,2);
  }
});
