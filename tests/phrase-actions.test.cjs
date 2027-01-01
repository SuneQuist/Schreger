const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),id));
const {gm,makeTrack,makeNote,createProject,PPQ,parseProject,rememberEntryEdits}=load('core/project');
const {naturalOptions,reconstructScore}=load('core/reconstruct-score');
const {withInterpretation}=load('core/intelligence');
const {readActions,quickActions}=load('core/articulation');
const {phraseGesture,readInferred}=load('core/phrase-actions');
const {approveReconstruction,bakeReconstruction,restoreRebuilt,writtenForReview}=load('core/reconstruction');
const {interpretPhrase,realizePhrase,setDecisions}=load('core/phrase-performance');
const {buildPlan}=load('audio/plan');

function phrase(program=73,name='Flute',root=72){
  const t=makeTrack(gm(program,name));
  t.name=name;
  t.intelligence={version:1,mode:'natural',autoStrings:false};
  t.notes=[0,2,4,7,5,4,2,0].map((k,i)=>({
    ...makeNote(root+k,(i+(i>=5?1:0))*PPQ,i===7?PPQ*3:PPQ,86),id:'n'+i}));
  const p={...createProject(),bpm:120,bars:8,seed:456,tracks:[t]};
  return {p,t};
}
function apply(p,options={},scope){
  const clean=writtenForReview(p,scope);
  const parts=reconstructScore(clean,{...naturalOptions,...options},scope);
  const ids=new Map(parts.map(t=>[t.id,new Set(t.notes.map(n=>n.id))]));
  return bakeReconstruction(approveReconstruction(writtenForReview(p,ids),parts,ids),ids,true);
}
const parsed=p=>parseProject(JSON.stringify(p));
const events=p=>buildPlan(p).events.filter(e=>e.on);
const expr=n=>n.actions?.expression;

test('eight-note flute phrase breathes twice, connects, articulates a crest and develops a restrained ending',()=>{
  const {p,t}=phrase(),source=structuredClone(p);
  for(const rows of [realizePhrase(p,t).notes,apply(p).tracks[0].notes]){
    const e=rows.map(expr);
    assert.equal(e[0].attack,'Breath');assert(!e[0].vibrato);
    assert(e[1].legato&&e[2].legato&&e[3].legato);
    assert.equal(e[3].attack,'Tongue');assert(e[3].vibrato>e[1].vibrato);
    assert(!e[5].legato&&!e[5].vibrato);assert.equal(e[5].attack,'Breath');
    assert(e[6].legato&&e[7].vibrato&&e[7].onset>0&&e[7].span+e[7].onset<1500);
    assert.equal(e[7].release,'gradual');
    assert(rows.every(n=>n.inferredAction&&n.actions&&!expr(n).tremolo));
  }
  assert.deepEqual(p,source);
});
test('six families use existing actions without changing pitch, timing, note counts, preset or model settings',()=>{
  for(const [program,name,root,family] of [[40,'Violin',67,'bowed'],[73,'Flute',72,'flute'],[56,'Trumpet',60,'brass'],
    [0,'Grand Piano',60,'piano'],[33,'Finger Bass',38],[24,'Nylon Guitar',52]]){
    const {p,t}=phrase(program,name,root);
    const q=parsed(apply(p)),out=q.tracks[0],actions=out.notes.filter(n=>n.actions);
    assert(actions.length>=2,name);assert.deepEqual(out.instrument,t.instrument);
    assert.equal(out.articulation?.enabled,t.articulation?.enabled);
    assert.deepEqual(out.modelling,t.modelling);
    for(const n of actions){
      assert.deepEqual(readActions(n.actions),n.actions);assert.equal(expr(n)?.family,family);
      if(!family)assert.equal(n.actions.strike,'finger');
      if(family==='piano')assert(!expr(n)?.vibrato);
    }
    const coords=n=>[n.key,n.start,n.duration];
    assert.deepEqual(out.notes.map(coords),t.notes.map(coords));
    assert.equal(events(q).length,8);
    assert.deepEqual(restoreRebuilt(out).notes,t.notes);
  }
});
test('violin motion reacts to style and length, tremolo needs evidence and pitch movement respects controller lanes',()=>{
  const {p,t}=phrase(40,'Violin',67);
  const first=realizePhrase(p,t).notes;
  const stronger=realizePhrase(p,withInterpretation(t,'expressive')).notes;
  assert(expr(stronger[3]).vibrato>expr(first[3]).vibrato);
  assert(first[7].swell&&expr(first[7]).onset>=38);
  assert(!stronger.some(n=>expr(n)?.tremolo));
  t.name='Violin tremolo';
  assert(expr(realizePhrase(p,t).notes[7]).tremolo);
  t.automation=[{parameter:'pitch',tick:0,value:1}];
  assert(!interpretPhrase(p,t).some(d=>d.actions));
  assert(!reconstructScore(p,naturalOptions)[0].notes.some(d=>d.actions));
});
test('a later note shapes the peak, kept decisions survive edits and Original leaves the written part intact',()=>{
  const {p,t}=phrase(),ids=new Set(['n3']);
  const kept=setDecisions(p,t,ids,'keep');
  const pin=parsed({...p,tracks:[kept]}).tracks[0];
  const initial=expr(realizePhrase(p,t).notes[3]);
  const change=track=>({...track,notes:track.notes.map((n,i)=>i===4?{...n,key:81}:n)});
  const changed=change(t);
  const current=expr(realizePhrase(p,changed).notes[3]);
  assert.notDeepEqual(initial,current);
  const locked=change(pin);
  assert.deepEqual(expr(realizePhrase(p,locked).notes[3]),initial);
  const auto=setDecisions(p,locked,ids,'auto');
  assert.deepEqual(expr(realizePhrase(p,auto).notes[3]),current);
  const written=setDecisions(p,locked,ids,'written');
  assert(!expr(realizePhrase(p,written).notes[3]));
  t.notes[1].actions=quickActions();t.notes[2].protected=true;
  const original=withInterpretation(t,'original');
  assert.deepEqual(realizePhrase(p,original).notes,t.notes);
  assert.deepEqual(apply(p).tracks[0].notes.slice(1,3),t.notes.slice(1,3));
});
test('direct review is reversible, scoped and idempotent including after save, manual edits survive the next pass',()=>{
  const {p,t}=phrase(),ids=new Set(['n1','n2','n3']),scope=new Map([[t.id,ids]]);
  const a=apply(p,{},scope),out=a.tracks[0];
  assert(!out.reconstruction);
  assert(out.notes[3].velocity!==86&&out.notes[3].rebuilt.velocity===86&&out.notes[3].actions);
  assert.deepEqual(out.notes.slice(4),t.notes.slice(4));
  const reload=parsed(a),again=apply(reload,{},scope);
  assert.deepEqual(again.tracks[0].notes,reload.tracks[0].notes);
  const stronger=rememberEntryEdits(out,apply(a,{style:'expressive'},scope).tracks[0],true);
  assert(!stronger.notes.some(n=>n.rebuilt?.edited));
  const edit=rememberEntryEdits(stronger,{...stronger,notes:stronger.notes.map((n,i)=>i===3?{...n,velocity:54}:n)});
  assert(edit.notes[3].rebuilt.edited);
  const next=apply({...p,tracks:[edit]}).tracks[0];
  assert.deepEqual(next.notes[3],edit.notes[3]);
  assert.deepEqual(restoreRebuilt(next).notes,t.notes);
  assert.deepEqual(setDecisions(a,out,ids,'auto').notes,t.notes);
});
test('velocity alone, gestures alone and complete reconstruction remain separately selectable',()=>{
  const {p,t}=phrase();
  const only=apply(p,{expression:false,articulation:false}).tracks[0];
  assert(only.notes.some(n=>n.velocity!==86)&&only.notes.every(n=>!n.actions&&!n.swell&&!n.contour));
  const actions=apply(p,{velocity:false}).tracks[0];
  assert(actions.notes.some(n=>n.actions)&&actions.notes.every(n=>n.velocity===86));
  const result=apply(p).tracks[0];
  assert(result.notes.some(n=>n.actions&&n.swell&&n.velocity!==86));
  assert.deepEqual(writtenForReview({...p,tracks:[result]}).tracks[0].notes,t.notes);
});
test('matching reference, a playable same string and style evidence govern exceptional transitions',()=>{
  const x={family:'electric',key:56,interval:2,length:.7,effort:0,accent:0,expressive:true,join:1,repeat:0};
  const c={velocity:70,articulation:true,expression:true,amount:1,beforeGap:0,afterGap:0,
    single:true,canLink:true,sameCourse:true,fretted:true,open:false,trackName:'Guitar',preset:'Electric Guitar'};
  const action=(move,context)=>phraseGesture({...x,...move},{...c,...context})?.actions;
  assert.equal(action().transition,'normal');
  const reference={confidence:.9,connection:.8,attack:0,dynamics:0};
  assert.equal(action({reference}).transition,'slide');
  assert.equal(action({reference},{sameCourse:false}).transition,'normal');
  assert.equal(action({reference},{beforeGap:.05}).transition,'normal');
  const bend={trackName:'Blues guitar',sameCourse:false,velocity:98,nextInterval:2};
  assert.equal(action({},bend).transition,'bend');
  assert.equal(action({},{...bend,open:true}).transition,'normal');
  assert.equal(action({},{...bend,nextInterval:3}).transition,'normal');
  assert.equal(readInferred({...action({},bend),bend:7},'electric'),undefined);
  assert.equal(readInferred(action(),'flute'),undefined);
});
test('the same playable octave pattern requires a slap style to suggest thumb and pop actions',()=>{
  for(const [name,program] of [['Slap Bass',36],['Finger Bass',33]]){
    const {p,t}=phrase(program,name,33);
    t.notes=[33,45,33,45].map((k,i)=>makeNote(k,480*i,420,126));
    const a=apply(p).tracks[0];
    assert.deepEqual(a.notes.map(n=>n.actions?.strike),program===36?['slap','pop','slap','pop']:Array(4).fill('finger'));
    assert.equal(a.articulation?.enabled,t.articulation?.enabled);
  }
});
