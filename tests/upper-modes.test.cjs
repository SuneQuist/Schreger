const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),id));
const {describeMotion}=load('audio/attack-motion');
const {describeRing,compareRing}=load('audio/ring-analysis');
const {modeProposals}=load('audio/mode-fit');

function profile(key,stretch=1,mids=false,modDepth=0,rate=48000){
  const hz=440*2**((key-69)/12),tone=(ratio,t)=>Math.cos(2*Math.PI*hz*ratio*t);
  const x=Float32Array.from({length:Math.round(rate*.224)},(_,i)=>{
    const t=i/rate;
    return .25*tone(1,t)+(mids?.1*tone(24,t):0)+
      .1*tone((48*stretch+modDepth*(t-.135)),t);
  });
  return describeRing(describeMotion({rate,left:x,right:x},{start:0,end:.224,notes:[{key}]}));
}

test('repeated high partials suggest bounded pitch-relative corrections, including a stretched mode',()=>{
  for(const [key,rate] of [[45,44100],[50,48000],[58,96000]]){
    const ref=profile(key,2**(20/1200),false,0,rate),before=profile(key,1,false,0,rate);
    const ringing=compareRing(ref,before);
    const {split,late}=modeProposals({ringing},key);
    assert.deepEqual(split.map(p=>p.modeRatio),[48,47]);
    assert.ok(split.every(p=>Math.abs(p.mainTune-20)<=1 && p.partnerTune===p.mainTune));
    assert.deepEqual(late.map(p=>p.lateRatio),[48,47]);
    assert.ok(late.every(p=>Math.abs(p.lateTune-20)<=1));
    const same=compareRing(ref,ref);
    assert.equal(same.find(r=>r.band==='high').error,0);
    assert.deepEqual(modeProposals({ringing:same},key),{split:[],late:[]});
  }
});

test('one-off or uncertain high peaks and matched mid-band progressions do not redirect the slots',()=>{
  const changed=mids=>compareRing(profile(45,1.016,mids),profile(45,1,mids));
  const high=changed(false).find(r=>r.band==='high');
  const none={split:[],late:[]};
  const propose=ringing=>modeProposals({ringing},45);
  assert.deepEqual(propose(changed(true)),none);
  assert.deepEqual(propose([{...high,windows:high.windows.slice(1,2)}]),none);
  for(const w of high.windows)w.a.peaks[0].confidence=.1;
  assert.deepEqual(propose([high]),none);
  assert.equal(profile(45,1,false,0,22050).high,undefined);
});

test('window-limited width is measured in Hz and wide lobes lose tuning confidence',()=>{
  const ref=profile(45);
  const tone=ref.high.frames.find(f=>f.startMs===80).peaks[0];
  const broad=profile(45,1,false,6).high.frames.find(f=>f.startMs===80).peaks[0];
  assert.ok(tone.bandwidthHz>=12&&tone.bandwidthHz<19);
  assert.ok(broad.bandwidthHz>tone.bandwidthHz*2);
  assert.ok(broad.confidence<tone.confidence);
  const trial=structuredClone(ref);
  trial.high.frames.forEach(f=>f.peaks[0].bandwidthHz*=2);
  assert.ok(compareRing(ref,trial).find(r=>r.band==='high').peakError>0);
});
