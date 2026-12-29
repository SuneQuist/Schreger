const assert=require('node:assert/strict');
const {test}=require('node:test');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),id));
const {modeProposals}=load('audio/mode-fit');
const {matchFields,panelLock,isLocked}=load('audio/match-fields');
const {createProject,makeNote,parseProject}=load('core/project');
const {resolvedContour}=load('core/contour');
const {newStringModel}=load('core/modelling');
const {DEFAULT_ARTICULATION}=load('core/articulation');
const {ContourVoice}=load('audio/contour-voice');

test('reference dips drive suggestions relative to the played pitch and require resolved neighbours',()=>{
  function example(key,conf=1,depthDb=12){
    const hz=440*2**((key-69)/12);
    const frame=(...freq)=>({peakHz:freq[0]*hz,peaks:freq.map(v=>({hz:v*hz,confidence:conf})),dips:[{hz:18*hz,depthDb}]});
    return {ringing:[{band:'mid',windows:[
      {startMs:45,a:frame(17.7),b:frame(18)},
      {startMs:80,a:frame(18.25,17.7),b:frame(18)},
      {startMs:140,a:frame(22.2),b:frame(18,22)}
    ]}]};
  }
  const plan=modeProposals(example(50),50);
  assert.deepEqual(plan,modeProposals(example(53),53));
  assert.equal(plan.split[0].modeRatio,18);
  assert.ok(plan.split[0].mainTune<0 && plan.split[0].partnerTune>0);
  assert.ok(plan.late.some(x=>x.lateRatio===22&&x.mainLate>0));
  assert.equal(modeProposals(example(50,.05),50).split.length,0);
  assert.ok(modeProposals(example(50,1,1),50).split.every(p=>p.mainTune===p.partnerTune));
  assert.deepEqual(modeProposals(undefined,50),{split:[],late:[]});
});

test('Deep only exposes available strings and preserves mode controls across a project round-trip',()=>{
  const song=createProject(),t=song.tracks[0],n=makeNote(43,0,480,92);
  t.notes=[n];
  t.modelling={override:'bass'};
  const physical=newStringModel('bass');
  t.articulation={...DEFAULT_ARTICULATION,blend:50,physical};
  const fields=()=>matchFields(t,'deep','notes');
  const has=k=>fields().some(f=>f.id==='contour.'+k);
  physical.companion.enabled=false;
  assert.ok(has('modeRatio')&&!has('partnerTune'));
  physical.companion.enabled=true;
  assert.ok(has('partnerTune'));
  const f=fields().find(f=>f.id==='contour.mainTune');
  assert.ok(f.note&&isLocked(f,[panelLock('Shaping')]));
  assert.ok(!matchFields(t,'detailed','notes').some(g=>g.id===f.id));
  physical.vibration.enabled=false;
  assert.ok(!has('modeRatio'));
  t.contour={lateRatio:21,mainTune:12};
  n.contour={lateRatio:4,mainTune:-27,midPulse:3.5,ringMotion:-100};
  const tr=parseProject(JSON.stringify(song)).tracks[0];
  assert.deepEqual(resolvedContour(tr.contour,tr.notes[0].contour),{lateRatio:25,mainTune:-15,midPulse:3.5,ringMotion:0});
});

test('sample and model paths can isolate moving all-pass filters from sidebands',()=>{
  for(const path of ['sample','model']) {
    function run(s){
      const voice=new ContourVoice(48000,45,s,undefined,70,undefined,path);
      return Float32Array.from({length:10800},(_,i)=>voice.process(.3*Math.sin(i*.4)+.04*Math.sin(i*.78)));
    }
    const dry=run({}),full=run({ringSpread:65});
    const ap=run({ringSpread:65,ringSidebands:0}),am=run({ringSpread:65,ringMotion:0});
    assert.deepEqual(full,run({ringSpread:65,ringMotion:100,ringSidebands:100}));
    assert.deepEqual(dry,run({ringSpread:65,ringMotion:0,ringSidebands:0}));
    assert.deepEqual(ap.slice(0,3072),dry.slice(0,3072));
    assert.deepEqual(am.slice(0,3072),full.slice(0,3072));
    for(const a of [ap,am]){assert.notDeepEqual(a,full);assert.notDeepEqual(a,dry);}
  }
});

test('moving phase trials require existing spread and respect note scope',()=>{
  const song=createProject(),t=song.tracks[0],n=makeNote(43,0,480,88);
  t.notes=[n];
  const has=scope=>matchFields(t,'deep',scope).some(f=>f.id==='contour.ringMotion');
  assert.equal(has('notes'),false);
  n.contour={ringSpread:32};
  assert.ok(has('notes')&&!has('instrument'));
  t.contour={ringSpread:60};
  n.contour={ringSpread:-60};
  assert.ok(!has('notes')&&has('instrument'));
  assert.ok(!matchFields(t,'deep','combined').some(f=>f.id==='contour.ringSidebands'));
});
