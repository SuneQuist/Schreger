const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),id));
const {gm,createProject,parseProject,patchId}=load('core/project');
const {makeEnhancement,enhancementFor,readEnhancement}=load('core/enhancement');
const {buildPlan}=load('audio/plan');
const {exportMidi}=load('export/midi'),{exportMusicXml}=load('export/musicxml');
global.DOMParser=require('@xmldom/xmldom').DOMParser;
const digest='a'.repeat(64);
function setup(){
  const score=createProject(),t=score.tracks[0];
  score.tracks=[t];
  t.instrument=gm(36,'Slap bass');
  t.notes=[{id:'one',key:43,start:0,velocity:98,duration:480},
    {id:'two',key:43,start:480,velocity:98,duration:480}];
  const profile={patch:patchId(t.instrument),digest,summary:'Measured',contour:{arcEnd2:-1,impactTrim:.5},variation:.4};
  return {score,t,profile};
}
const attacks=(p,d=digest)=>buildPlan(p,false,d).events.filter(e=>e.on&&!e.companion).map(e=>[e.start,e.velocity,e.touch]);

test('zero, disabled, unavailable, different content and changed program bypass enhancement',()=>{
  const {score,t,profile}=setup(),initial=attacks(score);
  t.enhancement=makeEnhancement(profile,0);
  assert.deepEqual(attacks(score),initial);
  t.enhancement=makeEnhancement(profile,100);
  assert.notDeepEqual(attacks(score),initial);
  for(const other of ['','f'.repeat(64)])assert.deepEqual(attacks(score,other),initial);
  t.enhancement.enabled=false;
  assert.deepEqual(attacks(score),initial);
  t.enhancement.enabled=true;
  t.instrument.program++;
  assert.deepEqual(attacks(score),initial);
});
test('bounded character and seeded touch protect manual settings, gestures, individual notes and locks',()=>{
  const {score,t,profile}=setup();
  for(const [character,gain] of [['faithful',-.5],['natural',-1],['cinematic',-1.25]]){
    t.enhancement=makeEnhancement(profile,100,character);
    assert.equal(enhancementFor(t).arcEnd2,gain);
    const a=attacks(score);assert.deepEqual(a,attacks(score));
    assert.notEqual(a[0][2].contour.impactTrim,a[1][2].contour.impactTrim);
  }
  t.contour={arcEnd2:.3};
  t.notes[0].contour={impactTrim:-.8};
  assert.equal(enhancementFor(t,t.notes[0]),undefined);
  assert.equal(enhancementFor(t,t.notes[1],{impactTrim:-1}),undefined);
  assert.equal(enhancementFor(t,{...t.notes[1],protected:true}),undefined);
  delete t.contour;
  for(const lock of ['contour.impactTrim','panel:Shaping']){
    t.enhancement=makeEnhancement(profile,100,'natural',[lock]);
    assert.equal(enhancementFor(t,undefined,undefined,1)?.impactTrim,undefined);
    assert.equal(t.enhancement.variation,0);
  }
});
test('each side of a velocity fade resolves its own bank and program',()=>{
  const {score,t,profile}=setup();
  t.enhancement=makeEnhancement(profile,100);
  t.variation={mode:'velocity',threshold:100,fade:16,alternate:{name:'Alt',program:37,bankMSB:0,bankLSB:0}};
  const plan=buildPlan(score,false,digest);
  const hits=plan.events.filter(e=>e.on&&!e.companion);
  assert.equal(hits.length,4);
  for(const e of hits)assert.equal(e.touch?.contour?.arcEnd2,plan.lanes[e.lane].track.instrument.program===36?-1:undefined);
});
test('small settings round-trip through projects and embedded scores without changing ordinary MIDI or notation',()=>{
  const {score,t,profile}=setup();
  const midi=exportMidi(score),xml=exportMusicXml(score);
  t.enhancement=makeEnhancement(profile,75,'faithful');
  const projects=[parseProject(JSON.stringify(score)),
    load('core/import/midi').parseMidi(exportMidi(score,true,false)).embeddedProject,
    load('core/import/musicxml').parseMusicXml(exportMusicXml(score,true)).embeddedProject];
  for(const p of projects)assert.deepEqual(p.tracks[0].enhancement,t.enhancement);
  assert.deepEqual(exportMidi(score),midi);
  assert.equal(exportMusicXml(score),xml);
  for(const bad of [{amount:-1},{variation:1.1},{character:'x'},{digest:'z'},{contour:{arcEnd2:-2}},{contour:{strike:1}}])
    assert.throws(()=>readEnhancement({...t.enhancement,...bad}));
});

const {layerContext}=load('core/layer-recovery');
const {phrase,phraseLength}=load('audio/layer-analysis');
const {renderComparison}=load('audio/phrase-comparison');
const {pcmWav}=load('export/wav');
function recoveryTrack(tail=[2.76,0,0]){
  const {t,profile}=setup();
  const recovery={kind:'pop',center:45,body:[2.42,2.73,2.7],tail,context:layerContext(t)};
  t.enhancement=makeEnhancement({...profile,recovery});
  return t;
}
test('audition ends on an affected measured register, with the same protected opener and performance in both passes',()=>{
  for(const [tail,key] of [[[2.76,0,0],41],[[0,.5,0],45],[[1,0,2.5],48],[[0,0,0],45]]){
    const t=recoveryTrack(tail),original=JSON.stringify(t);
    const [a,b]=[false,true].map(on=>parseProject(JSON.stringify(phrase(t,on))));
    assert.deepEqual(a.tracks[0].notes,b.tracks[0].notes);
    assert.equal(a.seed,b.seed);
    const notes=b.tracks[0].notes;
    assert.equal(notes.length,5);
    assert.equal(notes[0].protected,true);
    assert.equal(notes[0].key,key);
    assert.equal(notes[0].velocity,98);
    assert.equal(notes.at(-1).key,key);
    assert.equal(notes.at(-1).velocity,98);
    assert(notes.at(-1).duration>notes[0].duration);
    const [dry,wet]=[a,b].map(p=>buildPlan(p,false,digest).events.filter(x=>x.on&&!x.companion));
    const timing=events=>events.map(x=>[x.key,x.velocity,x.time,x.stroke.kind,x.stroke.seed]);
    assert.deepEqual(timing(wet),timing(dry));
    assert.deepEqual(wet[0].touch,dry[0].touch);
    assert(dry.every(x=>!x.touch?.contour));
    const c=wet.at(-1).touch.contour;
    if(tail.some(Boolean))assert(Math.abs(c.autoTail-Math.max(...tail)*.65*.75)<1e-8);
    else assert(c.autoBody>0);
    assert.equal(JSON.stringify(t),original);
  }
});
test('inactive recovery does not retarget the phrase or protect an ordinary repeat',()=>{
  for(const change of [t=>t.sound.tone--,t=>t.enhancement.enabled=false,t=>t.enhancement.amount=0,
    t=>t.contour={sampleSustain:1},t=>t.enhancement.recovery=undefined]){
    const t=recoveryTrack();
    change(t);
    for(const enabled of [false,true]){
      const notes=phrase(t,enabled).tracks[0].notes;
      assert.deepEqual(notes.map(n=>n.key),[45,45,45,47,50]);
      assert(notes.every(n=>!n.protected));
    }
  }
});
test('comparison uses one score, detects identical stereo takes and aborts between renders',async()=>{
  const t=recoveryTrack(),jobs=[],controller=new AbortController();
  const wav=pcmWav([Int16Array.of(42,-30,70,-12).buffer],48000,2);
  const pair=await renderComparison(t,async(p,signal,length)=>{
    assert.equal(signal,controller.signal);
    assert.equal(length,phraseLength);
    jobs.push(p);
    return wav;
  },controller.signal);
  assert.equal(pair.ending,41);
  assert.equal(pair.identical,true);
  assert.deepEqual(pair.gains,[1,1]);
  assert.equal(jobs.length,2);
  assert.deepEqual(jobs[0].tracks[0].notes,jobs[1].tracks[0].notes);
  assert.equal(jobs[0].tracks[0].enhancement,undefined);
  assert.deepEqual(jobs[1].tracks[0].enhancement,t.enhancement);
  let count=0;
  const stopped=async()=>{count++;controller.abort();return wav};
  await assert.rejects(renderComparison(t,stopped,controller.signal),{name:'AbortError'});
  await assert.rejects(renderComparison(t,stopped,controller.signal),{name:'AbortError'});
  assert.equal(count,1);
});
test('a harmonic-only ending stays on the measured side of a velocity boundary',()=>{
  const t=recoveryTrack([0,0,0]),r=t.enhancement.recovery;
  const zero=[0,0,0];
  r.body=zero;
  r.partials={start:[23,23,23],body:[zero,zero,zero],tail:[zero,zero,[0,3,0]],mix:zero,sustainMix:zero,trim:zero,
    zones:Array.from({length:8},(_,i)=>[1,65,i===7?96:118])};
  const [a,b]=[false,true].map(on=>phrase(t,on));
  assert.deepEqual(a.tracks[0].notes,b.tracks[0].notes);
  const hits=buildPlan(b,false,digest).events.filter(x=>x.on&&!x.companion);
  assert.equal(hits[0].key,48);
  assert.equal(hits[0].velocity,96);
  assert.equal(hits[0].touch?.contour,undefined);
  assert.equal(hits.at(-1).key,48);
  assert.equal(hits.at(-1).velocity,96);
  assert(hits.at(-1).touch.contour.autoEnd3>0);
});

test('a known inactive enhancement renders one original phrase only, including zero and bypass',async()=>{
  const {t,profile}=setup();
  const wav=pcmWav([Int16Array.of(42,-30,70,-12).buffer],48000,2);
  const empty=makeEnhancement({...profile,variation:0,contour:{}});
  for(const enhancement of [undefined,empty,makeEnhancement(profile,0),{...makeEnhancement(profile),enabled:false}]){
    let count=0;
    const result=await renderComparison({...t,enhancement},async score=>{
      assert.equal(score.tracks[0].enhancement,undefined);count++;return wav;
    },new AbortController().signal);
    assert(result.identical);assert.equal(count,1);
    assert.deepEqual(result.gains,[1,1]);
  }
});

const {phraseDifference}=load('audio/phrase-difference');
const {physicalTrack}=load('audio/phrase-comparison');
function testClip(values,rate=1000){
  const left=Float32Array.from(values),right=Float32Array.from(left,x=>-x);
  return {left,right,rate,rms:Math.sqrt(left.reduce((n,x)=>n+x*x,0)/left.length)};
}
test('Enhance draws the matched stereo residual and catches changes in the final partial window',()=>{
  const a=testClip(new Array(270).fill(.25)),b=testClip(a.left);
  b.right[269]+=.001;
  const snapshot=structuredClone([a,b]);
  const m=phraseDifference({takes:[a,b],gains:[1,1],identical:false});
  assert.equal(m.size,256);
  assert.equal(m.duration,.27);
  assert.equal(m.change.from,.2);
  assert.equal(m.change.to,.27);
  assert.equal(m.zoom,128);
  assert(Math.abs(m.change.db-20*Math.log10(.001/(.25*Math.sqrt(540))))<.001);
  assert(m.rows[2].endsWith('V27.216'));
  assert.deepEqual([a,b],snapshot);
});
test('Enhance reports identical takes, level-only changes, phase changes and invalid clocks separately',()=>{
  const a=testClip([.5,-.5]),b=testClip([1,-1]),c=testClip([-.5,.5]);
  for(const [second,gain] of [[a,1],[b,.5]]){
    const same=phraseDifference({takes:[a,second],gains:[1,gain],identical:a===second});
    assert.equal(same.change,undefined);
    assert.equal(same.zoom,1);
    assert.equal(same.identical,a===second);
    assert.equal(same.rows[0],same.rows[1]);
  }
  const opposite=phraseDifference({takes:[a,c],gains:[1,1],identical:false});
  assert.equal(opposite.rows[0],opposite.rows[1]);
  assert(Math.abs(opposite.change.db-20*Math.log10(2))<.00001);
  assert.equal(opposite.zoom,1);
  assert.throws(()=>phraseDifference({takes:[a,{...a,rate:1024}],gains:[1,1]}),/clock/);
  assert.throws(()=>phraseDifference({takes:[a,{...a,right:new Float32Array(1)}],gains:[1,1]}),/clock/);
  assert.throws(()=>phraseDifference({takes:[a,a],gains:[1,NaN]}),/levels/);
});
test('String demo renders both physical states with Enhance off, one unprotected exercise and no project writes',async()=>{
  for(const on of [true,false]){
    const t=physicalTrack(recoveryTrack(),on);
    t.articulation.physical.contact.hardness=77;
    const before=structuredClone(t),jobs=[];
    const pair=await renderComparison(t,async p=>{
      jobs.push(p.tracks[0]);
      return pcmWav([Int16Array.of(42,-30,70,-12).buffer],48000,2);
    },new AbortController().signal,'strings');
    assert.equal(pair.ending,undefined);
    assert.equal(jobs.length,3);
    assert.deepEqual(jobs.map(x=>x.articulation.physical.enabled),[false,true,true]);
    assert.deepEqual(jobs.map(x=>x.articulation.physical.presetFirst),[undefined,undefined,true]);
    assert(jobs.every(x=>!x.autoPerformance && x.notes.every(n=>n.articulation===undefined)));
    assert.deepEqual(physicalTrack(jobs[0],true),jobs[1]);
    assert.equal(jobs[1].articulation.physical.contact.hardness,77);
    assert(jobs.every(x=>!x.enhancement&&x.notes.every(n=>!n.protected)));
    assert.equal(jobs[0].notes.length,5);
    assert.deepEqual(t,before);
  }
});
