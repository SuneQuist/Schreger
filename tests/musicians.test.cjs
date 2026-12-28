const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD || path.resolve('.test-build'),id+'.js'));
const {PPQ,createProject,makeTrack,makeNote,gm,parseProject}=load('core/project');
const {natural}=load('core/mix');
const {TempoMap}=load('core/tempo');
const {defaultEnsemble,musicianPreset,MUSICIAN_PRESETS,performanceWarnings}=load('core/musicians');
const {captureSection,pasteSection,placeInstrumentSection,splitSection}=load('core/arrangement');
const {renderTrackSections}=load('core/arrangement-render');
const {buildPlan,attackVelocity}=load('audio/plan');
const {shapeVoices}=load('audio/voice-touch');
const {exportMidi}=load('export/midi');
const {exportMusicXml}=load('export/musicxml');
const {parseMidi}=load('core/import/midi');
const {parseMusicXml}=load('core/import/musicxml');
global.DOMParser=require('@xmldom/xmldom').DOMParser;

function fixture(id='studio'){
  const p=createProject(),t=p.tracks[0];
  p.seed=666;
  p.ensemble={...defaultEnsemble(1337),amount:100};
  p.bpm=120;
  t.id='piano';
  t.musician=musicianPreset(id);
  t.notes=Array.from({length:12},(_,i)=>({...makeNote(50+i,(i+1)*PPQ/2,PPQ/3,70+3*i),id:'note'+i}));
  return {p,t};
}
function strikes(p,editable=false){
  const plan=buildPlan(p,editable);
  return plan.events.filter(e=>e.on && attackVelocity(e)).map(e=>({
    source:plan.lanes[e.lane].sourceTrackId,time:e.time,key:e.key,
    v:attackVelocity(e),touch:e.touch
  }));
}
const near=(x,y,tol=1e-8)=>assert.ok(Math.abs(x-y)<tol,x+' vs '+y);
const restore=p=>parseProject(JSON.stringify(p));

test('all musician profiles round-trip and invalid settings are rejected',()=>{
  const {p,t}=fixture();
  t.notes[0].protected=true;
  p.ensemble.frozen=true;
  p.ensemble.leader=t.id;
  for (const {id} of MUSICIAN_PRESETS) {
    t.musician=musicianPreset(id);
    assert.deepEqual(restore(p),p);
  }
  for(const [object,k,invalid] of [[p.ensemble,'seed',-1],[p.ensemble,'amount',101],
      [p.ensemble,'enabled',1],[t.musician,'preset','error'],[t.musician,'legato',-101],
      [t.musician,'precision',2.2],[t.musician,'offset',-51],[t.notes[0],'protected','true']]){
    const saved=object[k];
    object[k]=invalid;
    assert.throws(()=>restore(p));
    object[k]=saved;
  }
  p.ensemble.leader='removed';
  assert.equal(restore(p).ensemble.leader,'');
  assert.deepEqual(strikes(p),strikes(restore(p)));
});

test('the same performance survives soloing, save, editable scheduling and freeze with voice-zero and hard accents intact',()=>{
  const {p,t}=fixture('garage');
  t.notes[1].velocity=0;
  t.notes[2].velocity=127;
  t.notes[3].protected=true;
  t.feel={...natural};
  const json=JSON.stringify(p), a=strikes(p);
  assert.deepEqual(strikes(p,true),a);
  assert.deepEqual(strikes(restore(p)),a);
  assert.equal(JSON.stringify(p),json);
  assert.equal(a.length,11);
  assert.ok(a[1].v>=122);
  assert.equal(a[2].v,t.notes[3].velocity);
  assert.equal(a[2].time,1);
  assert.equal(a[2].touch,undefined);
  p.ensemble.frozen=true;
  t.solo=true;
  assert.deepEqual(strikes(p),a);
  p.ensemble.frozen=false;
  p.ensemble.seed++;
  assert.notDeepEqual(strikes(p),a);
});

test('disabled, zero amount or precise advanced performance retains exact legacy Feel',()=>{
  const {p,t}=fixture('precise');
  t.feel={...natural};
  const old=strikes({...p,ensemble:undefined});
  assert.deepEqual(strikes(p),old);
  t.musician=musicianPreset('jazz');
  p.ensemble.enabled=false;
  assert.deepEqual(strikes(p),old);
  p.ensemble.enabled=true;
  p.ensemble.amount=0;
  assert.deepEqual(strikes(p),old);
});

test('humanization stays bounded on dense tuplets, preserves existing controllers and never crosses automation',()=>{
  const {p,t}=fixture('beginner');
  p.tempoChanges=[{tick:1200,bpm:193}];
  t.notes=Array.from({length:80},(_,i)=>({...makeNote(40+i,160*i,150,90),id:'q'+i}));
  t.automation=[{tick:160,parameter:'pitch',value:1,curve:'step'},
    {tick:321,parameter:'pitch',value:5,curve:'step'}];
  const control=project=>buildPlan(project).events.filter(e=>e.control);
  const old=control({...p,ensemble:undefined});
  const tm=new TempoMap(p);
  for (const offset of [-50,50]) {
    Object.assign(t.musician,{offset,swing:100,length:100,legato:-100});
    assert.deepEqual(control(p),old);
    const plan=buildPlan(p), hits=strikes(p);
    for(const [i,n] of t.notes.entries()){
      assert.equal(hits[i].key,n.key);
      assert.ok(Math.abs(hits[i].time-tm.secondsAt(n.start))<=.091);
      assert.ok(plan.events.find(e=>e.key===n.key&&!e.on).time>hits[i].time);
    }
    assert.ok(hits[1].time>=tm.secondsAt(160));
    assert.ok(hits[2].time<tm.secondsAt(321));
    assert.ok(parseMidi(exportMidi(p,false,true)).parts[0].notes.find(n=>n.key===42).start<321);
  }
});

test('placed profiles survive copy, split and continuation without extra note attacks or channels',()=>{
  const {p,t}=fixture();
  t.notes=[{...makeNote(57,PPQ/2,PPQ,90),id:'strike'}];
  const profile={...musicianPreset('precise'),amount:100,offset:28};
  const s={id:'a',name:'A',start:0,duration:PPQ*2,sourceStart:0,musician:profile};
  t.sections=[s];
  const copy=captureSection(t,s);
  const placed=pasteSection(t,[s],copy,2*PPQ,12*PPQ);
  assert.notEqual(placed.sections[1].musician,s.musician);
  placed.sections[1].musician.offset=-23;
  const continued=placeInstrumentSection(placed,placed.sections,'a',5*PPQ,PPQ,16*PPQ);
  assert.deepEqual(continued.sections[2].musician,profile);
  p.tracks[0]=splitSection(placed,placed.sections,'a',PPQ);
  p.tracks[0].sections[1].musician.offset=-15;
  assert.deepEqual(restore(p),p);
  assert.equal(renderTrackSections(p.tracks[0]).length,1);
  assert.equal(buildPlan(p).lanes.length,1);
  const hits=strikes(p);
  assert.equal(hits.length,2);
  p.ensemble.drift=0;
  const exact=strikes(p);
  near(exact[0].time,.278);
  near(exact[1].time,1.227);
  assert.deepEqual(parseMidi(exportMidi(p,true)).embeddedProject,p);
  assert.deepEqual(parseMusicXml(exportMusicXml(p,true)).embeddedProject,p);
});

test('baked MIDI follows primary note times, gates and velocities around tempo changes and embeds the unchanged score',()=>{
  const {p,t}=fixture('jazz');
  p.tempoChanges=[{tick:PPQ*2,bpm:137}];
  t.feel={...natural};
  t.notes[4].protected=true;
  const saved=JSON.stringify(p);
  const strip=structuredClone(p);
  delete strip.ensemble;
  delete strip.tracks[0].musician;
  delete strip.tracks[0].notes[4].protected;
  assert.deepEqual(exportMidi(p),exportMidi(strip));
  assert.deepEqual(exportMusicXml(p),exportMusicXml(strip));
  const result=exportMidi(p,false,true);
  assert.notDeepEqual(result,exportMidi(p));
  const baked=parseMidi(result).parts[0].notes, plan=buildPlan(p), tm=new TempoMap(p);
  for(const n of baked){
    const on=plan.events.find(e=>e.on && e.key===n.key), off=plan.events.find(e=>!e.on&&e.key===n.key);
    assert.equal(n.velocity,attackVelocity(on));
    assert.equal(n.start,Math.round(tm.tickAt(on.time)));
    assert.equal(n.start+n.duration,Math.round(tm.tickAt(off.time)));
  }
  assert.equal(JSON.stringify(p),saved);
  assert.deepEqual(parseMidi(exportMidi(p,true,true)).embeddedProject,p);
});

test('tight followers inherit kick displacement and swing independently of mute, track order and inactive notes',()=>{
  const {p,t}=fixture();
  const drum=makeTrack(gm(0,'Drum kit',true));
  drum.id='drums';
  drum.musician={...musicianPreset('precise'),amount:100,offset:20,swing:40};
  drum.notes=[{...makeNote(36,PPQ/2,PPQ,83),id:'kick'}, {...makeNote(38,PPQ/2,PPQ,110),protected:true,id:'snare'}];
  t.notes=[{...makeNote(48,PPQ/2,PPQ,80),id:'bass'}];
  t.musician={...musicianPreset('precise'),amount:100,independence:0,sync:100,response:100,inherit:100};
  p.tracks.push(drum);
  Object.assign(p.ensemble,{leader:drum.id,kick:true,tightness:100,drift:0});
  const follower=()=>strikes(p).find(e=>e.key===48).time;
  near(follower(),strikes(p).find(e=>e.key===36).time);
  near(follower(),.27+.5/6*.4);
  drum.muted=true;
  p.tracks.reverse();
  near(follower(),.27+.5/6*.4);
  t.musician.inherit=0;
  near(follower(),.27);
  t.musician.independence=100;
  near(follower(),.25);
  t.musician.independence=0;
  t.musician.inherit=100;
  p.ensemble.kick=false;
  near(follower(),.25+(.02+.5/6*.4)*.5);
});

test('playability advisories and movement terms differ by family without deleting notes',()=>{
  const {p,t}=fixture();
  t.instrument=gm(0,'Drum kit',true);
  t.notes=[38,42,49].map(key=>makeNote(key,PPQ,PPQ,80));
  t.musician={...musicianPreset('precise'),amount:100,constraints:100};
  const hits=strikes(p);
  assert.equal(hits.length,3);
  assert.ok(hits[2].time>hits[1].time+.025);
  assert.equal(performanceWarnings(t,p).length,1);
  t.instrument=gm(33,'Electric bass');
  for(const note of t.notes) note.fingering={string:0};
  assert.ok(performanceWarnings(t,p).some(v=>v.includes('same string')));
  t.instrument=gm(73,'Flute');
  assert.ok(performanceWarnings(t,p).length);
  t.instrument=gm(0,'Piano');
  t.notes.push(makeNote(95,PPQ,PPQ,90),makeNote(12,PPQ,PPQ,90));
  assert.ok(performanceWarnings(t,p).length);
});

test('player vibrato adjusts only local voice generators and a performance bypass preserves the bank',()=>{
  const {p,t}=fixture('blues');
  t.instrument=gm(40,'Violin');
  t.notes[0].duration=PPQ;
  const touch=strikes(p)[0].touch;
  const generators=new Int16Array(64);
  const result=shapeVoices([{generators}],{touch,attenuation:0});
  assert.ok(result[0].generators[6]>0);
  assert.equal(generators[6],0);
});

test('the common clock drifts smoothly without accumulating tempo error, even with no track leader',()=>{
  const {p,t}=fixture();
  t.musician={...musicianPreset('precise'),amount:100,independence:0};
  t.notes=Array.from({ length:200 },(_,i)=>({...makeNote(60,PPQ+i*PPQ/2,PPQ/3,88),id:'g'+i}));
  p.bars=32;
  p.ensemble.drift=100;
  const other=structuredClone(t);
  other.id='other';
  other.notes.forEach(n=>n.id='new'+n.id);
  p.tracks.push(other);
  const hits=strikes(p);
  const times=id=>hits.filter(n=>n.source===id).map((n,i)=>n.time-.5-.25*i);
  const shifts=times(t.id);
  assert.deepEqual(times(other.id),shifts);
  assert.ok(shifts.some(d=>Math.abs(d)>.005));
  assert.ok(shifts.every((d,i)=>Math.abs(d)<=.022 && (!i||Math.abs(d-shifts[i-1])<.003)));
  assert.equal(new Set(hits.map(n=>n.v)).size,1);
});

test('eighth swing follows bar starts at meter changes and leaves played triplets alone',()=>{
  const {p,t}=fixture();
  t.musician={...musicianPreset('precise'),amount:100,swing:60};
  p.ensemble.drift=0;
  p.meterChanges=[{bar:1,timeSignature:[6,8]}];
  t.notes=[4+1/3,4.5,4+2/3,5.25].map((beat,i)=>makeNote(50+i,beat*PPQ,PPQ/2,88));
  const hits=strikes(p);
  near(hits[0].time,2+1/6);
  assert.ok(hits[1].time>2.27);
  near(hits[2].time,2+1/3);
  near(hits[3].time,2.625);
});
