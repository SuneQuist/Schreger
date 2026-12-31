const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=name=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),name));
const {gm,createProject,PPQ}=load('core/project');
const {songSessions,changedSettings,songMeter,checkSong}=load('audio/song-context');

function setup(){
  const score=createProject(),track=score.tracks[0];
  score.bpm=120;
  track.instrument=gm(36,'Slap bass');
  track.autoPerformance={enabled:true,style:'funk',variation:20};
  track.notes=[{id:'low',key:31,start:0,velocity:110,duration:480},
    {id:'high',key:43,start:480,velocity:98,duration:480}];
  const q={mode:'pitch',key:43,velocity:98,selection:['high'],path:'current',start:0,seconds:.224,room:false};
  return {score,track,q};
}
test('test pitch and written note share velocity, while the song keeps its octave reply, blend, seed and full gate',()=>{
  const {score,track,q}=setup();
  const original=structuredClone(score);
  const c=songSessions(score,track,q);
  const {preview,selected,scheduled}=c.details;
  assert.equal(preview.technique,'SoundFont');
  assert.equal(preview.blend,0);
  assert.ok(Math.abs(preview.durationMs-q.seconds*790)<1);
  assert.equal(selected.technique,'Pop');
  assert.equal(selected.blend,65);
  assert.equal(selected.fret,0);
  assert.equal(selected.velocity,98);
  assert.equal(selected.durationMs,250);
  assert.deepEqual(changedSettings(selected,scheduled),[]);
  assert.ok(changedSettings(preview,scheduled).includes('gate'));
  assert.equal(c.selected.tracks[0].notes[0].performanceStart,480);
  assert.equal(c.selected.tracks[0].autoPerformance,undefined);
  assert.equal(c.phrase.tracks[0].autoPerformance.enabled,true);
  assert.equal(c.start,.25);
  assert.equal(c.seek,0);
  assert.deepEqual(score,original);
});
test('matches explicit held fingering and edits only the candidate track, even with another simultaneous note of the same pitch',()=>{
  const {score,track,q}=setup();
  const other={...track,id:'other',notes:track.notes.map(n=>({...n,velocity:72})),autoPerformance:undefined};
  score.tracks.unshift(other);
  const edited={...track,notes:track.notes.map(n=>n.id==='low'?n:{...n,articulation:'pick',
    fingering:{string:1},autoHold:true,velocity:82})};
  const c=songSessions(score,edited,{...q,mode:'notes'});
  assert.equal(c.details.scheduled.velocity,82);
  assert.equal(c.details.scheduled.technique,c.details.selected.technique);
  assert.notEqual(c.details.selected.technique,'Pop');
  assert.ok(c.details.selected.fret>0);
  assert.equal(c.details.selected.fret,c.details.scheduled.fret);
  assert.equal(c.phrase.tracks[0],other);
  assert.equal(c.phrase.tracks[1],edited);
  assert.equal(score.tracks[1],track);
  assert.equal(track.notes[1].velocity,98);
});
test('automatic note lookup is labelled, honours selections, and refuses absent or inaudible targets',()=>{
  const {score,track,q}=setup();
  track.notes.push({...track.notes[1],start:1920,id:'close',velocity:96});
  const inferred=songSessions(score,track,{...q,velocity:96,selection:[]});
  assert.equal(inferred.tick,1920);
  assert.ok(inferred.inferred);
  assert.equal(songSessions(score,track,{...q,velocity:96}).tick,480);
  assert.equal(songSessions(score,track,{...q,key:22,selection:[]}),undefined);
  assert.equal(songSessions(score,track,{...q,selection:['missing']}),undefined);
  assert.equal(songSessions(score,{...track,muted:true},q),undefined);
  track.sections=[];
  assert.equal(songSessions(score,track,q),undefined);
});
test('late repeated placements use the first arranged occurrence with a bounded warm-up',()=>{
  const {score,track,q}=setup();
  score.bars=20;
  track.sections=[40,24].map((beat,i)=>({id:'s'+i,start:beat*PPQ,sourceStart:0,duration:2*PPQ}));
  const c=songSessions(score,track,q);
  assert.equal(c.tick,24*PPQ+480);
  assert.equal(c.start,12.25);
  assert.equal(c.details.scheduled.scheduledSeconds,c.start);
  assert.equal(c.offset,2);
  assert.equal(c.seek,10.25);
  assert.ok(c.seconds<3);
  assert.equal(c.details.selected.technique,c.details.scheduled.technique);
});
function tone(rate,seconds,hz=220,offset=0){
  const first=Math.round(rate*offset);
  const left=Float32Array.from({length:Math.round(rate*seconds)},(_,i)=>
    i<first ? .3*Math.sin(i*2*Math.PI*1800/rate):.1*Math.sin((i-first)*2*Math.PI*hz/rate));
  return {rate,left,right:left};
}
test('song metrics crop out pre-roll at the render rate, while listening retains the preceding phrase',async()=>{
  for(const rate of [44100,48000]){
    const {score,track,q}=setup(),plan=songSessions(score,track,q);
    const meter=songMeter(tone(48000,q.seconds));
    const calls=[];
    const result=await checkSong(plan,q.seconds,meter,async(project,seconds,seek)=>{
      calls.push({project,seconds,seek});
      return tone(rate,seconds,220,project===plan.phrase?plan.offset:0);
    },new AbortController().signal);
    assert.deepEqual(calls,[{project:plan.selected,seconds:q.seconds,seek:0},
      {project:plan.phrase,seconds:plan.seconds,seek:plan.seek}]);
    assert.ok(result.songMeter.correlation>.99);
    assert.ok(result.songMeter.high<1);
    assert.deepEqual(result.songMeter,result.selectedMeter);
    assert.ok(result.phrase.clip.left.length>result.selected.clip.left.length);
    assert.equal(result.pre,.25);
    assert.ok(meter(tone(rate,q.seconds,2400)).balance>result.songMeter.balance);
  }
});
test('cancellation after the selection render suppresses the uncropped mix job',async()=>{
  const {score,track,q}=setup();
  const controller=new AbortController();
  const c=songSessions(score,track,q),signal=tone(48000,q.seconds);
  let calls=0;
  await assert.rejects(checkSong(c,q.seconds,songMeter(signal),async()=>{
    calls++;
    controller.abort();
    return signal;
  },controller.signal),{name:'AbortError'});
  assert.equal(calls,1);
});

const {matchPhrase,sharedAdjustment,phraseLevels,renderMatchPhrase,phrasePlayer}=load('audio/match-phrase');
test('note corrections remain private while preset, fingerprint, gesture and instrument changes need a phrase',()=>{
  const local={notes:new Map([['a',{tone:1}]]),prints:{local:new Map([['b',{}]])}};
  assert.equal(sharedAdjustment(local,false),false);
  assert(sharedAdjustment(local,true));
  for (const patch of [{preset:{}},{instrument:{tone:3}},{prints:{shared:{}}}])assert(sharedAdjustment({...local,...patch},false));
});
test('a shared match audition transposes the performed touch without copying individual edits or changing the song',()=>{
  const {score,track,q}=setup();
  const original=structuredClone(score);
  const updated={...track,contour:{air:2},notes:track.notes.map(n=>({...n,noteColour:{profile:'tone',offsets:{tone:1}}}))};
  const trial=matchPhrase(score,track,updated,{...q,mode:'notes'});
  assert.deepEqual(trial.keys,[41,42,43,44,45]);
  const a=trial.original.tracks[0],b=trial.adjusted.tracks[0];
  assert.deepEqual(a.notes,b.notes);
  assert(a.notes.every(n=>n.velocity===98&&n.articulation==='pop'&&!n.noteColour));
  assert.deepEqual(b.contour,{air:2});
  assert.equal(b.autoPerformance,undefined);
  assert.equal(trial.original.seed,trial.adjusted.seed);
  assert.equal(trial.original.seed,score.seed);
  assert.deepEqual(track,original.tracks[0]);
  for(const key of [0,127]){
    const {keys}=matchPhrase(score,track,updated,{...q,mode:'pitch',key});
    assert(keys.includes(key)&&keys.every(k=>k>=0&&k<=127)&&new Set(keys).size===5);
  }
});
function phraseTest(levels,rate=48000){
  const left=Float32Array.from({length:Math.round(rate*2.8)},(_,i)=>levels[Math.floor(i/(rate*.5))]??0);
  return {left,right:left.map(x=>x*.5),rate};
}
test('one stereo gain per take preserves relative attacks and sustain reversals across the complete phrase',async()=>{
  for(const rate of [44100,48000]){
    const {score,track,q}=setup();
    const p=matchPhrase(score,track,track,q),takes=[phraseTest([.1,.2,.4,.4,.2],rate),phraseTest([.2,.4,.8,.4,.8],rate)];
    const pair=await renderMatchPhrase(p,new AbortController().signal,async x=>x===p.original?takes[0]:takes[1]);
    const {rows,gains,reversals}=pair.summary;
    assert.equal(gains[0],1);assert(Math.abs(gains[1]-.5)<1e-10);
    assert(Math.abs(rows[1].attack[1]-rows[1].sustain[1])<1e-9);
    assert(Math.abs(rows[1].attack[0]-rows[1].attack[1])<1e-9);
    assert.deepEqual(reversals.map(r=>[r.stage,r.from,r.to,r.large]),[['attack',44,45,true],['early',44,45,true],['sustain',44,45,true]]);
    const node=phrasePlayer({
      createBuffer:(n,size,sr)=>{assert.equal(n,2);assert.equal(sr,rate);const ch=[new Float32Array(size),new Float32Array(size)];return{getChannelData:i=>ch[i]}},
      createBufferSource:()=>({connect(){}})
    },pair);
    for(const channel of [0,1]){
      const raw=node.buffer.getChannelData(channel),n=takes[0].left.length;
      assert.equal(raw.length,2*n+.25*rate);
      assert(raw.slice(n,-n).every(x=>!x));
      const b=raw.slice(-n);
      assert.equal(raw[rate],b[rate]);
      assert.equal(b[2*rate],2*raw[2*rate]);
    }
    const quiet=phraseTest([0,0,0],rate);
    assert.throws(()=>phraseLevels(p.keys,quiet,takes[0]),/silent/);
    assert.throws(()=>phraseLevels(p.keys,{...quiet,rate:22050},takes[0]),/clock/);
  }
});
test('cancellation discards a pending shared audition even when a renderer ignores its signal',async()=>{
  const {score,track,q}=setup(),p=matchPhrase(score,track,track,q);
  for(const n of [1,2]){
    let count=0;const stop=new AbortController();
    await assert.rejects(renderMatchPhrase(p,stop.signal,async()=>{
      if(++count===n)stop.abort();
      return phraseTest([.1,.2,.4,.4,.2]);
    }),{name:'AbortError'});
    assert.equal(count,n);
  }
});

test('shared settings report a reversal confined to 40–80 ms, preserving the silence guard',()=>{
  for(const rate of [44100,48000]){
    const a=phraseTest([.5,.25],rate),b=phraseTest([.5,.25],rate);
    const begin=Math.round(.54*rate),end=Math.round(.58*rate);
    for(const ch of ['left','right'])b[ch].fill(ch==='left'?1:.5,begin,end);
    const r=phraseLevels([44,45],a,b);
    assert.deepEqual(r.reversals.map(x=>[x.stage,x.from,x.to,x.large]),[['early',44,45,true]]);
    assert(Math.abs(r.reversals[0].before+6.0206)<.0001);
    assert(Math.abs(r.reversals[0].after-6.0206)<.0001);
    for(const ch of ['left','right'])a[ch].fill(0,begin,end);
    assert.equal(phraseLevels([44,45],a,b).reversals.length,0);
  }
});
