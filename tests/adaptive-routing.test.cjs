const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const load = id => require(path.join(process.env.STUDIO_TEST_BUILD || path.resolve('.test-build'), id));
const {liveInstrumentOutputs, initialInstrumentOutputs, instrumentRouteCounts, InstrumentRoutes, INSTRUMENT_OUTPUTS} = load('audio/instrument-routes');
const {makeTrack, makeNote, createProject, gm} = load('core/project');
const {buildPlan} = load('audio/plan');
const {cleanMix} = load('core/mix');

test('live capacity covers dry mix, current tracks, performance and an overdub', () => {
  assert.equal(liveInstrumentOutputs(1), 4);
  assert.equal(liveInstrumentOutputs(64), 67);
  assert.equal(liveInstrumentOutputs(65), 67);
  assert.equal(liveInstrumentOutputs(66), 67);
  assert.throws(() => liveInstrumentOutputs(67), /too many/i);
  assert.throws(() => liveInstrumentOutputs(-1));
  assert.throws(() => liveInstrumentOutputs(NaN));
  for (let owners = 1; owners <= 64; owners++) {
    for (let current = 4; current <= INSTRUMENT_OUTPUTS; current++) {
      const capacity = liveInstrumentOutputs(owners, current);
      assert.ok(capacity >= owners + 3 && capacity <= INSTRUMENT_OUTPUTS);
      assert.equal(liveInstrumentOutputs(owners, capacity), capacity);
    }
  }
  assert.equal(liveInstrumentOutputs(5, 9), 9, 'modest spare capacity avoids a reload');
  assert.equal(liveInstrumentOutputs(1, 67), 4, 'release a very large graph');
});

test('startup sizes each live bank for audible, nonempty tracks before the first Play', () => {
  const song = createProject();
  const sounding = () => ({...makeTrack(gm(0, 'Piano')), notes:[makeNote(60,0,480)]});
  song.tracks.push(sounding(), sounding(), sounding(), {...sounding(),muted:true},
    {...sounding(),sections:[]}, {...sounding(),notes:[makeNote(60,0,480,0)]},
    {...sounding(), instrument:{...gm(1,'Bright piano'),bankId:'alternate'}});
  assert.equal(initialInstrumentOutputs('generaluser',song), 6);
  assert.equal(initialInstrumentOutputs('alternate',song), 4);
  song.tracks[1].solo = true;
  assert.equal(initialInstrumentOutputs('generaluser',song), 4);
  song.tracks[1].solo = false;
  song.audioTracks = [{solo:true,muted:false}];
  assert.equal(initialInstrumentOutputs('generaluser',song), 4);
  assert.equal(initialInstrumentOutputs('generaluser'), 4);
});

test('plan counts use source tracks per bank, ignoring splits, overlap, silence and mute', () => {
  const song = createProject();
  const track = song.tracks[0];
  track.notes = [makeNote(60, 0, 480), makeNote(60, 240, 480)];
  track.variation = {mode:'velocity', threshold:72, fade:8, alternate:gm(1, 'Bright piano')};
  const bowed = makeTrack({...gm(40, 'Violin'), bankId:'imported'});
  bowed.notes.push(makeNote(69, 0, 480));
  song.tracks.push(bowed, makeTrack(gm(0, 'Empty')), {...bowed, id:'muted', muted:true});
  const {lanes} = buildPlan(song, true);
  assert.ok(lanes.length >= 5);
  assert.deepEqual([...instrumentRouteCounts(lanes)], [['generaluser', 1], ['imported', 1]]);
  const clones = lanes.map((lane, i) => ({...lane, track:{...lane.track,id:'section-' + i}}));
  assert.deepEqual(instrumentRouteCounts(clones), instrumentRouteCounts(lanes));
});

function fixture(outputs, monitor = false) {
  const messages = [], connections = new Set();
  const destination = {};
  const createGain = () => ({
    context, gain:{setTargetAtTime() {}}, connect(to) {return to;}, disconnect() {}
  });
  const context = {createGain, currentTime:0};
  const node = {
    context, numberOfOutputs:outputs, port:{postMessage(m){messages.push(m);}},
    connect(_, slot) {assert.ok(slot > 0 && slot < outputs && !connections.has(slot)); connections.add(slot);},
    disconnect(_, slot) {assert.ok(connections.delete(slot));}
  };
  return {routes:new InstrumentRoutes(node,destination,monitor), messages, connections};
}
const effects = {...cleanMix, noise:10};

test('mid-play effects share the same insert across channels and release only on last owner', () => {
  const {routes, messages, connections} = fixture(4);
  routes.assign(4,'a');
  routes.assign(6,'a');
  routes.assign(5,'b',effects);
  assert.deepEqual(routes.counts, {outputs:4, routes:2, channels:3, inserts:1});
  routes.set('a',effects);
  assert.deepEqual(messages.filter(m => m.type==='instrumentOutput').map(({channel,slot}) => [channel,slot]),
    [[5,1],[4,2],[6,2]]);
  routes.release(6);
  assert.equal(connections.size, 2);
  routes.assign(0,'live',effects);
  routes.release(4);
  routes.assign(8,'overdub',effects);
  assert.equal(messages.at(-1).slot, 2);
  assert.equal(messages.at(-1).channel, 8);
  routes.close();
  assert.equal(connections.size,0);
  assert.deepEqual(routes.counts, {outputs:4,routes:0,channels:0,inserts:0});
});

test('a live voice sharing its backing insert keeps playing after the room closes', () => {
  const {routes,connections} = fixture(4);
  const room = {};
  routes.assign(0,'violin',effects);
  const master = routes.inserts.get('violin').destination;
  assert.notEqual(room,master);
  routes.assign(1,'violin',effects,room);
  assert.equal(routes.inserts.get('violin').destination, room);
  routes.restoreLiveReturn();
  routes.release(1);
  assert.equal(routes.inserts.get('violin').destination, master);
  assert.equal(connections.size,1);
  routes.close();
  assert.equal(connections.size,0);
});

test('64 independent sends plus held and overdub returns on each bank can reuse numeric channel IDs', () => {
  const a = fixture(liveInstrumentOutputs(64)), b = fixture(liveInstrumentOutputs(64));
  for (const {routes,connections} of [a,b]) {
    for (let i=1;i<=64;i++) routes.assign(i, 'track-'+i, undefined, {});
    routes.assign(0,'live',effects);
    routes.assign(65,'overdub',effects);
    assert.deepEqual([...connections], Array.from({length:66},(_,i) => i+1));
  }
  a.routes.close();
  assert.equal(a.connections.size,0);
  assert.equal(b.connections.size,66);
  b.routes.close();
});

test('comparing state survives a replacement without sharing leases or mutable flags', () => {
  const before = fixture(4).routes, after = fixture(8).routes;
  before.compare('held',true);
  before.assign(0,'held',undefined);
  after.inheritComparisons(before);
  assert.ok(after.comparing.has('held'));
  assert.equal(after.counts.channels,0);
  after.compare('held',false);
  assert.ok(before.comparing.has('held'));
  before.close();
});
