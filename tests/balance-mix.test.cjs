const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=f=>require(path.join(process.env.STUDIO_TEST_BUILD,f));
const {gm,makeTrack,makeNote,PPQ,createProject,parseProject,patchId}=load('core/project');
const {balanceLevel,compareLevels,analyzeBalance,mixWindow}=load('audio/balance-analysis');
const {balanceProposal,applyBalance,readBalanceState,restoreBalance,holdReason}=load('core/balance-mix');
const {fitPreset,zoneTargets,presetGuard,candidatePresets,chosenPreset}=load('core/recommend-presets');

const make=(patch,key=69)=>({...makeTrack(patch),notes:[makeNote(key,0,PPQ,92)]});
const song=()=>({...createProject(),bpm:120,bars:8,tracks:[make(gm(40,'Violin')),make(gm(0,'Grand piano'),60),make(gm(33,'Finger Bass'),40)]});
const row=(t,role,lufs)=>({id:t.id,name:t.name,role,from:t.sound.volume,to:t.sound.volume,reason:'',locked:false,
  level:{lufs,peak:-10,side:0,presence:.3,bass:.2}});
const peak={lufs:-18,peak:-8,bass:.2,presence:.3,side:0};
const measure=(p,power=peak)=>balanceProposal([row(p.tracks[0],'melody',-31),
  row(p.tracks[1],'accompaniment',-19),row(p.tracks[2],'bass',-23)],p.tracks,power);
test('balance proposal uses measured role levels and protects mix intent, metadata and source events',()=>{
  const p=song();
  p.tracks[0].sound.pan=47;
  p.tracks[1].sound.reverb=30;
  p.tracks[2].automation=[{parameter:'pan',tick:0,value:-25,curve:'step'}];
  const saved=JSON.stringify(p);
  const rows=measure(p);
  const out=applyBalance(p,rows);
  assert.ok(rows[0].to>80&&rows[1].to<80);
  assert.ok(rows.every(r=>20*Math.log10(r.to/r.from)<=2.01&&20*Math.log10(r.to/r.from)>=-3.51));
  assert.equal(out.tracks[0].sound.pan,47);
  assert.equal(out.tracks[1].sound.reverb,30);
  assert.equal(out.tracks[2].automation,p.tracks[2].automation);
  assert.ok(out.tracks.every((t,i)=>t.notes===p.tracks[i].notes));
  assert.equal(saved,JSON.stringify(p));
  assert.deepEqual(restoreBalance(out),p);
  const loaded=parseProject(JSON.stringify(out));
  assert.deepEqual(restoreBalance(loaded),parseProject(saved));
  loaded.tracks[1].sound.volume=55;
  assert.equal(restoreBalance(loaded).tracks[1].sound.volume,55);
});
test('mix rejects extreme balance data, hot boosts, locked channels, custom faders, clips and automation',()=>{
  const p=song(),t=p.tracks[0];
  const managed={version:1,original:80,applied:86,role:'bass'};
  for(const entry of [{version:2},{role:'mix'},{original:0},{applied:201},{applied:160},{applied:NaN}])
    assert.equal(readBalanceState({...managed,...entry}),undefined);
  assert.ok(measure(p,{...peak,peak:-.1}).every(r=>r.to<=80));
  assert.equal(holdReason(t,{hold:new Set([t.id])}),'Locked');
  assert.equal(holdReason({...t,sections:[{sound:t.sound}]},{}),'Section mix');
  assert.equal(holdReason({...t,automation:[{parameter:'expression'}]},{}),'Written automation');
  assert.equal(holdReason({...t,sections:[{automation:[{parameter:'volume'}]}]},{}),'Written automation');
  assert.equal(holdReason({...t,mixEffects:{model:'tape',drive:60,blend:100}},{}),'Authored inserts');
  t.sound.volume=62;
  assert.equal(holdReason(t,{}),'Custom fader');
  assert.equal(holdReason(t,{includeCustom:new Set([t.id])}),'');
  assert.equal(applyBalance(p,[{...row(t,'melody',-32),to:160}]),p);
});
test('saved fader trims never accumulate outside the original bounds on repeated approvals',()=>{
  let p=song();
  for(let i=0;i<32;i++)p=applyBalance(p,measure(p));
  assert.ok(p.tracks[0].sound.volume<=100.72);
  assert.ok(p.tracks[1].sound.volume>53.45);
  assert.deepEqual(restoreBalance(p).tracks.map(t=>t.sound.volume),[80,80,80]);
});
test('stereo analysis estimates true peak and gated loudness while audition only attenuates',()=>{
  const wave=(freq,gain)=>Float32Array.from({length:48000},(_,i)=>gain*Math.sin(i*Math.PI*freq/24000));
  const take=(freq,gain)=>({left:wave(freq,gain),right:wave(freq,gain),rate:48000,rms:gain/Math.sqrt(2)});
  const a=take(1000,.4),b=take(1000,.1);
  const levels=[balanceLevel(a),balanceLevel(b)];
  const pair=compareLevels([a,b],levels);
  assert.ok(Math.abs(pair.gains[0]-.25)<.001);
  assert.equal(pair.gains[1],1);
  assert.ok(Math.abs(levels[0].peak-20*Math.log10(.4))<.02);
  assert.ok(levels[0].presence>levels[0].bass);
  assert.ok(balanceLevel(take(70,.25)).bass>.65);
  assert.equal(balanceLevel(take(1000,0)).lufs,-120);
});
test('mix analysis chooses occupied placements, uses the selected excerpt and cancels before rendering',async()=>{
  const p=song();
  for(const t of p.tracks)t.sections=[{id:'one',start:PPQ*20,duration:PPQ*2,sourceStart:0,name:'Later'}];
  const range=mixWindow(p,4,p.tracks[0],new Set([p.tracks[0].notes[0].id]));
  assert.ok(range.seek>5&&range.seek<10&&range.seek+4>10);
  const stop=new AbortController();stop.abort();
  let called=false;
  await assert.rejects(analyzeBalance(p,{renderProbe(){called=true;}},stop.signal),{name:'AbortError'});
  assert.equal(called,false);
  assert.throws(()=>mixWindow(p,4,p.tracks[0],new Set(['missing'])),/Place/);
});
test('preset shortlist excludes foreign families, synthetic layers, alternate articulations and protected approvals',()=>{
  const t=song().tracks[0];
  const others=['Violin','Pizzicato Violin','Grand Piano','Flute','Cello'].map(name=>({...gm(40,name),bankId:'a'.repeat(64)}));
  const shortlist=candidatePresets(t,[{id:'generaluser',name:'Default',presets:[t.instrument]},
    {id:'a'.repeat(64),name:'A',presets:others.slice(0,1)},
    {id:'b'.repeat(64),name:'B',presets:others.slice(1).map((v,i)=>({...v,bankId:String(i+1).repeat(64)}))}]);
  assert.equal(shortlist.length,2);
  assert.equal(shortlist[0].id,patchId(t.instrument));
  assert.ok(presetGuard({...t,variation:{}}));
  assert.ok(presetGuard({...t,reconstruction:{notes:[{}]}}));
  assert.ok(presetGuard({...t,intelligence:{decisions:[{choice:'keep'}]}}));
  assert.ok(presetGuard({...t,stringTiming:{}}));
  t.notes[0].protected=true;
  assert.throws(()=>chosenPreset(t,shortlist[1],{patch:shortlist[1].id,family:'bowed'}),/original preset/);
});
test('preset scoring ignores absolute gain and compares measured dynamics, coverage and resource use',()=>{
  const t=song().tracks[0],role='melody';
  const reg={key:69,firstKey:68,lastKey:70,low:1,high:127,velocity:92,level:-16,attackMs:20,voices:1,
    decayDb:-4,releaseDb:-23,repeat:.88,centroid:1400};
  const regions=[{...reg,velocity:52,level:-24},reg];
  const score=rows=>fitPreset(t,t.notes,role,{regions:rows,confidence:.85},PPQ);
  assert.equal(score(regions).score,score(regions.map(r=>({...r,level:r.level+8}))).score);
  assert.ok(score(regions).score>score(regions.map(r=>({...r,voices:12,level:-16}))).score);
  assert.equal(score(regions).coverage,1);
  assert.equal(score(regions.map(r=>({...r,firstKey:71,lastKey:74}))).coverage,0);
  assert.equal(zoneTargets(t.notes).points.length,1);
  const large=Array.from({length:128*127},(_,i)=>({key:i%128,velocity:1+Math.floor(i/128)}));
  assert.equal(zoneTargets(large).exact,false);
  assert.equal(zoneTargets(large).points.length,384);
});
