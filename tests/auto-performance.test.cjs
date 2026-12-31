const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const load = name => require(path.join(process.env.STUDIO_TEST_BUILD || path.resolve('.test-build'), name));
const { interpretBass, applyAutoPerformance, createBassInterpreter, changedRun } = load('core/auto-performance');
const { gm, createProject, parseProject } = load('core/project');
const { quickActions, readActions, DEFAULT_ARTICULATION } = load('core/articulation');
const { buildPlan } = load('audio/plan');
const { auditionProject } = load('audio/reference');

function fixture(rows, style = 'funk') {
  const song = createProject(), track = song.tracks[0];
  track.instrument = gm(33,'Electric bass');
  track.autoPerformance = { enabled:true, style, variation:20 };
  track.notes = rows.map(([key,start,velocity=90,duration=480,extra],i) =>
    ({id:'n'+i,key,start,velocity,duration,...extra}));
  const read = () => interpretBass(track,song);
  const kinds = () => [...read().values()].map(d => d.articulation);
  return {song,track,read,kinds};
}
function gestures(song) {
  return buildPlan(song).events.filter(e => e.on && !e.companion).map(e => e.stroke);
}

test('adding or moving an upper reply can change the preceding bass gesture',()=>{
  const {song,track,kinds,read} = fixture([[31,0,110]]);
  assert.deepEqual(kinds(),['finger']);
  track.notes.push({id:'reply',key:43,start:480,velocity:99,duration:210});
  assert.deepEqual(kinds(),['slap','pop']);
  const pair = [...read().values()];
  assert.notEqual(pair[0].fingering.string,pair[1].fingering.string);
  assert.ok(pair.every(d => d.confidence > 0 && d.confidence <= 1 && d.reason));
  track.notes[1].start = 1680;
  assert.deepEqual(kinds(),['finger','finger']);
  track.notes[1].start = 480;
  track.autoPerformance.style = 'finger';
  assert.deepEqual(kinds(),['finger','finger']);
  track.autoPerformance.style = 'funk';
  song.bpm = 40;
  assert.deepEqual(kinds(),['finger','finger']);
  song.bpm = 120;
  track.notes[0].velocity = 65;
  assert.deepEqual(kinds(),['finger','finger']);
  track.notes[0].velocity = 110;
  track.instrument.tuning = [30];
  assert.ok(!kinds().includes('pop'));
});

test('manual gestures, locks, unplayable and silent notes stay exactly as written',()=>{
  const {song,track,read} = fixture([
    [34,0,100,240,{protected:true}], [36,240,90,240,{autoHold:true}],
    [30,480,100,240,{articulation:'normal'}], [42,720,95,240,{articulation:'pick'}],
    [31,960,90,240,{actions:quickActions('tap')}], [9,1200], [36,1680,0],
    [35,2160,85,480,{fingering:{string:3},contour:{sampleAttack:1}}]
  ]);
  assert.deepEqual([...read().keys()],['n7']);
  const original = structuredClone(song);
  const d = read();
  const result = applyAutoPerformance(track,d);
  assert.deepEqual(song,original);
  assert.deepEqual(result.notes.slice(0,7),track.notes.slice(0,7));
  assert.equal(result.notes[7].fingering.string,3);
  assert.deepEqual(result.notes[7].contour,track.notes[7].contour);
  track.notes[7].autoHold = true;
  assert.equal(applyAutoPerformance(track,d),track);
});

test('auto interpretation stays off for old scores, bypassed voices and other families',()=>{
  const {track,read} = fixture([[31,0,110],[43,480,105]]);
  const settings = track.autoPerformance;
  delete track.autoPerformance;
  assert.equal(read().size,0);
  track.autoPerformance = {...settings,enabled:false};
  assert.equal(read().size,0);
  track.autoPerformance = settings;
  track.articulation = {...DEFAULT_ARTICULATION,blend:0};
  assert.equal(read().size,0);
  track.articulation = {...DEFAULT_ARTICULATION,enabled:false};
  assert.equal(read().size,0);
  delete track.articulation;
  for (const p of [gm(0,'Piano'),gm(25,'Acoustic guitar'),gm(33,'Bass drum',true)]) {
    track.instrument = p;
    assert.equal(read().size,0);
  }
  track.instrument = {...gm(40,'Custom'), bankId:'a'.repeat(64),tuning:[45,40,35,30]};
  assert.deepEqual([...read().values()].map(d=>d.articulation),['slap','pop']);
});

test('hammer, pull and slide require real hand positions, direction and timing',()=>{
  for (const [from,to,kind] of [[37,40,'hammer'],[43,41,'pull'],[36,42,'slide']]) {
    const {song,track,read} = fixture([[from,0,93],[to,480,75]],'finger');
    const [a,b] = gestures(song);
    assert.equal(b.kind,kind);
    assert.equal(b.from,from);
    assert.equal(a.stringId,b.stringId);
    assert.equal(b.open+b.fret,to);
    if (kind==='slide') assert.ok(a.fret>0 && b.fret>0);
    for (const id of ['n0','n1']) {
      const kept = applyAutoPerformance(track,read(),new Set([id]));
      assert.deepEqual(gestures({...song,tracks:[kept]}),[a,b]);
    }
    track.notes[0].duration = 320;
    assert.equal(read().get('n1').articulation,'finger');
  }
  const {track,kinds,song} = fixture([[38,0,94,480,{fingering:{string:1}}],
    [40,480,78,480,{fingering:{string:2}}]],'finger');
  assert.deepEqual(kinds(),['finger','finger']);
  delete track.notes[1].fingering;
  track.notes[0].duration = 440;
  assert.deepEqual(kinds(),['finger','hammer']);
  song.tempoChanges = [{tick:420,bpm:45}];
  assert.deepEqual(kinds(),['finger','finger']);
});

test('written legato and protected sustains retain room on their own strings',()=>{
  const {song,read} = fixture([[43,0,85],[41,480,80,480,{actions:{
    ...quickActions('finger'),expression:{legato:true}}}]],'finger');
  assert.equal(read().get('n0').fingering,undefined);
  const [a,b]=gestures(song);
  assert.equal(a.stringId,b.stringId);
  assert.equal(b.from,43);
  const held = fixture([[35,0,90,496,{protected:true,articulation:'finger',fingering:{string:2}}],
    [35,480,93,240]],'finger');
  const [p,q]=gestures(held.song);
  assert.notEqual(p.stringId,q.stringId);
  assert.equal(held.read().get('n1').fingering,undefined);
});

test('a quiet in-phrase touch, detached pluck and gradual lift have distinct actions',()=>{
  const {track,read} = fixture([[31,0,106,210],[31,240,39,110],[31,480,103,200],
    [35,720,78,100],[35,960,90,1440]]);
  const choices = read();
  assert.equal(choices.get('n1').articulation,'dead');
  assert.equal(choices.get('n3').articulation,'palmMute');
  const end = choices.get('n4').actions;
  assert.equal(end.expression.release,'gradual');
  assert.deepEqual(readActions(end),end);
  track.notes[4].duration = 240;
  assert.equal(read().get('n4').actions?.expression?.release,undefined);
  assert.deepEqual(fixture([[31,240,39,110]]).kinds(),['finger']);
});

test('chords and a written let-ring defer occupied strings to the real layout',()=>{
  const {read,song} = fixture([[35,0,90,480,{articulation:'finger',fingering:{string:2},
    actions:{...quickActions('finger'),expression:{release:'ring'}}}],
    [35,480,93,240], [31,960,120], [43,960,94]]);
  for (const d of read().values()) {
    assert.equal(d.articulation,'finger');
    assert.equal(d.fingering,undefined);
  }
  const [a,b] = gestures(song);
  assert.notEqual(a.stringId,b.stringId);
  assert.deepEqual(fixture([[31,0,110],[43,0,100]]).kinds(),['finger','finger']);
});

test('seeded repeated contact replays consistently without humanizing the score',()=>{
  const {song,track,read} = fixture(Array.from({length:12},(_,i)=>[34,i*240,84,225]),'finger');
  const original = structuredClone(track.notes);
  track.autoPerformance.variation = 100;
  const first = read();
  assert.deepEqual(read(),first);
  const contact = [...first.values()].map(d=>readActions(d.actions).expression.pressure);
  assert.ok(contact.every((p,i)=> i%2 ? p>12 : p<=12));
  song.seed++;
  assert.notDeepEqual(read(),first);
  track.autoPerformance.variation=0;
  const fixed = read();
  song.seed++;
  assert.deepEqual(read(),fixed);
  const played = applyAutoPerformance(track,fixed);
  const coordinates = rows=>rows.map(({id,start,key,duration,velocity})=>[id,start,key,duration,velocity]);
  assert.deepEqual(coordinates(played.notes),coordinates(original));
  assert.deepEqual(track.notes,original);
  played.notes[0].actions.expression.pressure=100;
  assert.notEqual(fixed.get('n0').actions.expression.pressure,100);
});

test('preview, selected apply, bake, project reload and a cropped reply preserve intent',()=>{
  const {song,track,read} = fixture([[31,0,110],[43,480,94]]);
  const original = structuredClone(song);
  const preview = gestures(song);
  const excerpt = auditionProject(song,track,{mode:'notes',selection:['n1'],path:'current',seconds:.224,room:false,master:false});
  assert.equal(gestures(excerpt)[0].kind,'pop');
  const held = applyAutoPerformance(track,read(),new Set(['n0']));
  assert.equal(held.notes[0].articulation,'slap');
  assert.equal(held.notes[1].articulation,undefined);
  assert.deepEqual(gestures({...song,tracks:[held]}),preview);
  const baked = applyAutoPerformance(track,read());
  baked.autoPerformance = {...baked.autoPerformance,enabled:false};
  assert.deepEqual(gestures({...song,tracks:[baked]}),preview);
  assert.deepEqual(gestures(parseProject(JSON.stringify(song))),preview);
  assert.deepEqual(song,original);
  track.autoPerformance.enabled=false;
  assert.deepEqual(gestures(song),[undefined,undefined]);
});

test('only changed local contexts are reinterpreted, including mutable edits and phrase moves',()=>{
  const {track,song,read} = fixture(Array.from({length:20000},(_,i)=>[38,i*240,84,210]),'finger');
  const cache=createBassInterpreter();
  const first=cache.interpret(track,song);
  assert.equal(first.size,20000);
  assert.equal(cache.stats().evaluated,20000);
  cache.interpret({...track,notes:track.notes.slice().reverse()},song);
  assert.equal(cache.stats().evaluated,0);
  track.notes[9999].velocity=90;
  const next=cache.interpret(track,song);
  assert.equal(cache.stats().evaluated,3);
  assert.equal(next.get('n3'),first.get('n3'));
  track.notes[240].start=0;
  track.notes[241].fingering={string:3};
  track.notes[242].autoHold=true;
  const moved=cache.interpret(track,song);
  assert.ok(cache.stats().evaluated<20);
  assert.deepEqual(moved,read());
  track.instrument.tuning=[44,39,34,29];
  cache.interpret(track,song);
  assert.equal(cache.stats().evaluated,20000);
});

test('funk uses dynamics on subdivisions but leaves a level MIDI run and isolated highs alone',()=>{
  const {track,song,kinds}=fixture([[32,0,85,224],[32,240,97,225],[32,480,78,225],[32,720,95,230]]);
  assert.equal(kinds()[1],'slap');
  assert.equal(kinds()[3],'slap');
  assert.equal(gestures(song)[1].kind,'slap');
  for(const n of track.notes)n.velocity=100;
  assert.deepEqual(kinds(),Array(4).fill('finger'));
  track.notes[1].notation={articulation:'accent'};
  assert.equal(kinds()[1],'slap');
  track.autoPerformance.style='finger';
  assert.deepEqual(kinds(),Array(4).fill('finger'));
  assert.deepEqual(fixture([[53,0,125,216],[53,240,102,220]]).kinds(),['finger','finger']);
});

test('open-string slurs can span more than four frets and carry a harder hammer in alternate tunings',()=>{
  for(const low of [23,26,30,34]){
    const {song,track,read}=fixture([[low,0,66,280],[low+6,240,98,365],[low,480,93,260]]);
    track.instrument.tuning=[low+15,low+10,low+5,low];
    const [a,b,c]=gestures(song);
    assert.deepEqual([a.kind,b.kind,c.kind],['slap','hammer','pull']);
    assert.equal(b.from,low);
    assert.equal(c.from,low+6);
    assert.equal(a.stringId,b.stringId);
    assert.equal(b.stringId,c.stringId);
    assert.equal(a.fret,0);
    assert.equal(c.fret,0);
    track.notes[1].fingering={string:2};
    assert.notEqual(read().get('n1').articulation,'hammer');
    assert.notEqual(read().get('n2').articulation,'pull');
  }
});

test('connected motion respects a renewed accent, written voices, long overlaps and staccato',()=>{
  const {track,song,kinds}=fixture([[32,0,81,390],[34,240,103,240]],'finger');
  assert.deepEqual(kinds(),['finger','hammer']);
  assert.equal(gestures(song)[1].from,32);
  track.notes[0].duration=1152;
  assert.deepEqual(kinds(),['finger','finger']);
  track.notes[0].duration=390;
  track.notes[0].notation={voice:1};
  track.notes[1].notation={voice:2};
  assert.deepEqual(kinds(),['finger','finger']);
  assert.notEqual(gestures(song)[0].stringId,gestures(song)[1].stringId);
  track.notes[1].notation={voice:1,articulation:'accent'};
  assert.deepEqual(kinds(),['finger','finger']);
  track.notes[1].notation={voice:1};
  track.notes[0].notation.articulation='staccato';
  assert.deepEqual(kinds(),['finger','finger']);
});

test('a linked source stops reserving its string, but a real voicing still occupies it after edits',()=>{
  const {song,track,read}=fixture([[36,0,95,510],[33,240,80,240],[33,480,105,240],[33,720,87,240]]);
  const cache=createBassInterpreter();
  const first=cache.interpret(track,song);
  assert.equal(first.get('n1').articulation,'pull');
  assert.equal(first.get('n2').articulation,'slap');
  assert.equal(gestures(song)[1].from,36);
  track.notes[0].protected=true;
  const protectedRun=cache.interpret(track,song);
  assert.deepEqual(protectedRun,read());
  assert.equal(protectedRun.get('n2').fingering,undefined);
  assert.equal(gestures(song)[1].from,undefined);
  track.notes[0].protected=false;
  track.notes[0].notation={voice:1};
  track.notes[1].notation={voice:2};
  assert.deepEqual(cache.interpret(track,song),read());
  track.notes[1].notation.voice=1;
  assert.deepEqual(cache.interpret(track,song),read());
  assert.equal(gestures(song)[1].from,36);
});

test('a sixteenth moving under a written eighth adapts to tempo within physical limits',()=>{
  const {song,track,kinds}=fixture([[35,0,97,480],[33,240,94,240],[33,480,51,240],[33,720,108,240]]);
  const original=structuredClone(track.notes);
  for(const bpm of [87,110,156]){
    song.bpm=bpm;
    assert.equal(kinds()[1],'pull');
    assert.equal(kinds()[2],'dead');
    assert.equal(gestures(song)[1].from,35);
  }
  song.bpm=40;
  assert.equal(gestures(song)[1].from,undefined);
  assert.deepEqual(track.notes,original);
});

test('close sustained shifts plan a fretted slide in either direction and multiple tunings',()=>{
  for(const low of [24,29,31]) for(const interval of [-2,-1,1,2]) {
    const source=low+10, target=source+interval;
    const {song,track,read}=fixture([[source,0,71,936],[target,945,104,880]]);
    track.instrument.tuning=[low+15,low+10,low+5,low];
    for(const bpm of [92,120,166]){
      song.bpm=bpm;
      const [a,b]=gestures(song);
      assert.equal(a.kind,'slap');
      assert.equal(b.kind,'slide');
      assert.equal(a.stringId,b.stringId);
      assert.equal(b.from,source);
      assert.ok(a.fret>0 && b.fret>0);
      assert.equal(a.open+a.fret,source);
      assert.equal(b.open+b.fret,target);
    }
    const kept=applyAutoPerformance(track,read(),new Set(['n0']));
    assert.deepEqual(gestures({...song,tracks:[kept]}),gestures(song));
    track.autoPerformance.style='finger';
    assert.deepEqual(gestures(song).map(x=>x.kind),['finger','slide']);
  }
});

test('open-only pins, gaps, held voices and written reattacks rule out a short slide',()=>{
  const {song,track,kinds}=fixture([[33,0,76,960],[34,960,110,960]]);
  assert.equal(kinds()[1],'slide');
  const [a,b]=track.notes;
  for(const [x,y] of [
    [{fingering:{string:2}},{}],[{}, {fingering:{string:2}}],
    [{duration:720},{}],[{duration:1380},{}],
    [{notation:{voice:2}},{notation:{voice:1}}],
    [{notation:{articulation:'staccato'}},{}],[{}, {notation:{articulation:'accent'}}],
    [{autoHold:true},{}],[{}, {protected:true}],[{}, {articulation:'pick'}],
    [{}, {key:a.key}],[{}, {duration:100}],[{}, {velocity:78}]
  ]) {
    track.notes=[{...a,...x},{...b,...y}];
    assert.ok(!kinds().includes('slide'));
    assert.equal(gestures(song)[1]?.from,undefined);
  }
});

test('repeating a muted pitch before a large descent does not create a slide or an extra thumb accent',()=>{
  for(const length of [462,491]) {
    const {track,song,kinds}=fixture([[35,0,61,243],[35,240,107,length],[26,720,92,400]]);
    track.instrument.tuning=[41,36,31,26];
    for (const bpm of [92,106,135,173]) {
      song.bpm=bpm;
      assert.equal(kinds()[0],'dead');
      assert.equal(kinds()[1],'finger');
    }
    track.notes[0].duration=480;
    assert.notEqual(kinds()[0],'dead');
    track.notes[0].duration=243;
    assert.equal(kinds()[1],'finger');
    assert.equal(gestures(song)[1].from,undefined);
    track.notes[1].notation={articulation:'accent'};
    assert.equal(kinds()[1],'slap');
    track.notes[1].articulation='slide';
    assert.equal(gestures(song)[1].kind,'slide');
    assert.equal(gestures(song)[1].from,undefined);
  }
});

test('a quick rebound from an open-string pull continues into the next accent without another slap',()=>{
  for(const low of [22,27,30]){
    const {track,song,kinds}=fixture([[low+3,0,101,450],[low,240,89,235],
      [low+6,480,91,224],[low+6,720,105,240]]);
    track.instrument.tuning=[low+15,low+10,low+5,low];
    assert.deepEqual(kinds().slice(1),['pull','hammer','slap']);
    const [a,b,c]=gestures(song);
    assert.equal(a.stringId,b.stringId);
    assert.equal(b.stringId,c.stringId);
    assert.equal(b.from,low+3);
    assert.equal(c.from,low);
    track.notes[1].duration=135;
    assert.notEqual(kinds()[2],'hammer');
    track.notes[1].duration=235;
    track.notes[2].notation={articulation:'accent'};
    assert.equal(kinds()[2],'slap');
  }
});

test('editing the first repeated pulse refreshes a softer turn and still honors written accents',()=>{
  const {track,song,read}=fixture([[33,0,99,225],[33,240,108,239],
    [36,480,104,450],[33,720,100,240]]);
  const cache=createBassInterpreter();
  const turn=()=>{
    const result=cache.interpret(track,song);
    assert.deepEqual(result,read());
    assert.equal(gestures(song)[3].from,36);
    return result.get('n2').articulation;
  };
  assert.equal(turn(),'finger');
  track.notes[0].key=30;
  assert.equal(turn(),'slap');
  track.notes[0].key=33;
  assert.equal(turn(),'finger');
  track.notes[2].notation={articulation:'accent'};
  assert.equal(turn(),'slap');
});

function pickup(key=30) {
  const phrase=fixture([[key,0,100,120],[key,120,100,120],[key,240,100,120],[key+12,360,100,480]]);
  phrase.song.bpm=120;
  return phrase;
}

test('default-velocity Funk pickups can suggest muted touches and a pop without editing MIDI',()=>{
  for(const key of [28,30,32]){
    const {song,track,read,kinds}=pickup(key);
    const notes=structuredClone(track.notes);
    const events=p=>buildPlan(p).events.filter(e=>e.on&&!e.companion).map(e=>[e.key,e.time,e.velocity]);
    const legacy=kinds(),timing=events(song);
    assert.ok(!legacy.includes('dead'));
    track.autoPerformance.rhythm=true;
    assert.deepEqual(kinds(),['dead','dead','dead','pop']);
    assert.ok([...read().values()].every(d=>d.inferred && d.reason));
    assert.deepEqual(events(song),timing);
    const kept=applyAutoPerformance(track,read(),new Set(['n0']));
    assert.equal(kept.notes[0].articulation,'dead');
    assert.equal(kept.notes[0].velocity,100);
    assert.equal(kept.notes[1],track.notes[1]);
    const baked=applyAutoPerformance(track,read());
    baked.autoPerformance={...baked.autoPerformance,enabled:false};
    assert.deepEqual(gestures({...song,tracks:[baked]}),gestures(song));
    assert.deepEqual(gestures(parseProject(JSON.stringify(song))),gestures(song));
    assert.deepEqual(track.notes,notes);
    track.autoPerformance.rhythm=false;
    assert.deepEqual(kinds(),legacy);
    track.autoPerformance.style='finger';
    const finger=read();
    track.autoPerformance.rhythm=true;
    assert.deepEqual(read(),finger);
  }
});

test('ambiguous repeats, separate voices and written instructions do not trigger inferred pickups',()=>{
  for(const patch of [{key:30},{duration:120},{start:1920},{protected:true},
    {autoHold:true},{actions:quickActions('tap')},{articulation:'normal'},{fingering:{string:1}},
    {notation:{voice:2}},{notation:{articulation:'accent'}},{notation:{articulation:'staccato'}}]){
    const {track,read}=pickup();
    Object.assign(track.notes[3],patch);
    const legacy=read();
    track.autoPerformance.rhythm=true;
    assert.deepEqual(read(),legacy);
    assert.ok(![...read().values()].some(d=>d.inferred || d.articulation==='dead'));
  }
  const {track,read}=pickup();
  track.notes.push({...track.notes[3],id:'chord',key:47});
  track.autoPerformance.rhythm=true;
  assert.ok(![...read().values()].some(d=>d.inferred));
});

test('adding, editing and undoing a higher reply refreshes earlier hints while other bars stay cached',()=>{
  const {track,song,read}=pickup();
  const cache=createBassInterpreter();
  const fresh=()=>{
    const result=cache.interpret(track,song);
    assert.deepEqual(result,read());
    return result;
  };
  const reply=track.notes.pop();
  track.notes.push(...track.notes.map(n=>({...n,id:n.id+'b',start:n.start+7680})));
  track.autoPerformance.rhythm=true;
  const before=fresh();
  track.notes.push(reply);
  const after=fresh();
  assert.equal(after.get('n0').articulation,'dead');
  assert.equal(after.get('n2b'),before.get('n2b'));
  assert.ok(cache.stats().reused>0);
  reply.velocity=95;
  assert.equal(fresh().get('n0').inferred,true);
  assert.equal(fresh().get('n3').inferred,undefined);
  reply.velocity=100;
  assert.deepEqual(fresh(),after);
  track.autoPerformance.rhythm=false;
  assert.equal(fresh().get('n0').inferred,undefined);
  track.autoPerformance.rhythm=true;
  assert.deepEqual(fresh(),after);
  track.notes.pop();
  assert.deepEqual(fresh(),before);
});

test('rhythmic emphasis still requires playable slides and descending pull-offs',()=>{
  const shift=fixture([[36,0,100,960],[37,960,100,960],[28,1920,100,480],[34,2400,100,240]]);
  shift.song.bpm=120;
  shift.track.autoPerformance.rhythm=true;
  assert.deepEqual(shift.kinds().slice(0,3),['slap','slide','slap']);
  const [a,b]=gestures(shift.song);
  assert.equal(b.from,36);
  assert.equal(b.stringId,a.stringId);
  shift.track.notes[1].autoHold=true;
  assert.equal(gestures(shift.song)[1]?.from,undefined);
  const turn=fixture([[33,0,100,480],[43,480,100,480],[38,720,100,240],[38,960,100,240]]);
  turn.song.bpm=120;
  turn.track.autoPerformance.rhythm=true;
  const [,attack,pull]=gestures(turn.song);
  assert.equal(attack.kind,'slap');
  assert.equal(pull.kind,'pull');
  assert.equal(pull.from,43);
  assert.equal(pull.stringId,attack.stringId);
  turn.track.notes[0].key=31;
  assert.equal(turn.kinds()[1],'pop');
});

test('one dynamic edit retains nearby pickup timing but gets no inferred weight of its own',()=>{
  for(const velocity of [98,101,110,65]){
    const {song,track,read}=pickup();
    track.autoPerformance.rhythm=true;
    track.notes[3].velocity=velocity;
    const before=structuredClone(track.notes);
    const decisions=read();
    assert.equal(decisions.get('n3').inferred,undefined);
    assert.deepEqual([...decisions.values()].slice(0,3).map(d=>d.articulation),['dead','dead','dead']);
    assert.equal(decisions.get('n3').articulation==='pop',velocity>=92);
    assert.equal(buildPlan(song).events.filter(e=>e.on&&!e.companion).at(-1).velocity,velocity);
    assert.deepEqual(track.notes,before);
    track.notes[0].velocity=84;
    assert.ok(![...read().values()].some(d=>d.inferred));
  }
});

test('accepting pickups and the reply in different orders preserves events and leaves peers automatic',()=>{
  for (const order of [[3,1,2,0],[0,1,2,3],[2,3,0,1]]) {
    const {track,song}=pickup();
    track.autoPerformance.rhythm=true;
    const cache=createBassInterpreter(), baseline=buildPlan(song).events;
    let current=track;
    for (const [step,i] of order.entries()) {
      const decisions=cache.interpret(current,song);
      assert.deepEqual(decisions,interpretBass(current,song));
      assert.equal(decisions.size,4-step);
      const id='n'+i;
      current=applyAutoPerformance(current,decisions,new Set([id]));
      const performed={...song,tracks:[current]};
      assert.deepEqual(buildPlan(performed).events,baseline);
      assert.deepEqual(buildPlan(parseProject(JSON.stringify(performed))).events,baseline);
      assert.ok(current.notes[i].autoKept);
      assert.equal(interpretBass(current,song).has(id),false);
      assert.equal(current.notes.filter(n=>!!n.autoKept).length,step+1);
    }
    assert.ok(track.notes.every(n=>!n.autoKept&&!n.articulation));
  }
});

test('approval is authoritative across style changes and edits while stale context behaves like written music',()=>{
  const {track,song,read}=pickup();
  track.autoPerformance.rhythm=true;
  const kept=applyAutoPerformance(track,read(),new Set(['n3']));
  const approved=kept.notes[3];
  const baseline=buildPlan({...song,tracks:[kept]}).events;
  const cache=createBassInterpreter();
  const manual=t=>({...t,notes:t.notes.map(n=>({...n,autoKept:undefined}))});
  assert.notDeepEqual(interpretBass(kept,song),interpretBass(manual(kept),song));
  for (const patch of [{velocity:98},{protected:true},{autoHold:true},{articulation:'pick'},
    {duration:approved.duration+1},{start:approved.start+1},{fingering:{string:2}},
    {notation:{articulation:'accent'}},{actions:quickActions('tap')},{key:43}]) {
    const changed={...kept,notes:kept.notes.map(n=>n===approved?{...n,...patch}:n)};
    const d=cache.interpret(changed,song);
    assert.deepEqual(d,interpretBass(manual(changed),song),JSON.stringify(patch));
    assert.equal(d.has(approved.id),false);
    assert.equal(applyAutoPerformance(changed,d).notes[3],changed.notes[3]);
  }
  for(const changed of [
    {...kept,autoPerformance:{...kept.autoPerformance,style:'finger'}},
    {...kept,autoPerformance:{...kept.autoPerformance,rhythm:false}},
    {...kept,notes:kept.notes.slice(2)}
  ]){
    const d=cache.interpret(changed,song);
    assert.deepEqual(d,interpretBass(manual(changed),song));
    const acted=applyAutoPerformance(changed,d);
    assert.equal(acted.notes.at(-1),approved);
    assert.equal(acted.notes.at(-1).articulation,'pop');
  }
  const restored=applyAutoPerformance(kept,cache.interpret(kept,song));
  assert.deepEqual(buildPlan({...song,tracks:[restored]}).events,baseline);
});

test('Keep preserves pre-existing pins, snapshots contact expression independently and distrusts stale imports',()=>{
  const {track,song,read}=fixture([[35,0,92,1200,{fingering:{string:2}}]]);
  const kept=applyAutoPerformance(track,read(),new Set(['n0']));
  const n=kept.notes[0];
  assert.ok(n.autoKept.pinned);
  assert.ok(n.actions.expression.releaseMs);
  assert.notEqual(n.actions.expression,n.autoKept.actions.expression);
  const old=structuredClone(n.autoKept);
  const reopen=()=>parseProject(JSON.stringify({...song,tracks:[kept]})).tracks[0].notes[0];
  assert.deepEqual(reopen().autoKept,old);
  n.actions.expression.releaseMs++;
  assert.equal(reopen().autoKept,undefined);
  assert.deepEqual(n.autoKept,old);
  assert.equal(reopen().actions.expression.releaseMs,n.actions.expression.releaseMs);
  n.autoKept={arbitrary:true};
  assert.equal(reopen().autoKept,undefined);
});

test('changed-run hint selects only the revised pickup phrase and freezes its current interpretation for audition',()=>{
  const {track,song,read}=pickup();
  track.autoPerformance.rhythm=true;
  track.notes.push({...track.notes[3],id:'remote',key:40,start:9000});
  const old={...track,notes:track.notes.filter(n=>n.id!=='n3')};
  const prior=interpretBass(old,song),now=read();
  const run=changedRun(old,track,prior,now,song);
  assert.equal(run.changed,3);
  assert.deepEqual(run.selection,['n0','n1','n2','n3']);
  const excerpt=auditionProject(song,track,{...run,mode:'notes',path:'current',master:true,room:true,key:0,velocity:100,start:0,projectTiming:true});
  assert.deepEqual(gestures(excerpt).map(s=>s.kind),['dead','dead','dead','pop']);
  assert.equal(track.notes.length,5);
  assert.equal(changedRun(track,track,now,now,song),undefined);
  assert.equal(changedRun(old,track,now,now,song),undefined);
  const reasons=new Map([...now].map(([id,d])=>[id,{...d,reason:'other'}]));
  assert.equal(changedRun(old,track,reasons,now,song),undefined);
});

test('a weak inferred non-octave reply needs more than a small velocity edit to the accented source',()=>{
  for (const root of [28,30,31]) {
    const {track,kinds}=fixture([[root,0,100,720],[root+10,720,100,480],[root+7,1200,100,240]]);
    track.autoPerformance.rhythm=true;
    for (const velocity of [98,99,100,101,102]){
      track.notes[0].velocity=velocity;
      assert.notEqual(kinds()[1],'pop');
    }
    track.notes[1].key=root+12;
    assert.equal(kinds()[1],'pop');
    track.notes[1].key=root+10;
    track.notes[1].velocity=110;
    assert.equal(kinds()[1],'pop');
  }
});

test('two small edits keep the intervening muted run, while larger dynamics reduce its influence',()=>{
  for (const key of [28,30,32]){
    const phrase=pickup(key), {track,song,read}=phrase;
    track.notes.push(...track.notes.map((n,i)=>({...n,start:n.start+840,id:'n'+(i+4)})));
    track.autoPerformance.rhythm=true;
    const cache=createBassInterpreter();
    for(const [a,b] of [[99,99],[101,101],[98,102],[101,99],[103,103],[110,110],[99,101]]){
      track.notes[3].velocity=a;
      track.notes[7].velocity=b;
      const snapshot=structuredClone(track.notes);
      const decisions=cache.interpret(track,song);
      assert.deepEqual(decisions,read());
      assert.ok(!decisions.get('n3').inferred&&!decisions.get('n7').inferred);
      const run=[4,5,6].map(j=>decisions.get('n'+j));
      if(a<=101){
        assert.deepEqual([3,4,5,6,7].map(j=>decisions.get('n'+j).articulation),
          ['pop','dead','dead','dead','pop']);
        const kept=applyAutoPerformance(track,decisions,new Set(['n3','n7']));
        const reload=parseProject(JSON.stringify({...song,tracks:[kept]}));
        assert.deepEqual(buildPlan(reload).events,buildPlan(song).events);
      }else{
        assert.ok(run.every(d=>d.articulation!=='dead'));
        assert.ok(run.every(d=>!!d.inferred===(a===103)));
      }
      assert.deepEqual(buildPlan(song).events.filter(e=>e.on&&!e.companion).map(e=>e.velocity),
        snapshot.map(n=>n.velocity));
      assert.deepEqual(track.notes,snapshot);
    }
    for(const patch of [{protected:true},{autoHold:true},{actions:quickActions('tap')},{articulation:'normal'}]){
      const manual={...track,notes:track.notes.map((n,i)=>i===5?{...n,...patch}:n)};
      const decisions=interpretBass(manual,song);
      assert.ok(!decisions.has('n5'));
      assert.equal(applyAutoPerformance(manual,decisions).notes[5],manual.notes[5]);
    }
  }
});

test('uniform short gates can suggest three muted pickups once a spaced return confirms the answer',()=>{
  for(const [key,gate] of [[28,120],[31,96],[32,120]]){
    const {song,track,read}=fixture([0,1,2,3,7].map(i=>[key+(i===3?12:0),i*gate,100,gate]));
    song.bpm=120;
    track.autoPerformance.rhythm=true;
    const prior={...track,notes:track.notes.slice(0,4)};
    const before=interpretBass(prior,song),cache=createBassInterpreter();
    assert.ok(![...before.values()].some(d=>d.inferred));
    cache.interpret(prior,song);
    const after=cache.interpret(track,song);
    assert.deepEqual(after,read());
    assert.deepEqual([0,1,2].map(i=>after.get('n'+i).articulation),['dead','dead','dead']);
    const run=changedRun(prior,track,before,after,song);
    assert.deepEqual(run.selection,track.notes.map(n=>n.id));
    const kept=applyAutoPerformance(track,after,new Set(['n1']));
    assert.deepEqual(buildPlan(parseProject(JSON.stringify({...song,tracks:[kept]}))).events,buildPlan(song).events);
    assert.deepEqual(kept.notes.map(n=>[n.start,n.duration,n.velocity]),track.notes.map(n=>[n.start,gate,100]));
    track.notes[3].velocity=101;
    track.notes[4].velocity=99;
    assert.deepEqual([0,1,2].map(i=>read().get('n'+i).articulation),['dead','dead','dead']);
    assert.ok(!read().get('n3').inferred);
    assert.deepEqual(cache.interpret(prior,song),interpretBass(prior,song));
  }
});

test('equal gates, repeated pitches or silence alone do not justify inferred muted pickups',()=>{
  for(const [index,patch] of [[1,{key:32}],[1,{actions:quickActions('tap')}],[2,{start:120}],
      [3,{key:35}],[3,{velocity:68}],[3,{fingering:{string:1}}],[3,{autoHold:true}],
      [4,{key:43}],[4,{start:480}],[4,{start:2160}],[4,{notation:{voice:2}}],
      [4,{notation:{articulation:'staccato'}}],[4,{protected:true}]]){
    const {track,read}=fixture([0,1,2,3,7].map(i=>[i===3?43:31,i*120,100,120]));
    Object.assign(track.notes[index],patch);
    const before=read();
    track.autoPerformance.rhythm=true;
    assert.deepEqual(read(),before);
  }
});

test('returning to a fast muted figure gives an immediate suggestion before the next answer',()=>{
  const rows=[[30,0,100,120],[30,128,100,120],[30,264,100,120],[42,410,100,480]];
  const {track,kinds}=fixture(rows);
  track.autoPerformance.rhythm=true;
  for(const start of [910,1050,1180]){
    track.notes.push({id:'r'+start,key:30,start,velocity:100,duration:120});
    assert.deepEqual(kinds().slice(4),Array(track.notes.length-4).fill('dead'));
  }
  track.notes.at(-1).velocity=116;
  assert.notEqual(kinds().at(-1),'dead');
  track.notes.at(-1).velocity=100;
  track.notes[3].duration=120;
  assert.notEqual(kinds().at(-1),'dead');
  track.notes[3].duration=480;
  track.notes.at(-1).articulation='finger';
  assert.equal(track.notes.at(-1).articulation,'finger');
  assert.notEqual(kinds().at(-1),'dead');
});

function gridBass(keys=[39,35,39,35,30], offset=0) {
  const song=fixture(keys.map((key,i)=>[key,offset+i*240,100,120]));
  song.track.instrument=gm(36,'Slap Bass 1');
  song.track.autoPerformance.rhythm=true;
  return song;
}

test('a short repeated upper figure can suggest a thumb return in a Funk slap preset',()=>{
  for(const [keys,offset] of [[[39,35,39,35,30],0],[[37,40,37,30,30],480]]){
    const {song,track,read}=gridBass(keys,offset);
    const snapshot=structuredClone(track.notes);
    const d=read().get('n4');
    assert.equal(d.articulation,'slap');
    assert.equal(d.inferred,true);
    assert.ok(d.confidence<.7);
    assert.deepEqual(track.notes,snapshot);
    const baseline=buildPlan(song).events;
    for(const n of track.notes){
      const kept=applyAutoPerformance(track,read(),new Set([n.id]));
      const reopened=parseProject(JSON.stringify({...song,tracks:[kept]}));
      assert.deepEqual(buildPlan(reopened).events,baseline);
    }
    track.autoPerformance.rhythm=false;
    assert.equal(read().get('n4').articulation,'finger');
  }
});

test('quiet, held, manual or unplayable notes cannot supply a grid thumb cue',()=>{
  for(const patch of [{velocity:99},{duration:121},{actions:quickActions('tap')},{protected:true},
      {autoHold:true},{articulation:'finger'},{notation:{voice:2}},{notation:{articulation:'staccato'}},
      {fingering:{string:1}},{key:90},{start:910}]){
    const {track,read}=gridBass();
    Object.assign(track.notes[1],patch);
    assert.notEqual(read().get('n4')?.inferred,true);
  }
  for(const patch of [{protected:true},{autoHold:true},{articulation:'finger'},{actions:quickActions('tap')}]){
    const {track,read}=gridBass();
    Object.assign(track.notes[4],patch);
    assert.equal(read().has('n4'),false);
  }
  const {track,read}=gridBass();
  track.instrument.tuning=[28];
  assert.equal(read().get('n4').articulation,'finger');
});

test('a uniform roll, arpeggio or offbeat descent alone does not establish a slap',()=>{
  for(const [keys,start] of [[[30,35,39,35,30],0],[[40,39,39,38,30],0],[[37,35,39,36,30],0],
      [[39,35,39,35,30],120],[[30,30,30,30,30],0]]){
    const {read}=gridBass(keys,start);
    assert.equal(read().get('n4').articulation,'finger');
  }
});

test('in-place preset, style and earlier grid edits invalidate the cached return',()=>{
  const {song,track,read}=gridBass();
  const live=createBassInterpreter();
  const expect=kind=>{
    const decisions=live.interpret(track,song);
    assert.deepEqual(decisions,read());
    assert.equal(decisions.get('n4').articulation,kind);
  };
  expect('slap');
  for(const name of ['Electric bass','Finger Bass','Slap Bass (Muted)','Finger/Slap Bass']){
    track.instrument.name=name;
    expect('finger');
  }
  track.instrument.name='Synth Slap Bass';assert.equal(live.interpret(track,song).size,0);
  track.instrument.name='SlapBass';expect('slap');
  track.autoPerformance.style='finger';expect('finger');
  track.autoPerformance.style='funk';expect('slap');
  track.variation={mode:'roundRobin',alternate:gm(33,'Finger Bass'),threshold:95};expect('finger');
  delete track.variation;expect('slap');
  track.notes[0].velocity=101;expect('finger');
  track.notes[0].velocity=100;expect('slap');
});

test('a level Funk grid keeps the surrounding pulse through one-step velocity edits and undo',()=>{
  const {song,track,read,kinds}=gridBass([39,35,39,35,30,34,32,31]);
  const original=kinds(), cache=createBassInterpreter(), snapshot=structuredClone(track.notes);
  assert.equal(original[4],'slap');
  for(const [a,b,v] of [[0,2,101],[1,3,99],[2,4,99],[4,7,101]]){
    track.notes[a].velocity=v;
    track.notes[b].velocity=v;
    const d=cache.interpret(track,song);
    assert.deepEqual(d,read());
    const attacks=buildPlan(song).events.filter(x=>x.on&&!x.companion);
    assert.deepEqual(attacks.map(x=>x.velocity),track.notes.map(n=>n.velocity));
    for(const [i,n] of track.notes.entries()){
      if(i===a||i===b)assert.equal(d.get(n.id).inferred,undefined);
      else assert.equal(d.get(n.id).articulation,original[i]);
    }
    track.notes[a].velocity=track.notes[b].velocity=100;
    assert.deepEqual(cache.interpret(track,song),read());
    assert.deepEqual(kinds(),original);
  }
  assert.deepEqual(track.notes,snapshot);
  track.notes[0].velocity=65;
  assert.equal(read().get('n4').articulation,'finger');
  track.notes[0].velocity=110;
  assert.equal(read().get('n4').articulation,'slap');
  track.notes[1].velocity=110;
  assert.equal(read().get('n4').articulation,'finger');
});

test('a repeated cross-string anticipation needs the stronger pulse and the selected style',()=>{
  for(const keys of [[35,39,43,38,38],[38,35,33,38,38]]){
    const {song,track,read}=gridBass(keys);
    const d=read().get('n4');
    assert.equal(d.articulation,'slap');
    assert.equal(d.inferred,true);
    assert.ok(d.confidence<.7);
    const kept=applyAutoPerformance(track,read(),new Set(['n4']));
    assert.deepEqual(buildPlan(parseProject(JSON.stringify({...song,tracks:[kept]}))).events,buildPlan(song).events);
    track.autoPerformance.style='finger';
    assert.equal(read().get('n4').articulation,'finger');
    assert.equal(kept.notes[4].articulation,'slap');
    track.autoPerformance.style='funk';
    track.autoPerformance.rhythm=false;
    assert.equal(read().get('n4').articulation,'finger');
  }
  for(const [keys,offset] of [[[35,39,43,38,38],240],[[35,39,40,38,38],0],[[35,39,38,38,38],0]]){
    assert.equal(gridBass(keys,offset).read().get('n4').articulation,'finger');
  }
});

test('a marked note or nonuniform gate breaks the inferred repeat and refreshes the cache',()=>{
  const {song,track,read}=gridBass([35,39,43,38,38,37]);
  const cache=createBassInterpreter(), old=track.notes[1];
  for(const patch of [{autoHold:true},{protected:true},{articulation:'finger'},{notation:{voice:2}},
      {notation:{articulation:'accent'}},{duration:121},{fingering:{string:1}},{key:90}]){
    track.notes[1]={...old,...patch};
    const changed=cache.interpret(track,song);
    assert.deepEqual(changed,read());
    assert.equal(changed.get('n4').inferred,undefined,JSON.stringify(patch));
    track.notes[1]=old;
    const restored=cache.interpret(track,song);
    assert.deepEqual(restored,read());
    assert.equal(restored.get('n4').inferred,true);
  }
  track.notes[4].protected=true;
  assert.equal(cache.interpret(track,song).has('n4'),false);
});

test('established short gates tolerate one tick in a thumb cue without changing the score or its playback duration',()=>{
  for(const keys of [[39,35,39,35,30,34,32,31],[35,39,43,38,38,37,35,38]]){
    const {song,track,read}=gridBass(keys);
    const baseline=read(),memo=createBassInterpreter();
    assert.equal(baseline.get('n4').articulation,'slap');
    const original=structuredClone(track.notes);
    for(const delta of [-1,1]){
      track.notes[1].duration+=delta;
      track.notes[3].duration-=delta;
      const written=structuredClone(track.notes);
      assert.deepEqual(memo.interpret(track,song),baseline);
      assert.deepEqual(read(),baseline);
      const restored=parseProject(JSON.stringify(song));
      assert.deepEqual(restored.tracks[0].notes.map(n=>n.duration),written.map(n=>n.duration));
      const kept=applyAutoPerformance(track,read(),new Set(['n4']));
      assert.deepEqual(buildPlan({...song,tracks:[kept]}).events,buildPlan(restored).events);
      assert.deepEqual(track.notes,written);
      track.notes[1].duration+=delta;
      assert.equal(memo.interpret(track,song).get('n4').articulation,'finger');
      track.notes=structuredClone(original);
      assert.deepEqual(memo.interpret(track,song),baseline);
    }
  }
});

test('one-tick edits between consecutive pickup groups retain the muted strokes and both high replies',()=>{
  const keys=[50,38,38,28,28,28,28,43,28,28,28,43,28,33,35];
  const starts=[0,2,4,8,12,13,15,16,20,21,23,24,28,32,34];
  const {song,track,read,kinds}=fixture(keys.map((k,i)=>[k,starts[i]*120,100,120]));
  song.bpm=135;
  track.instrument=gm(36,'Slap Bass 1');
  track.autoPerformance.rhythm=true;
  const before=kinds(),memo=createBassInterpreter();
  assert.deepEqual(before.slice(4,12),['dead','dead','dead','pop','dead','dead','dead','pop']);
  for(const field of ['duration','start'])for(const delta of [-1,1]){
    for(let i=4;i<=12;i++){
      track.notes[i][field]+=delta;
      assert.deepEqual(memo.interpret(track,song),read());
      assert.deepEqual(kinds(),before);
      assert.deepEqual(gestures(song).map(x=>x.kind),before);
      track.notes[i][field]-=delta;
      assert.deepEqual(memo.interpret(track,song),read());
    }
  }
  track.notes[8].duration++;
  track.notes[8].articulation='finger';
  assert.equal(read().has('n8'),false);
  assert.equal(gestures(song)[8].kind,'finger');
});

test('inferring gate precision requires nearby independent grid evidence in an eligible unmarked voice',()=>{
  const {song,track,read}=gridBass([35,39,43,38,38,37,35,38]);
  track.notes[1].duration++;
  const memo=createBassInterpreter();
  const supported=()=>memo.interpret(track,song).get('n4')?.inferred;
  assert.equal(supported(),true);
  const old=track.notes[6];
  for(const patch of [{autoHold:true},{protected:true},{articulation:'finger'},{actions:quickActions('tap')},
    {notation:{voice:2}},{notation:{articulation:'accent'}},{duration:125},{start:1450},{fingering:{string:1}},{key:90}]){
    track.notes[6]={...old,...patch};
    assert.equal(supported(),undefined,JSON.stringify(patch));
    assert.deepEqual(memo.interpret(track,song),read());
    track.notes[6]=old;
    assert.equal(supported(),true);
  }
  track.autoPerformance.style='finger';
  assert.equal(supported(),undefined);
  track.autoPerformance.style='funk';
  track.instrument=gm(33,'Finger Bass');
  assert.equal(supported(),undefined);
  track.instrument=gm(36,'Slap Bass 1');
  track.autoPerformance.rhythm=false;
  assert.equal(supported(),undefined);
});

test('short triplet grids allow a tick of precision while custom gates keep their written differences',()=>{
  for(const [gate,precise] of [[80,true],[160,true],[96,false],[144,false]]){
    const {song,track,read}=gridBass([39,35,39,35,30,34,32,31]);
    song.bpm=120;
    track.notes.forEach((n,i)=>{n.duration=gate;n.start=960+(i-4)*gate;});
    assert.equal(read().get('n4').articulation,'slap');
    track.notes[1].duration--;
    assert.equal(read().get('n4').articulation,precise?'slap':'finger');
    track.notes[3].duration+=4;
    assert.equal(read().get('n4').articulation,'finger');
  }
});
