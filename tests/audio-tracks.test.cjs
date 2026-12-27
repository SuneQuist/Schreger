const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const load = name => require(path.join(process.env.STUDIO_TEST_BUILD || path.resolve('.test-build'), name+'.js'));
const {createProject, makeNote, parseProject, MEDIA, PPQ} = load('core/project');
const {clipEnd,makeAudioTrack,audibleAudio,splitAudio,editAudio,updateAudio} = load('core/audio-clips');
const {fitArrangement} = load('core/duration');
const {TempoMap} = load('core/tempo');
const {audioProjectBlob,unpackAudio,openProjectFile} = load('storage/audio-project');
const {buildPlan, listeningProject} = load('audio/plan');
const {VoicePlayer} = load('audio/voice');
const {exportMidi} = load('export/midi');
const {exportMusicXml} = load('export/musicxml');
const {importParts} = load('core/import/placement');
const {createBackup,restoreBackup} = load('core/recovery');

function fixture() {
  const song=createProject();
  song.bpm=120;
  song.tracks[0].notes=[makeNote(64,0,480,100)];
  const media={buffer:{duration:3,length:132300,numberOfChannels:2},blob:new Blob(['private original bytes'])};
  const track=makeAudioTrack(media,'Private take',0);
  song.audioTracks=[track];
  return {song,track,clip:track.clips[0],media};
}

test('clip trimming across a tempo boundary preserves the waveform and exact end time',()=>{
  const {song,track,clip}=fixture();
  song.tempoChanges=[{tick:PPQ*2,bpm:60}];
  const map=new TempoMap(song);
  assert.equal(clipEnd(map,clip),PPQ*4);
  const cut=editAudio(map,track,clip,'left',PPQ*3);
  assert.deepEqual([cut.offset,cut.length],[2,1]);
  assert.equal(clipEnd(map,cut),PPQ*4);
  assert.deepEqual(editAudio(map,{...track,clips:[cut]},cut,'left',-1),clip);
  const short=editAudio(map,track,clip,'right',2*PPQ);
  assert.equal(short.length,1);
  assert.deepEqual(editAudio(map,{...track,clips:[short]},short,'right',20*PPQ),clip);
  assert.equal(clip.length,3);
});

test('split clips share a single original, and individual edits never overwrite their neighbour',()=>{
  const {song,track,clip,media}=fixture();
  assert.equal(splitAudio(song,track,clip,0),track);
  const both=splitAudio(song,track,clip,PPQ*2);
  assert.equal(both[MEDIA],media);
  const [a,b]=both.clips;
  assert.notEqual(a.id,b.id);
  assert.equal(a.length,1);
  assert.equal(b.offset,1);
  assert.equal(b.length,2);
  const map=new TempoMap(song);
  assert.deepEqual(editAudio(map,both,a,'move',PPQ*3),a);
  assert.deepEqual(editAudio(map,both,b,'move',0),b);
  assert.equal(editAudio(map,both,b,'move',PPQ*3).offset,1);
  assert.equal(updateAudio(song,track.id,null).audioTracks,undefined);
});

test('arrangement length grows for imported audio and does not add a bar for floating-point noise',()=>{
  const {song,track,clip}=fixture();
  song.bars=1;
  clip.tick=PPQ*2;
  assert.equal(fitArrangement(song).bars,2);
  clip.tick+=1e-8;
  assert.equal(fitArrangement(song).bars,2);
  assert.equal(track.clips[0].offset,0);
});

test('mute, solo and Track / Ghosts affect audio and MIDI consistently without modifying the project',()=>{
  const {song,track}=fixture();
  assert.equal(audibleAudio(song).length,1);
  track.solo=true;
  assert.equal(buildPlan(song).events.length,0);
  for(const scope of ['track','ghosts']) {
    const preview=listeningProject(song,scope,song.tracks[0].id,new Set());
    assert.equal(audibleAudio(preview).length,0);
    assert.ok(buildPlan(preview).events.length>0);
  }
  track.muted=true;
  assert.ok(buildPlan(song).events.length>0);
  assert.deepEqual(audibleAudio(song),[]);
  track.muted=false; track.solo=false;
  song.tracks[0].solo=true;
  assert.equal(audibleAudio(song).length,0);
  assert.equal(song.audioTracks.length,1);
});

test('audio playback seeks inside a trimmed source and respects a gap before a later clip',()=>{
  const {song,track,media}=fixture();
  const starts=[];
  const context={createGain:()=>({gain:{},connect(){},disconnect(){}}),
    createBufferSource:()=>({start(...args){starts.push(args);},stop(){},connect(){},disconnect(){}})};
  const segments=[{tick:0,offset:.25,length:1},{tick:PPQ*4,offset:1.75,length:1}];
  const player=new VoicePlayer(context,{}, {buffer:media.buffer,volume:track.volume},song,
    {loop:false,loopStart:0,start:.5,end:2.5},1,segments);
  player.pump(.9,1.1);
  assert.deepEqual(starts,[[1,.75,.5],[2.5,1.75,.5]]);
  player.stop();
});

test('portable project includes original bytes once per lane after splits and rejects incomplete or extra bytes',async()=>{
  const {song,track,clip,media}=fixture();
  song.audioTracks=[splitAudio(song,track,clip,PPQ)];
  const file=audioProjectBlob(song);
  const {project,blobs}=await unpackAudio(file);
  assert.equal(blobs.length,1);
  assert.equal(await blobs[0].text(),await media.blob.text());
  assert.deepEqual(project.audioTracks[0].clips,song.audioTracks[0].clips);
  assert.equal(project.audioTracks[0][MEDIA],undefined);
  await assert.rejects(unpackAudio(file.slice(0,-1)));
  await assert.rejects(unpackAudio(new Blob([file,'x'])));
  await assert.rejects(unpackAudio(new Blob(['bad header'.repeat(10)])));
  await assert.rejects(openProjectFile(new File([JSON.stringify(song)],'forged.music.json')),/schreger/);
  assert.throws(()=>audioProjectBlob(project),/Missing audio/);
});

test('local recovery retains source keys while shared MIDI and XML omit all private audio data',()=>{
  const {song,track}=fixture();
  track.sourceId='a'.repeat(64);
  const backup=createBackup(song);
  assert.equal(restoreBackup(backup).audioTracks[0].sourceId,track.sourceId);
  assert.ok(!backup.data.includes('private original bytes'));
  for(const text of [Buffer.from(exportMidi(song,true)).toString(),exportMusicXml(song,true)]){
    for(const value of ['private original bytes',track.name,track.sourceId,track.id,'audioTracks'])
      assert.equal(text.includes(value),false);
  }
});

test('ordinary MIDI insertion preserves the original audio handle and invalid clip ranges are rejected',()=>{
  const {song,track,media}=fixture();
  const part={name:'Added',percussion:false,notes:[makeNote(69,0,480,88)],duration:480};
  const placed=importParts(song,[{instrument:song.tracks[0].instrument,part}],0);
  assert.equal(placed.project.audioTracks[0][MEDIA],media);
  for(const patch of [{length:7},{offset:-1},{tick:-12},{length:0},{id:track.id}]) {
    const broken=JSON.parse(JSON.stringify(song));
    Object.assign(broken.audioTracks[0].clips[0],patch);
    assert.throws(()=>parseProject(JSON.stringify(broken)));
  }
});
