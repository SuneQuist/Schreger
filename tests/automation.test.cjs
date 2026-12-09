const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { readFileSync } = require('node:fs');
const { DOMParser } = require('@xmldom/xmldom');
global.DOMParser = DOMParser;

const build = process.env.STUDIO_TEST_BUILD || path.resolve('.test-build');
const {
  readAutomation, sortedPoints, valueAt, sampledAutomation, pitchFromWheel,
  wheelFromPitch, valueFromCC, ccFromValue, sliceAutomation, MAX_AUTOMATION_POINTS,
  baseValue, DEFAULT_VOLUME_CONTROL, exportMidiVolume
} = require(path.join(build, 'core/automation.js'));
const { createProject, makeNote, makeTrack, gm, parseProject, songTicks, PPQ } = require(path.join(build, 'core/project.js'));
const { TempoMap } = require(path.join(build, 'core/tempo.js'));
const { trackContentEnd, fitArrangement } = require(path.join(build, 'core/duration.js'));
const { buildPlan } = require(path.join(build, 'audio/plan.js'));
const { windowEvents, clipLoop, WindowCursor } = require(path.join(build, 'audio/transport.js'));
const { isolateTrack } = require(path.join(build, 'audio/track-monitor.js'));
const { exportMidi, variableLength } = require(path.join(build, 'export/midi.js'));
const { parseMidi } = require(path.join(build, 'core/import/midi.js'));
const { exportMusicXml } = require(path.join(build, 'export/musicxml.js'));
const { parseMusicXml } = require(path.join(build, 'core/import/musicxml.js'));
const { openImportedScore, importParts } = require(path.join(build, 'core/import/placement.js'));
const { MidiInputRouter } = require(path.join(build, 'ui/midi-input.js'));
const { heldVoice } = require(path.join(build, 'audio/performance.js'));
const { PerformanceCapture, quantizeTake, reviewProject, accompaniedReview, backingProject, overdubTake, mergeRecordedAutomation } = require(path.join(build, 'core/performance.js'));

const point = (parameter, tick, value, curve = 'step') => ({ parameter, tick, value, curve });
function fixture() {
  const project = createProject();
  project.bars = 4;
  project.bpm = 120;
  const track = makeTrack(gm(40, 'Violin'));
  track.notes = [makeNote(60, 0, PPQ * 3, 83)];
  project.tracks = [track];
  return { project, track };
}
function near(a, b, error = .01) { assert.ok(Math.abs(a - b) <= error, `${a} vs ${b}`); }
function midiFile(tracks, division = PPQ) {
  const chunks = tracks.map(events => {
    const data = [];
    let last = 0;
    for (const [tick, bytes] of events) {
      data.push(...variableLength(tick - last), ...bytes);
      last = tick;
    }
    data.push(0, 255, 47, 0);
    const size = Buffer.alloc(4); size.writeUInt32BE(data.length);
    return Buffer.concat([Buffer.from('MTrk'), size, Buffer.from(data)]);
  });
  const header = Buffer.from([77,84,104,100,0,0,0,6,0,1,0,tracks.length,division>>8,division&255]);
  return new Uint8Array(Buffer.concat([header,...chunks]));
}

test('automation validation rejects unknown parameters, nonfinite values, invalid ticks, duplicates and oversized data', () => {
  const good = point('pitch', 10, -3.25);
  assert.deepEqual(readAutomation([good], 100), [good]);
  for (const bad of [point('bogus',0,1),point('volume',100,1),point('volume',0,Infinity),point('pan',0,101),point('pitch',1,49),point('volume',1.5,50),point('volume',0,30,'spline')])
    assert.throws(() => readAutomation([bad],100));
  assert.throws(() => readAutomation([good,good],100), /Duplicate/);
  assert.throws(() => readAutomation(Array(MAX_AUTOMATION_POINTS+1).fill(good),100));
});

test('saved projects preserve sorted controller points and remain compatible with absent automation', () => {
  const { project, track } = fixture();
  assert.equal(parseProject(JSON.stringify(project)).tracks[0].automation, undefined);
  track.automation = [point('pitch', PPQ, 1.75), point('volume', 0, 42), point('expression', PPQ/2, 55,'linear')];
  assert.deepEqual(parseProject(JSON.stringify(project)).tracks[0].automation, sortedPoints(track.automation));
});

test('automation contributes to the occupied time range and arrangement fit', () => {
  const { project, track } = fixture();
  track.automation = [point('pan', songTicks(project) + 10, 25)];
  assert.equal(trackContentEnd(track), songTicks(project) + 11);
  assert.equal(fitArrangement(project).bars, project.bars + 1);
});

test('step and linear values are evaluated from base and preceding point', () => {
  const lane = [point('volume', PPQ, 20,'linear'), point('volume',2*PPQ,90)];
  assert.equal(valueAt(lane,80,0),80);
  assert.equal(valueAt(lane,80,PPQ/2),50);
  assert.equal(valueAt(lane,80,PPQ+1),20);
  assert.equal(valueAt(lane,80,2*PPQ),90);
});

test('linear automation creates bounded samples and exact imported steps remain unsmoothed', () => {
  const { project, track } = fixture();
  project.tempoChanges = [{tick: PPQ, bpm:60}];
  track.automation = [point('volume',2*PPQ,20,'linear'),point('pan',987,-30)];
  const samples = sampledAutomation(track,new TempoMap(project),songTicks(project));
  const volume = samples.filter(p=>p.parameter==='volume');
  assert.ok(volume.length>10 && volume.length<=257);
  assert.equal(volume[0].value,DEFAULT_VOLUME_CONTROL);
  assert.equal(volume.at(-1).value,20);
  assert.deepEqual(samples.filter(p=>p.parameter==='pan'),[point('pan',0,0),point('pan',987,-30)]);
});

test('automation uses the tempo map on every overlap and repetition lane before note-ons', () => {
  const { project, track } = fixture();
  track.notes.push(makeNote(60,PPQ/2,PPQ));
  track.sound.repetition.voices = 2;
  project.tempoChanges = [{tick:PPQ,bpm:60}];
  track.automation = [point('pitch',0,0),point('pitch',2*PPQ,4)];
  const plan=buildPlan(project);
  assert.equal(plan.lanes.length,4);
  const controls=plan.events.filter(e=>e.control);
  assert.equal(controls.length,8);
  assert.equal(controls.filter(e=>e.control.tick===2*PPQ).every(e=>e.time===1.5),true);
  assert.ok(plan.events.findIndex(e=>e.control&&e.lane===0)<plan.events.findIndex(e=>e.on&&e.lane===0));
});

test('seeking restores last controller values before held notes, looping resets the lane', () => {
  const { project, track }=fixture();
  track.automation=[point('volume',0,70),point('volume',PPQ,35),point('pitch',PPQ,2)];
  const plan=buildPlan(project);
  const window=windowEvents(plan.events,.75,1.3);
  const initial=window.filter(e=>e.time===0);
  assert.equal(initial.find(e=>e.control?.parameter==='volume').control.value,35);
  assert.equal(initial.find(e=>e.control?.parameter==='pitch').control.value,2);
  assert.equal(initial.at(-1).on,true);
  const first=windowEvents(plan.events,0,1.3);
  const cursor=new WindowCursor(first,first,{start:0,end:1.3,loopStart:0,loop:true});
  for(let i=0;i<first.length;i++)cursor.advance();
  assert.equal(cursor.peek().time,1.3);
  assert.equal(cursor.peek().item.control?.parameter,'pitch');
  assert.equal(clipLoop(plan,.6).events.filter(e=>e.control).every(e=>e.time<.6),true);
});

test('isolated instrument monitor retains automation but excludes other instruments', () => {
  const { project,track }=fixture();
  track.automation=[point('pitch',0,3)];
  const other=makeTrack(gm(0,'Piano'));
  other.notes=[makeNote(64,0,PPQ)];other.automation=[point('pitch',0,-2)];project.tracks.push(other);
  const isolated=isolateTrack(buildPlan(project),track.id);
  assert.equal(isolated.lanes.length,1);
  assert.equal(isolated.events.filter(e=>e.control).every(e=>e.control.value===3&&e.lane===0),true);
});

test('MIDI volume, pan, expression, modulation, effects and RPN bend sensitivity are interpreted', () => {
  const source=midiFile([[[0,[0xc0,40]],[0,[0xb0,7,64]],[0,[0xb0,10,64]],[0,[0xb0,91,32]],[0,[0xb0,101,0]],[0,[0xb0,100,0]],[0,[0xb0,6,12]],[0,[0x90,60,90]],[240,[0xb0,7,100]],[480,[0xe0,0,96]],[500,[0xb0,11,45]],[600,[0xb0,1,100]],[960,[0x80,60,0]]]]);
  const part=parseMidi(source).parts[0];
  assert.equal(part.sound.volume,100);
  near(part.automation.find(p=>p.parameter==='volume'&&p.tick===0).value,64*100/127);
  assert.equal(part.sound.pan,0);
  near(part.sound.reverb,32*100/127);
  near(part.automation.find(p=>p.parameter==='pitch').value,6);
  assert.equal(part.automation.find(p=>p.parameter==='pitch').tick,480);
  near(part.automation.find(p=>p.parameter==='expression').value,45*100/127);
  assert.equal(part.notes[0].duration,PPQ);
  assert.equal(part.notes[0].velocity,90);
});

test('format-1 controllers in a separate track follow port and channel, without leaking into other ports', () => {
  const source=midiFile([
    [[0,[255,33,1,0]],[0,[0xb0,101,0]],[0,[0xb0,100,0]],[0,[0xb0,6,12]],[240,[0xb0,7,20]],[480,[0xe0,0,96]]],
    [[0,[255,33,1,0]],[0,[0x90,60,100]],[960,[0x80,60,0]]],
    [[0,[255,33,1,1]],[0,[0x90,64,100]],[960,[0x80,64,0]]]
  ]);
  const parts=parseMidi(source).parts;
  near(parts[0].automation.find(p=>p.parameter==='pitch').value,6);
  assert.equal(parts[0].automation.some(p=>p.parameter==='volume'),true);
  assert.deepEqual(parts[1].automation,[]);
});

test('MIDI controller values round-trip at endpoints and center', () => {
  for(const raw of [0,1,32,63,64,65,100,127])
    for(const parameter of ['volume','pan','expression','modulation','tone','reverb','echo'])
      assert.equal(ccFromValue(parameter,valueFromCC(parameter,raw)),raw);
  for(const value of [-48,-12,-2,0,.5,2,12,48]) near(pitchFromWheel(wheelFromPitch(value),48),value,.007);
});

test('MIDI export preserves static sound values and dynamic controller changes', () => {
  const { project,track }=fixture();
  track.sound={...track.sound,volume:63,pan:-25,pitch:1.25,tone:62,reverb:15,echo:20};
  track.automation=[point('pitch',PPQ,5.25),point('volume',PPQ/2,40),point('expression',PPQ/4,66),point('modulation',2*PPQ,75),point('reverb',2*PPQ,80)];
  const part=parseMidi(exportMidi(project)).parts[0];
  assert.equal(part.sound.volume,100);near(part.sound.pan,-25,1);
  near(part.automation.find(p=>p.parameter==='volume'&&p.tick===0).value,exportMidiVolume(track.sound));
  near(part.automation.find(p=>p.parameter==='volume'&&p.tick===PPQ/2).value,exportMidiVolume(track.sound,40));
  near(part.automation.find(p=>p.parameter==='pitch'&&p.tick===PPQ).value,5.25);
  near(part.automation.find(p=>p.parameter==='pitch'&&p.tick===0).value,1.25);
  near(part.automation.find(p=>p.parameter==='modulation'&&p.tick===2*PPQ).value,75,.5);
  near(part.automation.find(p=>p.parameter==='expression'&&p.tick===PPQ/4).value,66,.5);
  assert.equal(part.notes[0].velocity,83);
});

test('muted MIDI exports never re-enable a muted part through volume automation', () => {
  const {project,track}=fixture();track.muted=true;track.automation=[point('volume',PPQ,100)];
  const part=parseMidi(exportMidi(project)).parts[0];
  assert.equal(part.sound.volume,100);
  assert.equal(part.automation.filter(p=>p.parameter==='volume').every(p=>p.value===0),true);
});

test('MusicXML preserves static volume/pan and timed sound changes through a round trip', () => {
  const { project, track }=fixture();
  track.sound={...track.sound,volume:63.5,pan:-40};
  track.automation=[point('volume',PPQ/2,30),point('pan',PPQ*2,55)];
  const result=parseMusicXml(exportMusicXml(project));
  const part=result.parts[0];
  assert.equal(part.sound.volume,100);near(part.sound.pan,-40);
  near(part.automation.find(p=>p.parameter==='volume'&&p.tick===PPQ/2).value,exportMidiVolume(track.sound,30));
  near(part.automation.find(p=>p.parameter==='pan'&&p.tick===2*PPQ).value,55);
  assert.equal(part.notes[0].key,60);
});

test('new imported tracks retain sound and shifted points, existing destinations retain their own controls', () => {
  const {project,track}=fixture();
  const part={name:'Imported',notes:[makeNote(65,0,PPQ)],duration:PPQ,percussion:false,program:40,sound:{volume:40,pan:20},automation:[point('pitch',240,2)]};
  const score={title:'Import',parts:[part],warnings:[],meter:[4,4],tempos:[],duration:PPQ};
  const assignment={part,instrument:track.instrument};
  const opened=openImportedScore(score,[assignment]).project.tracks[0];
  assert.equal(opened.sound.volume,40);assert.deepEqual(opened.automation,part.automation);
  const inserted=importParts(project,[assignment],2*PPQ).project.tracks[1];
  assert.equal(inserted.automation[0].tick,2*PPQ+240);
  const existing=importParts(project,[{...assignment,trackId:track.id}],2*PPQ).project.tracks[0];
  assert.equal(existing.sound.volume,80);assert.equal(existing.automation,undefined);
});

test('MIDI input sends pitch, sensitivity, modulation and expression; disconnect resets controllers', () => {
  const events=[];
  const router=new MidiInputRouter(()=>{},()=>{},(parameter,value)=>events.push([parameter,value]));
  for(const data of [[0xb0,101,0],[0xb0,100,0],[0xb0,6,12],[0xe0,0,96],[0xb0,1,127],[0xb0,11,64]])router.message('port',data);
  near(events[0][1],6);assert.deepEqual(events[1],['modulation',100]);near(events[2][1],64*100/127);
  router.clear('port');assert.deepEqual(events.slice(-6),[['pitch',0],['modulation',0],['expression',100],['pressure',0],['portamento',0],['softPedal',0]]);
});

test('held performance channels deliver controllers and ignore them after close', () => {
  const events=[];
  const voice=heldVoice(()=>0,()=>{},()=>{},()=>{},(p,v)=>events.push([p,v]));
  voice.control('pitch',2);voice.close();voice.control('pitch',4);
  assert.deepEqual(events,[['pitch',2]]);
});

test('capture follows the tempo map, ignores pre-start controls and keeps original automation timing through quantization', () => {
  const {project,track}=fixture();project.tempoChanges=[{tick:PPQ,bpm:60}];
  const capture=new PerformanceCapture(project,0,10);
  capture.control('pitch',9,9.9);capture.press('key',{key:60,velocity:90},10);
  capture.control('pitch',2,10.5);capture.control('expression',50,11);
  capture.release('key',11.5);
  const take=capture.finish(11.5);
  assert.deepEqual(take.automation,[point('pitch',PPQ,2),point('expression',PPQ+PPQ/2,50)]);
  assert.deepEqual(quantizeTake(take,PPQ,capture.limit).automation,take.automation);
  assert.deepEqual(reviewProject(project,track,take,0).tracks[0].automation,take.automation);
});

test('recording merge preserves existing points, restores the later value, and shifts backing automation', () => {
  const {project,track}=fixture();
  track.automation=[point('pitch',0,0),point('pitch',PPQ*3,3,'linear'),point('pitch',PPQ*4,4,'linear')];
  const take={notes:[makeNote(65,0,PPQ)],duration:PPQ,automation:[point('pitch',0,5),point('pitch',PPQ/2,8)]};
  const merged=mergeRecordedAutomation(track,take,PPQ,songTicks(project));
  near(valueAt(merged,0,PPQ-2),valueAt(track.automation,0,PPQ-2));
  assert.equal(valueAt(merged,0,PPQ),5);
  near(valueAt(merged,0,PPQ*2),2);
  near(valueAt(merged,0,PPQ*3),3);
  const sliced=sliceAutomation(track,PPQ,PPQ*2);
  near(sliced[0].value,1);near(sliced.at(-1).value,2,.002);
  const reviewed=accompaniedReview(project,project,track,take,PPQ);
  near(reviewed.tracks[0].automation[0].value,1);
  assert.deepEqual(backingProject(project,undefined,track,PPQ,take).tracks[0].automation,take.automation.map(p=>({...p,tick:p.tick+PPQ})));
  assert.deepEqual(overdubTake(take,{...take,automation:[point('pitch',0,9),point('modulation',200,70)]},track).automation,sortedPoints([...take.automation,point('modulation',200,70)]));
});

test('the TypeScript declaration-order fix and shared Soundboard wiring are present', () => {
  const source=readFileSync(path.resolve('src/components/TimelineOverview.svelte'),'utf8');
  assert.ok(source.indexOf('let left =')<source.indexOf('let firstBar ='));
  const board=readFileSync(path.resolve('src/components/Soundboard.svelte'),'utf8');
  assert.equal((board.match(/<SoundAnalyzer /g)||[]).length,1);
  assert.ok(board.includes('<AutomationPanel'));
  assert.ok(board.includes('class:inactive'));
});

test('smooth automation eases at both ends and is sampled using the same playback curve', () => {
  const { project, track } = fixture();
  track.sound.volume = 0;
  track.automation = [point('volume', 0, 0), point('volume', PPQ * 4, 100, 'smooth'), point('volume', PPQ * 5, 30)];
  assert.equal(valueAt(track.automation,0,PPQ),15.625);
  assert.equal(valueAt(track.automation,0,PPQ*2),50);
  assert.equal(valueAt(track.automation,0,PPQ*3),84.375);
  assert.equal(valueAt(track.automation,0,PPQ*4+1),100);
  assert.equal(valueAt(track.automation,0,PPQ*5),30);
  const sampled = sampledAutomation(track,new TempoMap(project),songTicks(project));
  assert.ok(sampled.length > 10 && sampled.length <= 258);
  for (const sample of sampled) {
    assert.equal(sample.curve,'step');
    assert.equal(sample.phase,undefined);
    near(sample.value,valueAt(track.automation,0,sample.tick),1e-8);
  }
  assert.deepEqual(parseProject(JSON.stringify(project)).tracks[0].automation,track.automation);
});

test('smooth curves keep their shape when cropped for backing and recording review', () => {
  const { track }=fixture();
  track.automation=[point('volume',PPQ*4,20,'smooth'),point('volume',PPQ*8,90,'smooth')];
  for(const [start,end] of [[PPQ,PPQ*3],[PPQ,PPQ*5],[PPQ*4,PPQ*7],[PPQ*3,PPQ*8+1]]) {
    const sliced=sliceAutomation(track,start,end);
    for(let tick=start;tick<end;tick+=31)
      near(valueAt(sliced,baseValue(track.sound,'volume'),tick-start),valueAt(track.automation,baseValue(track.sound,'volume'),tick),1e-8);
    assert.deepEqual(readAutomation(sliced,end-start),sliced);
  }
});

test('smooth recording insertion preserves automation outside the take', () => {
  const {project,track}=fixture();
  track.automation=[point('pitch',0,0),point('pitch',PPQ*4,8,'smooth')];
  const take={notes:[makeNote(65,0,PPQ)],duration:PPQ,automation:[point('pitch',0,5),point('pitch',PPQ/2,-2)]};
  const merged=mergeRecordedAutomation(track,take,PPQ,songTicks(project));
  assert.equal(valueAt(merged,0,PPQ),5);
  for(let tick=0;tick<PPQ;tick+=31)
    near(valueAt(merged,0,tick),valueAt(track.automation,0,tick),1e-8);
  for(let tick=PPQ*2;tick<PPQ*5;tick+=31)
    near(valueAt(merged,0,tick),valueAt(track.automation,0,tick),1e-8);
});

test('curve phase validation rejects invalid or non-smooth ranges', () => {
  const valid={...point('pitch',100,2,'smooth'),phase:[.25,.75]};
  assert.deepEqual(readAutomation([valid],200),[valid]);
  for(const phase of [[0,0],[-.1,1],[.5,.4],[0,2],[0,Infinity],[0],[0,.5,1],['0',1]])
    assert.throws(()=>readAutomation([{...valid,phase}],200),/phase/);
  assert.throws(()=>readAutomation([{...valid,curve:'step'}],200),/phase/);
});

test('group motion preserves intervals, curve types and unrelated points at both boundaries', () => {
  const { moveAutomationPoints }=require(path.join(build,'core/automation.js'));
  const lane=[point('volume',100,10),point('volume',250,30,'smooth'),point('volume',900,70)];
  const selected=new Set([100,250]);
  assert.deepEqual(moveAutomationPoints(lane,selected,-999,-100,1000),[point('volume',0,0),point('volume',150,20,'smooth')]);
  assert.deepEqual(moveAutomationPoints(lane,selected,999,100,1000),[point('volume',849,80),point('volume',999,100,'smooth')]);
  assert.equal(moveAutomationPoints(lane,selected,650,0,1000),null);
  assert.equal(lane[2].tick,900);
  assert.equal(moveAutomationPoints(lane,new Set(),10,10,1000),null);
});

test('MIDI compatibility details identify controllers and keep timing warnings separate', () => {
  const score = parseMidi(midiFile([[
    [0, [0xb0, 7, 100]], [0, [0xb0, 39, 5]], [0, [0xb0, 67, 127]],
    [0, [0xb0, 0, 8]], [0, [0xb0, 32, 0]],
    [0, [0xb0, 101, 0]], [0, [0xb0, 100, 1]], [0, [0xb0, 6, 64]],
    [0, [0xb0, 99, 2]], [0, [0xb0, 98, 3]], [0, [0xb0, 6, 64]],
    [0, [0x90, 60, 90]], [120, [0xb0, 67, 0]], [200, [0xb0, 121, 0]],
    [300, [0xb0, 123, 0]], [960, [0x80, 60, 0]]
  ]]));
  const details = score.compatibility;
  assert.ok(details.some(detail => detail.includes('CC 39 (volume fine/LSB)')));
  assert.ok(!details.some(detail => detail.includes('CC 67 (Soft Pedal)')));
  assert.ok(details.some(detail => detail.includes('Bank Select without a following Program Change')));
  assert.ok(!details.some(detail => detail.includes('CC 32 (Bank Select LSB)')));
  assert.ok(details.some(detail => detail.includes('RPN 0:1 (fine tuning) via CC 6')));
  assert.ok(details.some(detail => detail.includes('NRPN 2:3 via CC 6')));
  assert.ok(details.some(detail => detail.includes('CC 121 (Reset All Controllers)')));
  assert.ok(!score.warnings.some(warning => warning.includes('CC 123 (All Notes Off)')));
  assert.ok(!score.warnings.some(warning => warning.includes('Reset All Controllers')));
  assert.equal(score.parts[0].notes[0].duration, 300);
  assert.equal(score.parts[0].automation.find(point => point.parameter === 'pitch').value, 0);
});

test('supported MIDI controls and RPN bend sensitivity do not generate compatibility warnings', () => {
  const score = parseMidi(midiFile([[
    [0, [0xb0, 101, 0]], [0, [0xb0, 100, 0]], [0, [0xb0, 6, 12]],
    [0, [0xb0, 38, 50]], [0, [0xb0, 101, 127]], [0, [0xb0, 100, 127]],
    [0, [0x90, 60, 100]], [240, [0xe0, 0, 96]], [960, [0x80, 60, 0]]
  ]]));
  assert.equal(score.compatibility, undefined);
  assert.deepEqual(score.warnings, []);
  near(score.parts[0].automation.find(point => point.parameter === 'pitch').value, 6.25);
});

test('MIDI compatibility reporting distinguishes pressure and SysEx events', () => {
  const score = parseMidi(midiFile([[
    [0, [0xf0, 2, 0x7e, 0xf7]], [0, [0x90, 60, 90]],
    [100, [0xa0, 60, 32]], [200, [0xd0, 64]], [960, [0x80, 60, 0]]
  ]]));
  assert.ok(score.compatibility.some(detail => detail.includes('SysEx')));
  assert.ok(score.compatibility.some(detail => detail.includes('Polyphonic key pressure')));
  assert.ok(!score.compatibility.some(detail => detail.includes('Channel pressure')));
  assert.equal(score.parts[0].automation.find(point => point.parameter === 'pressure').tick, 200);
  assert.equal(score.parts[0].notes.length, 1);
});

test('many unsupported NRPNs produce a bounded compatibility inventory', () => {
  const events = [[0, [0x90, 60, 90]]];
  for (let index = 0; index < 100; index++) {
    events.push([index, [0xb0, 99, 0]], [index, [0xb0, 98, index]], [index, [0xb0, 6, 64]]);
  }
  events.push([PPQ, [0x80, 60, 0]]);
  const score = parseMidi(midiFile([events]));
  assert.equal(score.compatibility.length, 65);
  assert.equal(score.compatibility.at(-1), 'Additional compatibility details omitted.');
  assert.equal(score.parts[0].notes[0].duration, PPQ);
});

test('legacy projects receive neutral shaping settings without changing existing sound values', () => {
  const { project, track } = fixture();
  const { additionalSoundDefaults, baseValue } = require(path.join(build, 'core/automation.js'));
  for (const key of Object.keys(additionalSoundDefaults)) delete track.sound[key];
  track.sound.tone = 65;
  const restored = parseProject(JSON.stringify(project)).tracks[0].sound;
  for (const [key, value] of Object.entries(additionalSoundDefaults)) {
    assert.equal(restored[key], value);
    assert.equal(baseValue(track.sound, key), value);
  }
  assert.equal(restored.tone, 65);
  for (const [key, value] of [['attack', 101], ['chorus', -1], ['portamento', 42], ['softPedal', null]]) {
    track.sound[key] = value;
    assert.throws(() => parseProject(JSON.stringify(project)));
    delete track.sound[key];
  }
});

test('relative sound controllers have exact neutral CC64 and round-trip every 7-bit value', () => {
  const { parameterForCC, controlMessage } = require(path.join(build, 'core/automation.js'));
  for (const [parameter, cc] of [['resonance',71],['attack',73],['decay',75],['release',72]]) {
    assert.equal(parameterForCC(cc), parameter);
    assert.equal(ccFromValue(parameter,0),64);
    for (let raw=0; raw<128; raw++)
      assert.deepEqual(controlMessage(parameter,valueFromCC(parameter,raw)),[0xb0,cc,raw]);
  }
  for (let raw=0; raw<128; raw++) {
    assert.deepEqual(controlMessage('chorus',valueFromCC('chorus',raw)),[0xb0,93,raw]);
    assert.deepEqual(controlMessage('glide',valueFromCC('glide',raw)),[0xb0,5,raw]);
    assert.deepEqual(controlMessage('pressure',valueFromCC('pressure',raw)),[0xd0,raw]);
  }
});

test('switch automation is binary and step-only, never interpolated', () => {
  for (const parameter of ['portamento','softPedal']) {
    assert.equal(valueFromCC(parameter,63),0);
    assert.equal(valueFromCC(parameter,64),100);
    assert.equal(ccFromValue(parameter,100),127);
    assert.throws(() => readAutomation([point(parameter,20,50)],100));
    assert.throws(() => readAutomation([point(parameter,20,100,'smooth')],100));
    const lane=[point(parameter,20,100),point(parameter,30,0)];
    assert.deepEqual(readAutomation(lane,100),lane);
    assert.equal(valueAt(lane,0,19),0);
    assert.equal(valueAt(lane,0,29),100);
    assert.equal(valueAt(lane,0,30),0);
  }
});

test('new controller parameters preserve static values and automation through MIDI export and import', () => {
  const {project,track}=fixture();
  Object.assign(track.sound,{chorus:55,attack:-45,decay:35,release:70,resonance:30,glide:75,portamento:100,softPedal:100});
  track.automation=[point('chorus',PPQ,80),point('attack',PPQ/2,-20),point('release',PPQ*2,10),point('pressure',PPQ/2,40),point('portamento',PPQ*2,0),point('softPedal',PPQ,0)];
  const part=parseMidi(exportMidi(project)).parts[0];
  for (const key of ['chorus','attack','decay','release','resonance','glide','portamento','softPedal'])
    near(part.sound[key],track.sound[key],1);
  for (const expected of track.automation) {
    const actual=part.automation.find(p=>p.parameter===expected.parameter&&p.tick===expected.tick);
    assert.ok(actual,expected.parameter);near(actual.value,expected.value,1);
  }
  assert.deepEqual(parseProject(JSON.stringify(project)).tracks[0].sound,track.sound);
});

test('new automation restores controller state on every overlapping/repeated playback channel and monitor', () => {
  const {project,track}=fixture();
  track.notes.push(makeNote(60,PPQ/2,PPQ*3));track.sound.repetition.voices=2;
  track.automation=[point('chorus',0,42),point('attack',PPQ/4,25),point('portamento',PPQ/2,100),point('pressure',PPQ/2,60)];
  const plan=buildPlan(project);
  assert.equal(plan.lanes.length,4);
  const start=new TempoMap(project).secondsAt(PPQ);
  const seek=windowEvents(plan.events,start,start+1);
  for (const [index] of plan.lanes.entries())
    for (const expected of track.automation) {
      const restored=seek.find(e=>e.lane===index&&e.time===0&&e.control?.parameter===expected.parameter);
      assert.equal(restored.control.value,expected.value);
    }
  assert.deepEqual(isolateTrack(plan,track.id).events,plan.events);
});

test('format-1 bank/program events affect notes on another track, without leaking between ports', () => {
  const score=parseMidi(midiFile([
    [[0,[0xb0,0,8]],[0,[0xb0,32,3]],[0,[0xc0,40]],[PPQ,[0xb0,0,9]],[PPQ*2,[0xc0,41]]],
    [[0,[0x90,60,90]],[PPQ/2,[0x80,60,0]],[PPQ,[0x90,62,90]],[PPQ*1.5,[0x80,62,0]],[PPQ*2,[0x90,64,90]],[PPQ*3,[0x80,64,0]]],
    [[0,[255,33,1,1]],[0,[0xc0,42]],[0,[0x90,48,90]],[PPQ,[0x80,48,0]]]
  ]));
  assert.deepEqual(score.parts.map(p=>[p.bankMSB,p.bankLSB,p.program,p.notes.map(n=>n.key)]),[[8,3,40,[60,62]],[9,3,41,[64]],[0,0,42,[48]]]);
  assert.equal(score.compatibility,undefined);
});

test('bank addresses survive MIDI and MusicXML round trips and resolve to an exact catalog preset', () => {
  const { preferredInstrument }=require(path.join(build,'core/catalog.js'));
  const {project,track}=fixture();
  track.instrument={...gm(40,'Variation'),bankMSB:8,bankLSB:3};
  const gmPreset=gm(40,'Violin');
  for (const part of [parseMidi(exportMidi(project)).parts[0],parseMusicXml(exportMusicXml(project)).parts[0]]) {
    assert.deepEqual([part.bankMSB,part.bankLSB,part.program],[8,3,40]);
    assert.deepEqual(preferredInstrument(part,[gmPreset,track.instrument],gmPreset),track.instrument);
    assert.deepEqual(preferredInstrument(part,[gmPreset],gmPreset),gmPreset);
    assert.equal(preferredInstrument(part,[],gmPreset).bankMSB,8);
  }
});

test('shared-channel sustain and All Notes Off extend notes until pedal release across tracks', () => {
  const score=parseMidi(midiFile([
    [[0,[0xb0,64,127]],[PPQ,[0xb0,123,0]],[PPQ*2,[0xb0,64,0]]],
    [[0,[0x90,60,90]],[PPQ/2,[0x80,60,0]],[PPQ/2,[0x90,64,90]],[PPQ*3,[0x80,64,0]]],
    [[0,[255,33,1,1]],[0,[0x90,48,90]],[PPQ,[0x80,48,0]]]
  ]));
  assert.deepEqual(score.parts[0].notes.map(n=>[n.key,n.duration]),[[60,PPQ*2],[64,PPQ*1.5]]);
  assert.equal(score.parts[1].notes[0].duration,PPQ);
  assert.deepEqual(score.warnings,[]);
});

test('All Sound Off truncates both held and sustained notes without clearing bank selection', () => {
  const score=parseMidi(midiFile([[
    [0,[0xb0,0,8]],[0,[0xc0,40]],[0,[0xb0,64,127]],[0,[0x90,60,90]],
    [240,[0x80,60,0]],[240,[0x90,64,90]],[480,[0xb0,120,0]],
    [600,[0x90,67,90]],[720,[0x80,67,0]],[960,[0xb0,64,0]]
  ]]));
  assert.equal(score.parts[0].bankMSB,8);
  assert.deepEqual(score.parts[0].notes.map(n=>[n.key,n.duration]),[[60,480],[64,240],[67,360]]);
  assert.ok(score.compatibility.some(message=>message.includes('CC 120')&&message.includes('tails')));
});

test('Reset Controllers clears supported performance state and preserves mixer, filter and envelope settings', () => {
  const {resetPerformanceControls}=require(path.join(build,'core/automation.js'));
  const score=parseMidi(midiFile([[
    [0,[0xb0,0,8]],[0,[0xc0,40]],[0,[0xb0,7,90]],[0,[0xb0,93,90]],[0,[0xb0,73,30]],[0,[0xb0,5,90]],[0,[0xb0,65,127]],[0,[0xb0,67,127]],[0,[0xb0,64,127]],
    [0,[0x90,60,90]],[240,[0x80,60,0]],[300,[0xd0,100]],[480,[0xb0,121,0]],[600,[0x90,62,90]],[960,[0x80,62,0]]
  ]]));
  const part=score.parts[0];
  assert.equal(part.bankMSB,8);
  assert.deepEqual(part.notes.map(n=>n.duration),[480,360]);
  for (const [parameter,value] of resetPerformanceControls) {
    assert.equal(part.automation.find(p=>p.parameter===parameter&&p.tick===480).value,value);
  }
  for (const parameter of ['chorus','attack','glide']) assert.ok(!part.automation.some(p=>p.parameter===parameter));
  assert.deepEqual(part.automation.filter(p=>p.parameter==='volume'),[point('volume',0,90*100/127)]);
});

test('live MIDI records new controllers and two-byte pressure; All Notes Off respects sustain without resetting sound', () => {
  const events=[],controls=[];
  const router=new MidiInputRouter((id,key)=>events.push(['on',key]),id=>events.push(['off',id]),(p,v)=>controls.push([p,v]));
  for(const [cc,raw] of [[93,90],[71,64],[73,80],[72,10],[75,100],[5,70],[65,127],[67,127]])router.message('port',[0xb0,cc,raw]);
  router.message('port',[0xd0,100]);
  assert.deepEqual(controls.map(c=>c[0]),['chorus','resonance','attack','release','decay','glide','portamento','softPedal','pressure']);
  assert.equal(controls[1][1],0);
  router.message('port',[0xb0,64,127]);router.message('port',[0x90,60,90]);router.message('port',[0xb0,123,0]);
  assert.equal(events.length,1);assert.equal(controls.length,9);
  router.message('port',[0xb0,64,0]);assert.equal(events.length,2);
  router.message('port',[0x90,62,90]);router.message('port',[0xb0,121,0]);
  assert.equal(events.length,3);assert.equal(controls.length,15);
  router.message('port',[0x80,62,0]);assert.equal(events.length,4);
});

test('recorded shaping and pressure controllers remain in the take and merged native project', () => {
  const {project,track}=fixture();const capture=new PerformanceCapture(project,0,10);
  capture.press('note',{key:60,velocity:85},10);
  capture.control('chorus',55,10.25);capture.control('pressure',80,10.3);capture.control('portamento',70,10.4);
  capture.release('note',10.5);const take=capture.finish(10.5);
  assert.deepEqual(take.automation.map(p=>[p.parameter,p.value]),[['chorus',55],['pressure',80],['portamento',100]]);
  const merged=mergeRecordedAutomation(track,take,PPQ,songTicks(project));
  assert.equal(merged.find(p=>p.parameter==='chorus'&&p.value===55).tick,PPQ*1.5);
  track.automation=merged;assert.deepEqual(parseProject(JSON.stringify(project)).tracks[0].automation,merged);
});
