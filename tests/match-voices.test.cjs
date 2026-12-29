const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=name=>require(path.join(process.env.STUDIO_TEST_BUILD || path.resolve('.test-build'),name));
const {createProject,makeNote,PPQ}=load('core/project');
const {BassModel}=load('audio/bass-model');
const {StruckModel}=load('audio/struck-model');
const {SustainedModel}=load('audio/sustained-model');
const {buildPlan}=load('audio/plan');
const {auditionSource}=load('audio/reference');
const {inspectStage}=load('audio/inspection-analysis');
const {matchFields}=load('audio/match-fields');
const {matchReference,applyMatch}=load('audio/match-reference');

const rate=44100,seconds=.224,frames=Math.round(rate*seconds);
const cc=new Int16Array(128);
cc[7]=12800; cc[10]=8192; cc[11]=16256; cc[74]=8192;
const channel={midiControllers:cc,systemParameters:{gain:1,isMuted:false,fineTune:0},
  midiParameters:{pitchWheel:8192,pitchWheelRange:48,pressure:0}};
function instrument(family) {
  const song=createProject();
  song.seed=12345;
  const t=auditionSource({...song.tracks[0],id:'probe',modelling:{override:family}},'model');
  if(t.articulation)t.articulation.variation=0;
  return {...song,tracks:[t]};
}
function strike(song,key,velocity,articulation) {
  const note={...makeNote(key,0,PPQ,velocity),id:'isolated',articulation};
  return {...song,tracks:[{...song.tracks[0],notes:[note]}]};
}
// Direct voice bus. No SoundFont, inserts, master processing or phrase history.
function render(song,block=128) {
  const e=buildPlan(song).events.find(e=>e.on && !e.companion);
  const Model=e.stroke.struck ? StruckModel : e.stroke.sustained ? SustainedModel : BassModel;
  const model=new Model(rate),left=new Float32Array(frames),right=new Float32Array(frames);
  const slots=new Map(),output=[[left,right]];
  model.press(0,e.key,e.velocity,e.stroke,e.touch);
  for(let i=0;i<frames;i+=block) model.render([channel],1,slots,output,i,Math.min(block,frames-i));
  assert.ok(left.every(Number.isFinite) && right.every(Number.isFinite));
  return {left,right,rate,impacts:model.voices[0]?.contact?.impacts??0};
}
function level(clip,a,b) {
  const x=clip.left.subarray(Math.round(a*rate/1000),Math.round(b*rate/1000));
  return 10*Math.log10(x.reduce((s,v)=>s+v*v,0)/x.length);
}
function highShare(clip,key) {
  const audio={numberOfChannels:2,length:frames,sampleRate:rate,getChannelData:i=>i?clip.right:clip.left};
  const r=inspectStage({name:'Voice',audio,onsetMs:0},{pitchHz:440*2**((key-69)/12),lowHz:5000,highHz:20000});
  return r.highShare;
}
const mean=list=>list.reduce((a,b)=>a+b,0)/list.length;

// A synthetic target isolates one known change. This tests that a shared
// correction transfers without fitting any of the held-out strikes.
test('Deep learns a shared model sustain trim and preserves independent attacks across voices',async t=>{
  for(const [family,key,other,kind] of [['bass',43,33,'pop'],['piano',60,71],['brass',57,65]]) {
    const source=instrument(family);
    const session=strike(source,key,98,kind);
    const [track]=session.tracks;
    const target=4.5;
    const before=render(session);
    const reference=render({...session,tracks:[{...track,contour:{modelSustain:target}}]});
    const locked=matchFields(track,'deep','instrument',true).map(f=>f.id).filter(id=>id!=='contour.modelSustain');
    const result=await matchReference({session,seconds,before,reference,scope:'instrument',depth:'deep',modelOnly:true,
      locked,signal:new AbortController().signal,render:async s=>render(s)});
    assert.ok(result.error<result.initialError,family);
    const matched=applyMatch(track,result.patch);
    assert.deepEqual(Object.keys(matched.contour),['modelSustain']);
    const hold=strike(source,other,76,kind?'slap':undefined);
    const dry=render(hold),wet=render(strike({...session,tracks:[matched]},other,76,kind?'slap':undefined));
    const change=level(wet,80,180)-level(dry,80,180);
    assert.ok(Math.abs(change-target)<target,family);
    assert.equal(wet.impacts,dry.impacts);
    assert.deepEqual(wet.left.subarray(0,rate*.04),dry.left.subarray(0,rate*.04));
    t.diagnostic(family+' shared trim, target +4.5 dB, held-out 80–180 ms change '+change.toFixed(2)+' dB');
  }
});

test('open and fretted bass calibration keeps velocity and articulation sensitivity with layer trims',t=>{
  const source=instrument('bass');
  source.tracks[0].contour={modelAttack:-1.5,modelSustain:2};
  const rows=[];
  // E1, A1, D2, G2, then a fretted B2. Every case starts in silence.
  for(const key of [28,33,38,43,47]) for(const kind of ['finger','slap','pop']) {
    for(const velocity of [42,98,124]) {
      const song=strike(source,key,velocity,kind);
      const clip=render(song);
      if(key===43 && velocity===98) assert.deepEqual(clip,render(song,73));
      const attack=level(clip,0,40),sustain=level(clip,80,180),high=highShare(clip,key);
      assert.ok([attack,sustain,high].every(Number.isFinite));
      rows.push({key,kind,velocity,attack,sustain,high,impacts:clip.impacts});
    }
  }
  for(const kind of ['finger','slap','pop']) {
    const stats=[42,98,124].map(v=>{
      const group=rows.filter(x=>x.kind===kind && x.velocity===v);
      return {hits:group.reduce((sum,x)=>sum+x.impacts,0),db:mean(group.map(x=>x.attack)),pct:100*mean(group.map(x=>x.high))};
    });
    const [soft,,hard]=stats;
    assert.ok(hard.db>soft.db,kind);
    if(kind!=='finger') assert.ok(hard.hits>soft.hits,kind);
    t.diagnostic(kind+' at 42/98/124, total contacts, mean attack dBFS, mean 1–20 kHz power % over five keys '+
      stats.map(r=>[r.hits,r.db.toFixed(2),r.pct.toFixed(2)].join(', ')).join(' | '));
  }
});
