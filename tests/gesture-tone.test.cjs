const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),id));
const {gm,createProject,parseProject,patchId}=load('core/project');
const {gestureMatch,readGestureTones,withGesture,gestureTone}=load('core/gesture-tone');
const {interpretBass,applyAutoPerformance}=load('core/auto-performance');
const {quickActions}=load('core/articulation');
const {gestureProfile,useGesture,toneProfile,useTone}=load('ui/track-profiles');
const {buildPlan}=load('audio/plan');
const {songSessions}=load('audio/song-context');

function setup(){
  const score=createProject(),t=score.tracks[0];
  score.bpm=120;
  t.instrument=gm(36,'Slap bass');
  t.autoPerformance={enabled:true,style:'funk',variation:20};
  t.notes=[{id:'low',key:31,start:0,velocity:110,duration:480},
    {id:'high',key:43,start:480,velocity:98,duration:480}];
  t.contour={strike:1,air:2};
  const shared={...t,contour:{strike:5,air:2,ring:4}};
  const query={mode:'notes',key:43,velocity:98,selection:['high'],path:'current',start:0,seconds:.224,room:false,projectTiming:true};
  const project=track=>({...score,tracks:[track]});
  const events=track=>buildPlan(project(track)).events.filter(e=>e.on&&!e.companion);
  return {score,t,shared,query,project,events};
}

test('Deep can keep one gesture from the same preset, matching the actual selected attack and preserving the preceding slap',()=>{
  const {score,t,shared,query,events}=setup(),original=structuredClone(score);
  const local=gestureMatch(t,shared,'pop').track;
  assert.equal(local.notes,t.notes);
  assert.equal(local.contour,t.contour);
  assert.equal(local.instrument,t.instrument);
  assert.equal(local.sound,t.sound);
  assert.deepEqual(local.gestureTones.pop.contour,{strike:4,ring:4});
  const baseline=events(t),whole=events(shared),scoped=events(local);
  assert.deepEqual(scoped.map(e=>e.stroke.kind),['slap','pop']);
  assert.deepEqual(scoped[0],baseline[0]);
  assert.notDeepEqual(whole[0],baseline[0]);
  assert.deepEqual(scoped[1],whole[1]);
  const plan=songSessions(score,local,query);
  assert.equal(plan.gesture,'pop');
  assert.equal(plan.phrase.tracks[0],local);
  assert.deepEqual(events(plan.selected.tracks[0])[0].touch,scoped[1].touch);
  assert.equal(songSessions(score,local,{...query,selection:['low','high']}).gesture,undefined);
  assert.equal(songSessions(score,local,{...query,mode:'pitch',selection:[]}).gesture,undefined);
  assert.deepEqual(score,original);
  const kept=applyAutoPerformance(local,interpretBass(local,score),new Set(['high']));
  assert.equal(kept.notes[1].articulation,'pop');
  assert.deepEqual(events(kept),scoped);
  const held={...local,notes:local.notes.map(n=>({...n,autoHold:true}))};
  assert.deepEqual(events(held),events({...held,gestureTones:undefined}));
});

test('written and newly added Pops inherit across pitch and dynamics, while muted, held ordinary and protected notes stay independent',()=>{
  const {t,shared,events}=setup();
  t.autoPerformance=undefined;
  const pop=quickActions('pop');
  t.notes=[
    {articulation:'pop',actions:{...pop,mute:'dead'}},
    {articulation:'slap'},
    {articulation:'pop',protected:true},
    {autoHold:true},
    {articulation:'pop',contour:{strike:-2}},
    {actions:pop,autoHold:true,key:46,velocity:59}
  ].map((extra,i)=>({id:'m'+i,key:43,start:480*i,velocity:99,duration:420,...extra}));
  const local=gestureMatch(t,{...shared,sound:{...t.sound,tone:t.sound.tone+11}},'pop').track;
  const baseline=events(t),out=events(local);
  assert.equal(out[0].stroke.kind,'dead');
  assert.deepEqual(out.slice(0,4),baseline.slice(0,4));
  assert.equal(out[4].touch.contour.strike,3);
  assert.equal(out[5].touch.contour.strike,5);
  assert.equal(out[5].touch.noteTone,11);
  const automated={...local,automation:[{tick:0,parameter:'tone',value:36,curve:'step'}]};
  assert.equal(events(automated)[5].touch.noteTone,undefined);
  assert.equal(events(automated)[5].touch.contour.strike,5);
  const off={...local,articulation:{...load('core/articulation').DEFAULT_ARTICULATION,enabled:false}};
  assert.deepEqual(events(off),events({...off,gestureTones:undefined}));
});

test('offsets remain separate, retain locked fields when rematched and cannot change the active SoundFont',()=>{
  const {t,shared,events}=setup();
  const local=gestureMatch(t,shared,'pop').track;
  const refit=gestureMatch(local,{...local,contour:{...local.contour,air:1}},'pop').track;
  assert.deepEqual(refit.gestureTones.pop.contour,{strike:4,ring:4,air:-1});
  assert.equal(gestureMatch(local,local,'pop').track,undefined);
  const both=gestureMatch(refit,{...refit,contour:{strike:1,air:4}},'slap').track;
  assert.deepEqual(both.gestureTones.pop,refit.gestureTones.pop);
  assert.equal(events(both)[0].touch.contour.air,4);
  assert.equal(events(both)[1].touch.contour.air,1);
  assert.deepEqual(withGesture(both,'slap'),refit);
  const other={...both,instrument:gm(34,'Pick')};
  assert.equal(gestureTone(other,'pop'),undefined);
  assert.equal(gestureMatch(t,other,'pop').track,undefined);
  assert.deepEqual(events(other),events({...other,gestureTones:undefined}));
  const data=JSON.stringify(gestureProfile(local,'pop'));
  assert.throws(()=>useGesture(other,'pop',data));
  assert.throws(()=>useGesture(t,'slap',data));
  const loaded=useGesture(t,'pop',data);
  assert.deepEqual(loaded,local);
  assert.deepEqual(toneProfile(local),toneProfile(t));
  const updated=useTone(loaded,JSON.stringify(toneProfile({...t,contour:{strike:14}})));
  assert.equal(events(updated)[1].touch.contour.strike,15);
  assert.equal(events(updated)[0].touch.contour.strike,14);
});

test('gesture correction survives project, MIDI and MusicXML round trips without embedding a performance in ordinary exports',()=>{
  const {t,shared,project,events}=setup();
  const local=gestureMatch(t,shared,'pop').track;
  const song=project(local);
  const {exportMidi}=load('export/midi'),{exportMusicXml}=load('export/musicxml');
  const midi=load('core/import/midi').parseMidi(exportMidi(song,true,false)).embeddedProject;
  global.DOMParser=require('@xmldom/xmldom').DOMParser;
  const xml=load('core/import/musicxml').parseMusicXml(exportMusicXml(song,true)).embeddedProject;
  for(const copy of [parseProject(JSON.stringify(song)),midi,xml]){
    assert.deepEqual(copy.tracks[0].gestureTones,local.gestureTones);
    assert.deepEqual(events(copy.tracks[0]),events(local));
  }
  assert.deepEqual(exportMidi(song),exportMidi(project(t)));
  assert.equal(exportMusicXml(song),exportMusicXml(project(t)));
  const patch=patchId(t.instrument);
  for(const raw of [null,[],{unknown:{patch,tone:9}},{normal:{patch,tone:4}},
    {pop:{patch,tone:101}},{pop:{patch,contour:{strike:31}}},{pop:{patch:'invalid',tone:-5}}]){
    assert.throws(()=>readGestureTones(raw));
  }
});

const otherBass={name:'Slap bass',program:37,bankMSB:0,bankLSB:0};

test('a Pop binds separately on both sides of a fade, including edited velocities and project reload',()=>{
  const {t,shared,project,query,score}=setup();
  const {attackVelocity}=load('audio/plan');
  const local=gestureMatch(t,shared,'pop').track;
  local.notes[1].contour={strike:-2};
  local.variation={mode:'velocity',threshold:100,fade:16,alternate:otherBass};
  for(const song of [project(local),parseProject(JSON.stringify(project(local)))]) {
    for(const editable of [false,true]){
      const plan=buildPlan(song,editable);
      const voices=()=>plan.events.filter(e=>e.on && e.stroke?.kind==='pop' && attackVelocity(e))
        .map(e=>[plan.lanes[e.lane].track.instrument.program,e.touch.contour.strike]);
      assert.deepEqual(voices(),[[36,3],[37,-1]]);
      if(!editable)continue;
      const attack=plan.attacks.get(t.id).get('high');
      for(const [velocity,expected] of [[120,[[37,-1]]],[76,[[36,3]]],[101,[[36,3],[37,-1]]]]){
        attack.value=velocity;
        assert.deepEqual(voices(),expected);
      }
    }
  }
  local.variation={...local.variation,threshold:95,fade:0};
  // Matching display names do not identify a preset.
  assert.equal(songSessions(score,local,query).gesture,undefined);
  for(const editable of [true,false]){
    const plan=buildPlan(project(local),editable);
    const pop=plan.events.find(e=>e.on && e.stroke?.kind==='pop' && attackVelocity(e));
    assert.equal(plan.lanes[pop.lane].track.instrument.program,37);
    assert.equal(pop.touch.contour.strike,-1);
  }
});

test('round robin keeps the gesture on the matching bank and program, even after cropping changes the first turn',()=>{
  const {t,shared,query,score,events}=setup();
  const local=gestureMatch(t,shared,'pop').track;
  local.autoPerformance=undefined;
  local.variation={mode:'roundRobin',threshold:95,alternate:otherBass};
  local.notes=['high','next','again'].map((id,i)=>({...t.notes[1],id,start:i*480,articulation:'pop'}));
  const strikes=()=>events(local).map(e=>e.touch.contour.strike);
  assert.deepEqual(strikes(),[5,1,5]);
  assert.equal(songSessions(score,local,query).gesture,'pop');
  assert.equal(songSessions(score,local,{...query,selection:['next']}).gesture,undefined);
  local.instrument={...local.instrument,bankId:'a'.repeat(64)};
  assert.deepEqual(strikes(),[1,1,1]);
  local.gestureTones.pop.patch=patchId({...local.instrument,...otherBass});
  assert.deepEqual(strikes(),[1,5,1]);
  local.variation.alternate={...otherBass,bankLSB:2};
  assert.deepEqual(strikes(),[1,1,1]);
});

test('a separately sampled companion keeps its note shaping without inheriting the main string correction',()=>{
  const {t,shared,project}=setup();
  const local=gestureMatch(t,shared,'pop').track;
  local.notes[1].contour={strike:-2};
  const physical=load('core/modelling').newStringModel('bass');
  Object.assign(physical.companion,{enabled:true,alternate:otherBass,volume:55,count:1});
  local.articulation={...load('core/articulation').DEFAULT_ARTICULATION,physical};
  const attacks=buildPlan(project(local)).events.filter(e=>e.on);
  assert.equal(attacks.find(e=>e.stroke?.kind==='pop').touch.contour.strike,3);
  assert.equal(attacks.find(e=>e.companion?.parent.kind==='pop').touch.contour.strike,-1);
});
