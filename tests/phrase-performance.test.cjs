const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=name=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),name));
const {gm,createProject,makeTrack,parseProject}=load('core/project');
const {setDecisions,readDecisions,interpretPhrase,realizePhrase,immediateDecision,applyPhraseDecision,phraseStats}=load('core/phrase-performance');
const {withInterpretation}=load('core/intelligence');
const {newStringModel}=load('core/modelling');
const {DEFAULT_ARTICULATION}=load('core/articulation');
const {defaultSustained}=load('core/sustained');
const {buildPlan}=load('audio/plan');
const {INSTRUMENT_REVISION}=load('core/instrument-profile');

function fixture(rows=[60,62,64,62],program=0,name='Grand Piano',mode='natural'){
  const p=createProject(),t=p.tracks[0];
  t.instrument=gm(program,name,name==='Drum Kit');
  t.intelligence={version:1,mode};
  t.notes=rows.map((n,i)=>({id:'n'+i,start:i*480,velocity:100,duration:480,...(typeof n==='number'?{key:n}:n)}));
  return {p,t,decisions:()=>interpretPhrase(p,t),play:()=>realizePhrase(p,t)};
}
const essentials=n=>[n.id,n.key,n.start,n.duration,n.velocity];
const events=p=>buildPlan(p).events.filter(e=>e.on);

test('interpretation is deterministic, independent of input order and non-destructive',()=>{
  const {p,t,decisions,play}=fixture();
  const written=structuredClone(p);
  const a=decisions();
  assert.ok(a.length>=3&&a.every(d=>d.confidence>0&&d.confidence<=1&&d.reason));
  const rendered=play();
  assert.deepEqual(rendered.notes.map(essentials),t.notes.map(essentials));
  assert.equal(rendered.intelligence,undefined);
  assert.equal(realizePhrase(p,rendered),rendered);
  assert.deepEqual(p,written);
  assert.deepEqual(events(parseProject(JSON.stringify(p))),events(p));
  assert.ok(events(p).some(e=>e.touch?.contour?.sampleAttack));
  t.notes.reverse();
  assert.deepEqual(decisions(),a);
  a[0].contour.sampleAttack=9999;
  assert.ok(Math.abs(decisions()[0].contour.sampleAttack)<2);
});
test('written, disabled, ensemble, timing, manual Enhance and legacy controllers take priority',()=>{
  const {p,t}=fixture();
  for(const field of [{intelligence:undefined},{intelligence:{...t.intelligence,enabled:false}},
    {autoPerformance:{enabled:true}},{stringTiming:{}},{feel:{}},{musician:{}},{variation:{}},
    {enhancement:{enabled:true}},{contour:{strike:2}},{excitation:{}},{fingerprint:{}},{gestureTones:{}}]){
    assert.deepEqual(interpretPhrase(p,{...t,...field}),[]);
  }
  assert.deepEqual(interpretPhrase({...p,ensemble:{enabled:true}},t),[]);
  assert.deepEqual(interpretPhrase(p,{...t,intelligence:{...t.intelligence,performance:false}}),[]);
  assert.equal(realizePhrase(p,withInterpretation(t,'original')).notes,t.notes);
});
test('explicit gestures, locked notes, silence and manual shaping survive unchanged',()=>{
  const manual=[{protected:true},{autoHold:true},{autoKept:{}},{articulation:'normal'},
    {articulation:'slap'},{fingering:{string:1}},{notation:{articulation:'staccato'}},
    {actions:{mute:'dead'}},{contour:{strike:-3}},{velocity:0},{noteColour:{}},{excitation:{}},
    {fingerprint:{}},{pianoBalance:{}}];
  const {p,t,play}=fixture([...manual.map(x=>({key:34,...x})),35],33,'Electric bass');
  const played=play();
  manual.forEach((_,i)=>{
    assert.equal(played.notes[i],t.notes[i]);
    assert.equal(immediateDecision(p,t,t.notes[i]),undefined);
    assert.equal(applyPhraseDecision(t.notes[i],{id:'n'+i,contour:{strike:1}}),t.notes[i]);
  });
  assert.notEqual(played.notes.at(-1),t.notes.at(-1));
});
test('imported articulation-free MIDI uses original velocities, gates and controllers',()=>{
  const {p,t,play}=fixture([70,92,101,46,127].map((velocity,i)=>({velocity,key:60+i,
    entryDuration:'authored',entryVelocity:'authored'})));
  t.automation=[{tick:480,parameter:'expression',value:75,curve:'step'}];
  const played=play();
  assert.deepEqual(played.notes.map(essentials),t.notes.map(essentials));
  assert.equal(played.automation,t.automation);
  assert.ok(played.notes.some(n=>n.contour));
  assert.deepEqual(events(p).map(e=>e.velocity),events({...p,tracks:[{...t,intelligence:undefined}]}).map(e=>e.velocity));
});
test('immediate touch cannot see future notes, refined playing detects the approaching crest',()=>{
  const {p,t,decisions}=fixture([60,67,65]);
  const preview=immediateDecision(p,t,t.notes[1]),a=decisions();
  t.notes[2].key=70;
  assert.deepEqual(immediateDecision(p,t,t.notes[1]),preview);
  assert.notDeepEqual(decisions().find(d=>d.id==='n1').contour,a.find(d=>d.id==='n1').contour);
});
test('accepted interpretations and written bypass round-trip and remain subordinate to explicit edits',()=>{
  const {p,t}=fixture([60,67,65,68]);
  const base=interpretPhrase(p,t);
  const kept=setDecisions(p,t,new Set(['n1']),'keep');
  const rejected=setDecisions(p,kept,new Set(['n3']),'written');
  const reopened=parseProject(JSON.stringify({...p,tracks:[rejected]})).tracks[0];
  reopened.notes[2].key=71;
  const first=interpretPhrase(p,reopened);
  assert.deepEqual(first.find(d=>d.id==='n1'),base.find(d=>d.id==='n1'));
  assert.ok(!first.find(d=>d.id==='n3'));
  const unlocked=setDecisions(p,reopened,new Set(['n1','n3']),'auto');
  assert.equal(unlocked.intelligence.decisions,undefined);
  assert.notDeepEqual(interpretPhrase(p,unlocked).find(d=>d.id==='n1'),base.find(d=>d.id==='n1'));
  reopened.notes[1].key++;
  assert.equal(realizePhrase(p,reopened).notes[1],reopened.notes[1]);
  assert.deepEqual(t.notes.map(n=>n.key),[60,67,65,68]);
});
test('untrusted locks cannot inject arbitrary gains, trigger gestures or write to the score',()=>{
  const make=extra=>({id:'abc',choice:'keep',context:'x',
    decision:{id:'abc',reason:'kept',confidence:.8,...extra}});
  for(const row of [{contour:{sampleAttack:9}},{contour:{autoMotion:1}},{sample:{attack:1}},
    {sample:{impactTrim:Infinity}},{articulation:'slap'},{articulation:'hammer'},
    {noteColour:{profile:'bass:material',offsets:{'articulation.strength':100}}}]){
    assert.equal(readDecisions([make(row)]),undefined);
  }
  const ok=make({contour:{sampleAttack:.8}});
  assert.deepEqual(readDecisions([ok,ok,null]),[ok]);
});
test('the physical voice only links feasible weak, quick attacks with explicit permission',()=>{
  const {p,t,decisions}=fixture([29,{key:31,velocity:86},29,{key:28,velocity:80}],33,'Electric bass','expressive');
  t.articulation={...DEFAULT_ARTICULATION,physical:newStringModel('bass')};
  assert.deepEqual(decisions().filter(d=>d.articulation).map(d=>d.articulation),['hammer','pull']);
  assert.deepEqual(events(p).map(e=>e.stroke.from),[undefined,29,undefined,29]);
  const keep=setDecisions(p,t,new Set(t.notes.map(n=>n.id)),'keep');
  assert.deepEqual(interpretPhrase(p,keep),decisions());
  for(const edited of [{articulation:undefined},{intelligence:{version:1,mode:'natural'}},
    {sections:[{}]},{automation:[{parameter:'pitch'}]}]){
    assert.ok(!interpretPhrase(p,{...t,...edited}).some(d=>d.articulation));
  }
  t.notes[0].protected=true;
  t.notes[2].duration=479;
  assert.ok(!decisions().some(d=>d.articulation));
});
test('repeated notes, same-string muting, kick support and chord voicing affect only touch',()=>{
  const pair=fixture([29,29,29,29],33,'Electric bass');
  const before=pair.decisions();
  assert.notDeepEqual(before[0].contour,before[1].contour);
  pair.t.notes[0].articulation='dead';
  assert.match(pair.decisions()[0].reason,/damping/);
  pair.p.tracks.push({...makeTrack(gm(0,'Drum Kit',true)),notes:[{...pair.t.notes[2],key:36}]});
  assert.notDeepEqual(pair.decisions().find(d=>d.id==='n2').contour,before.find(d=>d.id==='n2').contour);
  const {decisions}=fixture([60,{key:64,start:0},{key:67,start:0}]);
  const [low,mid,high]=decisions();
  assert.ok(high.contour.sampleAttack>low.contour.sampleAttack);
  assert.ok(low.contour.sampleAttack>(mid.contour.sampleAttack??0));
});
test('reference guidance scales the matching family only and cannot enable a distinctive technique',()=>{
  const {t,decisions}=fixture(),base=decisions();
  t.intelligence.reference={version:1,family:'bass',source:'phrase',examples:4,confidence:.95,attack:-1,dynamics:.5,connection:.8};
  assert.deepEqual(decisions(),base);
  t.intelligence.reference.family='piano';
  assert.ok(decisions()[0].contour.sampleAttack<base[0].contour.sampleAttack);
  assert.ok(!decisions().some(d=>d.articulation));
});
test('measured corrections are separate, with bank, sample rate and duration gates',()=>{
  const {p,t}=fixture([{key:60},{key:60,duration:960},{key:60,start:1440,duration:960}]);
  const digest='a'.repeat(64);
  t.intelligence.performance=false;
  t.intelligence.profile={version:1,revision:INSTRUMENT_REVISION,digest,patch:'generaluser:0:0:0:0',
    rate:48000,family:'piano',confidence:.9,regions:[{key:60,firstKey:60,lastKey:60,low:85,high:127,
      velocity:100,confidence:.9,phase:.7,texture:.15,motion:.05,loops:1,decayDb:-4,pitchSpan:3,
      body:true,strike:true,attackMs:12,repeat:1,harmonics:[.3,.12,.08,.04,.01,.01]}]};
  assert.deepEqual(interpretPhrase(p,t,digest,44100),[]);
  assert.deepEqual(interpretPhrase(p,t,'b'.repeat(64),48000),[]);
  const rows=interpretPhrase(p,t,digest,48000);
  assert.ok(rows.some(d=>d.sample?.arcEnd2)&&rows.every(d=>!d.contour));
  assert.equal(rows.find(d=>d.id==='n0')?.sample?.arcEnd2,undefined);
  t.intelligence.enhancement=false;
  assert.deepEqual(interpretPhrase(p,t,digest,48000),[]);
});
test('bow pressure and wind continuity drive active voices, always preserve their presets',()=>{
  for(const [family,program,name] of [['bowed',40,'Violin'],['flute',73,'Flute'],['brass',56,'Trumpet'],['reed',71,'Clarinet']]){
    const {p,t,play}=fixture([60,62,64,65],program,name);
    const model=defaultSustained(family);
    t.modelling={sustained:{[family]:model}};
    const played=play();
    assert.equal(played.modelling,t.modelling);
    assert.ok(played.notes.some(n=>n.noteColour?.profile===family+':sustained'));
    assert.ok(events(p).some(e=>e.stroke?.noteOffsets));
    assert.deepEqual(played.notes.map(essentials),t.notes.map(essentials));
  }
});
test('local edits reuse unrelated gestures; a rest clears prior player state',()=>{
  const {t,decisions}=fixture(Array.from({length:128},(_,i)=>({key:60+(i%5),start:i*480+(i>=65?3840:0)})));
  const before=decisions(),s=phraseStats();
  t.notes[61].key+=4;
  const after=decisions(),e=phraseStats();
  assert.ok(e.reused-s.reused>115);
  assert.deepEqual(before.filter(d=>Number(d.id.slice(1))>=65),after.filter(d=>Number(d.id.slice(1))>=65));
});
test('Natural leaves a lone note unshaped without measured evidence',()=>{
  const {p,t,decisions,play}=fixture([60]);
  assert.deepEqual(decisions(),[]);
  assert.equal(play().notes[0],t.notes[0]);
  assert.equal(immediateDecision(p,t,t.notes[0]),undefined);
  t.intelligence.mode='expressive';
  assert.ok(decisions()[0].contour.sampleAttack);
});
test('fresh electric guitar uses a six-string layout, retaining explicit or legacy tuning',()=>{
  const {p,t}=fixture([55,59,64,67],27,'Clean Guitar','expressive');
  const {modelTuning}=load('core/modelling');
  const digest='a'.repeat(64);
  t.intelligence.autoStrings=true;
  t.intelligence.profile={version:1,revision:INSTRUMENT_REVISION,digest,patch:'generaluser:0:0:0:27',
    rate:48000,family:'electric',confidence:.9,regions:[]};
  const voice=realizePhrase(p,t,digest,48000);
  assert.deepEqual(modelTuning(voice),[64,59,55,50,45,40]);
  assert.equal(voice.articulation.physical.presetFirst,true);
  assert.equal(t.articulation,undefined);
  assert.equal(t.modelling,undefined);
  assert.equal(realizePhrase({...p,ensemble:{enabled:true}},t,digest,48000).articulation,undefined);
  t.instrument.tuning=[61,56,52,47,42,37];
  assert.deepEqual(modelTuning(realizePhrase(p,t,digest,48000)),t.instrument.tuning);
  delete t.instrument.tuning;
  t.articulation={...DEFAULT_ARTICULATION,physical:newStringModel('electric')};
  assert.deepEqual(modelTuning(realizePhrase(p,t,digest,48000)),modelTuning(t));
});
test('idle batches can be cancelled and produce the same result as a synchronous render',()=>{
  const {warmPhraseInBatches}=load('core/phrase-performance');
  const {p,t,decisions}=fixture(Array.from({length:500},(_,i)=>60+(i%7)));
  const queue=new Map();
  let cnt=0;
  const resolve=()=>{
    const [id,work]=queue.entries().next().value;
    queue.delete(id);
    work({timeRemaining:()=>0});
  };
  const existing=global.window;
  try{
    global.window={requestIdleCallback(run){queue.set(++cnt,run);return cnt;},cancelIdleCallback(id){queue.delete(id);}};
    const stop=warmPhraseInBatches(p,t);
    resolve();resolve();resolve();resolve();
    stop();
    assert.equal(queue.size,0);
    const before=decisions();
    warmPhraseInBatches(p,t);
    while(queue.size)resolve();
    assert.ok(cnt>7);
    assert.deepEqual(decisions(),before);
  }finally{if(existing===undefined)delete global.window;else global.window=existing;}
});
test('compound meters and meter changes retain their own downbeat',()=>{
  const {p,t,decisions}=fixture(Array.from({length:17},()=>60));
  p.timeSignature=[6,8];
  p.meterChanges=[{bar:1,timeSignature:[3,4]},{bar:2,timeSignature:[4,4]}];
  const rows=decisions();
  const attack=i=>rows.find(d=>d.id===t.notes[i].id)?.contour?.sampleAttack??0;
  assert.ok(attack(6)>attack(5));
  assert.ok(attack(12)>attack(11));
});
