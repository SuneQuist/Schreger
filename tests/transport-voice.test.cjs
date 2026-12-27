const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');
const fs = require('node:fs');
const typescript = require('typescript');
const build = process.env.STUDIO_TEST_BUILD || path.resolve('.test-build');
const { moveTempo, tempoDestination, TempoMap } = require(path.join(build, 'core/tempo.js'));
const { voiceSlice, voiceTime, voiceWav, VoicePlayer } = require(path.join(build, 'audio/voice.js'));
const { quietNotices } = require(path.join(build, 'ui/notifications.js'));
const { createProject, songTicks, PPQ } = require(path.join(build, 'core/project.js'));

test('tempo moves cross other markers without changing their BPM, the opening tempo or score data', () => {
  const song = createProject();
  song.bpm = 120;
  song.tempoChanges = [{tick:PPQ,bpm:75.5},{tick:PPQ*2,bpm:90}];
  const moved = moveTempo(song, PPQ, PPQ*3);
  assert.deepEqual(moved.tempoChanges,[{tick:PPQ*2,bpm:90},{tick:PPQ*3,bpm:75.5}]);
  assert.equal(song.tempoChanges[0].tick, PPQ);
  assert.equal(moved.bpm,120);
  assert.equal(moved.tracks,song.tracks);
  assert.equal(new TempoMap(moved).secondsAt(PPQ*2),1);
  for (const tick of [0, -1, 0.1, PPQ, 2*PPQ, songTicks(song),NaN])
    assert.equal(moveTempo(song, PPQ, tick),song);
  assert.equal(moveTempo(song,0,3*PPQ),song);
  assert.equal(moveTempo(song,PPQ+1,3*PPQ),song);
});

test('tempo dragging snaps to sixteenths, supports individual ticks and stays inside the song', () => {
  assert.equal(tempoDestination(PPQ,133,240,3840),1200);
  assert.equal(tempoDestination(PPQ,133,1,3840),1093);
  assert.equal(tempoDestination(PPQ,5000,240,3840),3600);
  assert.equal(tempoDestination(PPQ,-5000,1,3840),1);
});

test('routine tips stay quiet, repeated errors cool down and storage warnings remain actionable', () => {
  const show = quietNotices();
  assert.equal(show('Copied','hint',1),false);
  assert.equal(show('Failed','error',100),true);
  assert.equal(show('Failed','error',9000),false);
  assert.equal(show('Autosave','storage',9100),true);
  assert.equal(show('Autosave','storage',9200),true);
  assert.equal(show('Failed','error',12100),true);
  assert.equal(show('Another failure','error',12101),true);
});

test('voice anchors follow tempo changes without stretching, including negative timing correction', () => {
  const project=createProject();
  project.bpm=120;
  const take={tick:PPQ*3,offsetMs:-125};
  assert.equal(voiceTime(project,take),1.375);
  project.tempoChanges=[{tick:PPQ,bpm:60}];
  assert.equal(voiceTime(project,take),2.375);
  assert.deepEqual(voiceSlice(-.125,2,0,3),{delay:0,offset:.125,duration:1.875});
  assert.deepEqual(voiceSlice(2,2,1,3),{delay:1,offset:0,duration:1});
  assert.equal(voiceSlice(2,2,0,2),null);
  assert.equal(voiceSlice(2,2,4,6),null);
});

test('voice playback starts mid-take, loops on the song clock and cancels all scheduled voices', () => {
  const song=createProject();
  const starts=[];
  let stops=0;
  const context={createGain:()=>({gain:{},connect(){},disconnect(){}}),
    createBufferSource:()=>({start(...args){ starts.push(args); },stop(){stops++;},connect(){},disconnect(){}})};
  const take={tick:0,buffer:{duration:6},offsetMs:0,volume:75};
  const player=new VoicePlayer(context,{},take,song,{loop:true,loopStart:1,start:1.5,end:3},5);
  player.pump(4.9,5.2);
  player.pump(5.1,5.3);
  player.pump(6.4,6.6);
  assert.deepEqual(starts,[[5,1.5,1.5],[6.5,1,2]]);
  player.stop();
  assert.equal(stops,2);
});

test('dry vocal download is mono PCM with correct rate and clipped signed samples', async () => {
  const wav=voiceWav({sampleRate:48000,getChannelData:()=>Float32Array.from([-2,-.5,0,.5,2])});
  const data=Buffer.from(await wav.arrayBuffer());
  assert.equal(wav.type,'audio/wav');
  assert.equal(data.readUInt16LE(22),1);
  assert.equal(data.readUInt32LE(24),48000);
  assert.equal(data.readUInt32LE(40),10);
  assert.deepEqual([0,1,2,3,4].map(i=>data.readInt16LE(44+2*i)),[-32768,-16384,0,16384,32767]);
});

test('voice worklet captures only the requested frames and never sends microphone audio to speakers', () => {
  const code=fs.readFileSync(path.join(__dirname,'../src/audio/voice-input.ts'),'utf8');
  const js=typescript.transpileModule(code,{ compilerOptions:{target:typescript.ScriptTarget.ES2022,
    module:typescript.ModuleKind.CommonJS} }).outputText;
  const packets=[];
  let Input;
  const env={exports:{},currentFrame:100,registerProcessor:(name,C)=>{Input=C;},
    AudioWorkletProcessor:class{port={postMessage:p=>packets.push(p)}}};
  vm.runInNewContext(js,env);
  const input=new Input();
  input.port.onmessage({data:{firstFrame:102,frames:3}});
  const out=new Float32Array(4);
  assert.equal(input.process([[Float32Array.from([1,1,.25,-.5])]],[[out]]),true);
  env.currentFrame=104;
  assert.equal(input.process([[Float32Array.from([.75,1,1,1])]],[[out]]),false);
  input.port.onmessage({data:{stop:true}});
  assert.equal(packets.length,2);
  assert.deepEqual([...packets[0].block],[.25,-.5,.75]);
  assert.equal(packets[0].peak,.75);
  assert.equal(packets[1].done,true);
  assert.deepEqual([...out],[0,0,0,0]);
});
