const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),id));
const {gm,createProject,makeTrack,makeNote,parseProject}=load('core/project');
const {guidanceFor,readReferenceGuidance}=load('core/reference-guidance');
const {recordedExample,learnGuidance,applyGuidance}=load('audio/reference-intelligence');
const {auditoryMeter}=load('audio/auditory-match');
const {matchReference,presetMeter}=load('audio/match-reference');
const {defaultPriorities}=load('audio/match-objectives');
const {transferRisk,comparePresetBranches}=load('audio/deep-presets');
const {profileSignal}=load('audio/preset-profile');
const {presetAdvice,withPreset,pickFinalists}=load('audio/preset-selection');
const {matchFields}=load('audio/match-fields');
const {exportMidi}=load('export/midi'),{parseMidi}=load('core/import/midi');
const {exportMusicXml}=load('export/musicxml'),{parseMusicXml}=load('core/import/musicxml');
global.DOMParser=require('@xmldom/xmldom').DOMParser;
const keys=[57,60,62,64,67];
function audio({sequence=keys,levels=[],attack=1,fade=1,rate=16000,extra=0,gain=1}={}){
  const n=rate*.4;
  const left=Float32Array.from({length:sequence.length*n},(_,i)=>{
    const k=Math.floor(i/n), t=(i%n)/rate;
    const w=2*Math.PI*440*2**((sequence[k]-69)/12)*t;
    return .1*gain*(levels[k]??1)*Math.min(1,t/.004)*(t<.04?attack:1)*(t>.27?fade:1)*
      (Math.sin(w)+.2*Math.sin(2*w)+extra*Math.cos(1.37*w));
  });
  return {left,right:left,rate};
}
function phrase(overrides={}){
  return {reference:audio({levels:[.5,.75,1,1.25,1.5],attack:2,fade:.35,...overrides}),before:audio(),
    gestures:keys.map((key,i)=>({key,at:i*.4,end:(i+1)*.4}))};
}
function song(sequence=keys){
  const p=createProject(),t=makeTrack(gm(0,'Acoustic Grand Piano'));
  p.bpm=120;p.tempoChanges=undefined;p.tracks=[t];
  t.notes=sequence.map((k,i)=>makeNote(k,i*384,384,90));
  return p;
}
test('A direct phrase can transfer attack, dynamic spread and connection without storing notes or audio',()=>{
  const example=phrase(),x=learnGuidance('phrase','piano',[example]);
  assert(x.guidance,x.message);
  assert(x.guidance.attack>.5&&x.guidance.dynamics>.2&&x.guidance.connection<-.5);
  assert.equal(x.guidance.examples,5);
  assert.deepEqual(readReferenceGuidance({...x.guidance,left:example.reference.left,notes:keys}),x.guidance);
  const y=learnGuidance('phrase','piano',[phrase({gain:.5})]);
  for(const key of ['attack','dynamics','connection','confidence'])assert(Math.abs(y.guidance[key]-x.guidance[key])<1e-10);
  assert.deepEqual(learnGuidance('phrase','piano',[example,{...phrase({extra:1}),validation:true}]),x);
  assert(!learnGuidance('phrase','piano',[{...example,reference:example.before}]).guidance);
});
test('Mixed, uncertain, clipped, sparse, off-pitch and polyphonic examples abstain',()=>{
  const example=phrase();
  for(const kind of ['mixed','unknown','takes'])assert(!learnGuidance(kind,'piano',[example]).guidance);
  for(const bad of [phrase({extra:1}),phrase({gain:20}),phrase({sequence:keys.map(k=>k+3)}),
    {...example,gestures:example.gestures.slice(0,2)},
    {...example,gestures:[example.gestures[0],...example.gestures]},
    {...example,reference:audio({sequence:[57]})}])
    assert(!learnGuidance('phrase','piano',[bad]).guidance);
  assert(!learnGuidance('phrase','drums',[example]).guidance);
});
test('Separate training strikes only teach attack. A validation take cannot provide missing support',()=>{
  const takes=keys.map((key,i)=>({gestures:[{key,at:0,end:.4}],before:audio({sequence:[key]}),
    reference:audio({sequence:[key],attack:.5,gain:1+i/3})}));
  const r=learnGuidance('takes','flute',takes);
  assert(r.guidance,r.message);assert(r.guidance.attack<-.5);
  assert.equal(r.guidance.connection,0);assert.equal(r.guidance.dynamics,0);
  assert(!learnGuidance('takes','flute',takes.map((v,i)=>({...v,validation:i>=2}))).guidance);
  for(const extra of [{examples:11},{version:2},{confidence:.2},{source:'mix'},{family:'none'},
    {connection:.5},{dynamics:1},{attack:2},{attack:NaN}])assert(!readReferenceGuidance({...r.guidance,...extra}));
});
test('Guidance on new pitches preserves the written score and round trips through project, MIDI and MusicXML',()=>{
  const guidance=learnGuidance('phrase','piano',[phrase()]).guidance;
  const original=song([65,67,71]),t=original.tracks[0],before=JSON.stringify(original);
  const p=applyGuidance(original,t.id,guidance);
  assert.equal(JSON.stringify(original),before);assert.equal(p.tracks[0].notes,t.notes);
  assert.equal(p.tracks[0].intelligence.enabled,true);
  for(const copy of [parseProject(JSON.stringify(p)),parseMidi(exportMidi(p,true)).embeddedProject,
                      parseMusicXml(exportMusicXml(p,true)).embeddedProject]){
    assert.deepEqual(guidanceFor(copy.tracks[0]),guidance);assert.deepEqual(copy.tracks[0].notes,t.notes);
  }
  assert(!guidanceFor(applyGuidance(p,t.id).tracks[0]));
  assert(!guidanceFor(withPreset(p.tracks[0],gm(74,'Recorder'))));
  assert.deepEqual(guidanceFor(withPreset(p.tracks[0],gm(1,'Bright piano'))),guidance);
  assert.equal(recordedExample(original,audio(),audio()).gestures.length,3);
});
test('Auditory comparison ignores gain and stereo polarity but detects attack and evolving spectrum',()=>{
  for(const rate of [16000,44100,48000]){
    const target=audio({sequence:[57],rate}),meter=auditoryMeter(target,'piano');
    assert(meter);assert.equal(meter(target),0);
    const quieter=audio({sequence:[57],rate,gain:.5});
    assert(meter({...quieter,right:quieter.right.map(x=>-x)})<1e-6);
    assert(meter(audio({sequence:[57],rate,extra:.5}))>.08);
    assert(meter(audio({sequence:[57],rate,attack:.2}))>.03);
  }
});
test('Deep keeps its legacy meter available and opts out for live, short or disabled comparisons',()=>{
  const o={label:'control',session:song([57]),before:audio({sequence:[57]}),reference:audio({sequence:[57],extra:.4}),seconds:.4};
  const scan=(pri=defaultPriorities,live=false,auditory=true)=>presetMeter(o,true,pri,live,false,false,undefined,auditory).baseline;
  const a=scan(),b=scan(defaultPriorities,false,false);
  assert.equal(a.auditoryWeight,.12);assert(a.auditoryError>0);
  assert.equal(a.classic,b.error);assert.equal(a.error,.88*a.classic+.12*a.auditoryError);
  for(const s of [b,scan({...defaultPriorities,temporal:0}),scan({...defaultPriorities,balance:0}),scan(defaultPriorities,true)])
    assert.equal(s.auditoryWeight,0);
  assert(!auditoryMeter(o.before,'piano',0,.025));
});
test('Verified acoustic diversity, close and mixed fallbacks, and advice never depend on bank names',()=>{
  const a=gm(0,'A'),b=gm(1,'B'),c=gm(2,'C');
  const first=profileSignal(audio({sequence:[57]}),57),other=profileSignal(audio({sequence:[57],extra:1}),57);
  const row=(patch,dry,p)=>({patch,dry,profiles:[p],nativeScores:[dry,dry,dry],score:dry,first:p});
  const rows=[row(a,15,other),row(b,2,first),row(c,4,other)];
  assert.deepEqual(pickFinalists(rows,b,1).map(r=>r.patch),[b,c]);
  const check=(r,clean=true)=>presetAdvice(r,[first,first,first],'piano',a,clean).confidence;
  assert.equal(check([rows[1],rows[0]]),'strong');
  assert.equal(check([rows[1],rows[0]],false),'low');
  assert.equal(check([rows[1],{...rows[0],score:2.1}]),'low');
  assert.equal(check([rows[1]]),'low');
  assert(transferRisk([0,.4],[.4,.15])>0);
  assert.equal(transferRisk([0,.1],[.4,.15]),0);
});
test('A genuine new preset survives locked controls and held takes without searching a duplicate twice',async()=>{
  const session=song([57]),track=session.tracks[0],target=audio({sequence:[57],extra:.5}),before=audio({sequence:[57]});
  const locked=matchFields(track,'deep','instrument').map(f=>f.id).filter(k=>k!=='contour.phase2');
  const options={session,scope:'instrument',depth:'deep',auditory:true,before,reference:target,seconds:.4,locked,maxTrials:6,
    signal:new AbortController().signal,render:async p=>p.tracks[0].instrument.program===3?target:before};
  const seed=(program,clip)=>({patch:gm(program,'Piano '+program),bank:'Fixture',score:program,clips:[clip]});
  const f=await comparePresetBranches({...options,examples:[{...options,label:'held',reference:before,validation:true}]},
    [seed(1,before),seed(2,before),seed(3,target)],{screened:4,warnings:[],verificationRenders:3});
  assert.equal(f.diagnostics.presetSearch.selected.program,3);
  assert.equal(f.diagnostics.presetSearch.runs.find(r=>r.patch.program===2).limit,0);
  assert.equal(f.diagnostics.examples[1].validation,true);assert.equal(f.diagnostics.examples[1].after.auditoryWeight,.12);
  assert.equal(f.error,0);assert(f.trials<=6);assert.deepEqual(f.diagnostics.locked,locked);
  assert.equal(track.instrument.program,0);
  const ordinary=await matchReference(options);
  assert.equal(ordinary.diagnostics.examples[0].before.auditoryWeight,.12);
  assert.equal(ordinary.rows.length,0);
});
