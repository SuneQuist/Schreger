const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),'core',id));
const {gm,createProject,PPQ,makeTrack,makeNote,patchId}=load('project');
const {phraseScope,planPerformance}=load('humanize-performance');
const {naturalOptions,reconstructScore}=load('reconstruct-score');
const {approveReconstruction,bakeReconstruction}=load('reconstruction');
const {INSTRUMENT_REVISION,readInstrumentProfile}=load('instrument-profile');
const {controllerMidi}=require('./controller-fixture.cjs');
const {parseMidi}=load('import/midi');
const {openImportedScore}=load('import/placement');
const base={style:'automatic',strength:85,velocity:true,articulation:true,expression:true,timing:false,length:false};
const all={...base,timing:true,length:true};
const empty={...base,velocity:false,articulation:false,expression:false};
const scope=(t,ids)=>new Map([[t.id,new Set(ids)]]);
const score=(...tracks)=>({...createProject(),bpm:120,bars:16,seed:42,tracks});
function phrase(name='Flute',program=73,vel=84,keys=[72,74,76,79,77,76,74,72]){
  const t=makeTrack(gm(program,name));
  t.intelligence={version:1,mode:'natural',autoStrings:false};
  t.notes=keys.map((key,i)=>({...makeNote(key,i*PPQ,PPQ,Array.isArray(vel)?vel[i]:vel),
    id:'n'+i,entryVelocity:'authored',entryDuration:'authored'}));
  return t;
}
const part=(t,settings=base,ids)=>planPerformance(score(t),settings,ids?scope(t,ids):undefined)[0];

test('one shared evaluation chooses restrained supporting voices, a connected lead and the bass pulse',()=>{
  const lead=phrase(),comp=phrase('Piano',0,87),bass=phrase('Finger Bass',33,126,[33,33,38,38,40,36,35,33]);
  comp.name='Rhythm backing';
  const p=score(lead,comp,bass),before=structuredClone(p);
  const a=planPerformance(p,base);
  assert.deepEqual(a.map(r=>r.style),['expressive','subtle','natural']);
  assert(a.every(r=>r.rationale&&r.notes.length));
  assert(a[0].notes.some(r=>r.actions?.expression?.legato));
  assert(a[0].notes.some(r=>r.actions?.expression?.vibrato));
  assert(a[2].notes.every(r=>r.velocity<126));
  assert.deepEqual(planPerformance(p,base),a);
  assert.deepEqual(p,before);
  assert.deepEqual(planPerformance(p,base,new Map()),[]);
});
test('intentional dynamics, ramps, played timing and isolated attacks can return no recommendation',()=>{
  for(const velocities of [[64,70,77,94,83,81,69,71],[81,82,83,84,85,86,87,88],[80,80,80,125,80,80,80,80]]){
    const t=phrase('Flute',73,velocities);
    const auto=part(t,all);assert(auto.preserved);assert.deepEqual(auto.notes,[]);
    const more=part(t,{...all,style:'expressive'});
    assert(more.notes.every(d=>!d.velocity&&!d.delay&&!d.length));
  }
  const timed=phrase();timed.notes.forEach((n,i)=>n.start+=i*7);
  assert.deepEqual(part(timed,all).notes,[]);
  assert.deepEqual(part(phrase('Flute',73,126,[68]),all).notes,[]);
  assert.deepEqual(part(phrase(),{...all,strength:0}).notes,[]);
});
test('selected notes use a crest outside the selection without spilling values onto its neighbours',()=>{
  const t=phrase();
  const a=part(t,base,['n3']);
  assert.deepEqual(a.notes.map(n=>n.id),['n3']);
  t.notes[4].key=82;
  const b=part(t,base,['n3']);
  assert(a.notes[0].velocity>b.notes[0].velocity);
  assert.deepEqual(b.notes.map(n=>n.id),['n3']);
  const pair=phrase('Slap Bass',36,126,[33,45,33,45]);
  pair.notes.forEach((n,i)=>{n.duration=420;n.start=480*i;});
  assert.equal(part(pair,base,['n1']).notes[0].actions?.strike,'finger');
  assert.deepEqual(part(pair,base,['n0','n1']).notes.map(r=>r.actions?.strike),['slap','pop']);
});
test('phrase scope observes actual time, includes simultaneous attacks and finds repeated source windows',()=>{
  const t=phrase();t.notes.push({...t.notes[2],id:'top',key:83});
  for(const n of t.notes)if(n.start>=4*PPQ)n.start+=PPQ;
  t.notes.push({...t.notes[3],id:'silent',velocity:0});
  t.notes.reverse();
  const p=score(t);
  assert.deepEqual([...phraseScope(p,t,'n2',7*PPQ)],['n0','n1','n2','top','n3']);
  assert.deepEqual([...phraseScope(p,t,undefined,5.25*PPQ)],['n4','n5','n6']);
  assert.deepEqual([...phraseScope(p,t,undefined,8*PPQ)],['n7']); // two-bar cadence
  t.sections=[{id:'one',start:0,sourceStart:5*PPQ,duration:3*PPQ},
    {id:'two',start:3*PPQ,sourceStart:0,duration:2*PPQ},{id:'three',start:8*PPQ,sourceStart:0,duration:4*PPQ}];
  assert.deepEqual([...phraseScope(p,t,'n1',3*PPQ)],['n0','n1']);
  assert.deepEqual([...phraseScope(p,t,undefined,PPQ)],['n4','n5','n6']);
  assert.deepEqual([...phraseScope(p,t,'n1',9*PPQ)],['n0','n1','n2','top','n3']);
  delete t.sections;
  t.notes=t.notes.filter(n=>!['top','silent'].includes(n.id));
  t.notes.find(n=>n.id==='n3').duration=PPQ*1.5;
  assert.equal(phraseScope(p,t,'n2',0).size,4);
  p.tempoChanges=[{tick:PPQ*4,bpm:180}];
  assert(phraseScope(p,t,'n2',0).has('n4'));
});
test('independent categories do not introduce attacks, motion or geometry from disabled settings',()=>{
  const t=phrase();
  for(const n of t.notes)n.duration-=80;
  const off=part(t,empty);
  assert.deepEqual(off.notes,[]);
  assert(off.lengthCount&&off.timingCount);
  for(const category of ['length','timing','velocity','articulation','expression']){
    const a=part(t,{...empty,[category]:true});
    assert(a.notes.length,category);
    for(const n of a.notes){
      if(category==='expression'){
        assert(!n.actions&&!n.articulation&&!n.delay&&!n.length&&!n.velocity);
        assert(n.swell||n.contour?.sampleSustain);
        assert(Object.keys(n.contour??{}).every(k=>k.endsWith('Sustain')));
      }else if(category==='articulation'){
        assert(!n.swell&&!n.actions?.expression?.vibrato&&!n.actions?.expression?.tremolo);
        assert(!n.contour?.sampleSustain);
      }else assert.deepEqual(Object.keys(n).sort(),[category==='timing'?'delay':category,'id','reason'].sort());
    }
  }
  const a=part(t,all);
  assert.equal(a.notes.filter(n=>n.length).length,off.lengthCount);
  assert.equal(a.notes.filter(n=>n.delay).length,off.timingCount);
});
test('timing is bounded by free space and leaves a partially authorized chord intact',()=>{
  const t=phrase('Steel Guitar',25,86,[48,52,55,60,48,52,55,60]);
  t.notes.forEach((n,i)=>{n.start=i<4?0:PPQ;n.duration=360;});
  const partial=part(t,all,['n0','n1','n4','n7']);
  assert(partial.notes.length);
  assert.equal(partial.timingCount+partial.lengthCount,0);
  const entire=part(t,all);assert(entire.lengthCount===8&&entire.timingCount>0);
  for(const d of entire.notes){
    const n=t.notes.find(n=>n.id===d.id);
    assert(n.start+(d.delay??0)>=0&&Math.abs(d.delay??0)<=96);
    assert(d.length>0&&d.length<n.duration);
  }
  t.automation=[{tick:0,value:100,curve:'step',parameter:'volume'}];
  const controlled=part(t,all);
  assert.equal(controlled.timingCount+controlled.lengthCount,0);
});
test('respect performed decisions on both sides of imported, manual and protected notes',()=>{
  const t=phrase();
  t.notes[0].protected=true;t.notes[1].writtenDynamic=true;
  t.notes[2].actions={strike:'finger',transition:'normal',mute:'none',bend:2};
  t.notes[3].articulation='pick';t.notes[4].autoHold=true;
  t.intelligence.decisions=[{choice:'written',id:'n5'}];
  const p=score(t);
  const legacy=approveReconstruction(p,reconstructScore(p,naturalOptions),scope(t,['n6']));
  assert.deepEqual(planPerformance(legacy,all)[0].notes.map(n=>n.id),['n7']);
  const direct=bakeReconstruction(legacy,undefined,true);
  assert(!planPerformance(direct,all)[0].notes.some(n=>n.id!=='n7'));
  const player=score({...t,musician:{}});assert.deepEqual(planPerformance(player,all)[0].notes,[]);
  assert.deepEqual(planPerformance({...p,ensemble:{enabled:true}},all)[0].notes,[]);
});
test('Auto uses a confident sounding local sample and leaves existing enhancement alone',()=>{
  const t=phrase();
  const proto={firstKey:70,lastKey:78,low:55,high:110,voices:1,loops:1,root:74,
    stretch:0,crest:7,attackMs:5,decayDb:-3,releaseDb:-35,centroid:800,texture:.12,
    harmonics:[.32,.08,.07,0,0,.03],motion:.34,width:.15,phase:.89,repeat:1,
    pitchSpan:32,deviation:1,body:true,strike:false,confidence:.85};
  const regions=[56,63,70,83,96,109].map(velocity=>({...proto,key:74,velocity,level:-45+velocity*.4}));
  t.intelligence.profile=readInstrumentProfile({version:1,revision:INSTRUMENT_REVISION,digest:'a'.repeat(64),
    patch:patchId(t.instrument),rate:48000,family:'flute',regions});
  const a=part(t,all);assert.equal(a.style,'subtle');assert.match(a.rationale,/preset/);
  assert(a.notes.every(r=>r.id==='n3'||!r.actions?.expression?.vibrato));
  t.intelligence.profile.patch='generaluser:0:0:0:2';
  assert.equal(part(t).style,'expressive');
  t.enhancement={enabled:true};
  assert(part(t,base).notes.every(r=>!r.contour&&!r.actions&&!r.swell&&!r.noteColour));
});
test('clipped MIDI can recover attack variation while existing expression automation retains the rest',()=>{
  for(const kind of ['moving','setup','expressive']){
    const raw=parseMidi(controllerMidi(kind));
    const p=openImportedScore(raw,[{part:raw.parts[0],instrument:gm(0,'Piano')}]).project;
    const original=structuredClone(p);
    const [a]=planPerformance(p,all);
    assert.equal(a.notes.length,kind==='expressive'?0:63);
    if(kind==='moving')assert(a.notes.every(n=>n.velocity&&!n.swell&&!n.delay&&!n.length&&!n.actions&&!n.contour));
    assert.deepEqual(p,original);
  }
});

test('approving part of a mechanical line does not conceal the remaining uniform attacks',()=>{
  const t=phrase('Flute',73,126),p=score(t);
  const target=scope(t,['n0','n1','n2']);
  const baked=bakeReconstruction(approveReconstruction(p,planPerformance(p,base,target),target),target,true);
  assert(baked.tracks[0].notes[0].rebuilt);
  const follow=planPerformance(baked,base)[0];
  assert(!follow.preserved);
  assert(follow.notes.some(n=>n.velocity!==undefined));
  assert(follow.notes.every(n=>!target.get(t.id).has(n.id)));
});
