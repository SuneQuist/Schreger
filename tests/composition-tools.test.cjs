const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { readFileSync } = require('node:fs');
const build = process.env.STUDIO_TEST_BUILD || path.resolve('.test-build');
const { gm, makeTrack, makeNote, createProject, PPQ, audibleTracks } = require(path.join(build, 'core/project.js'));
const { ghostTracks, visibleGhostNotes, rowsFor } = require(path.join(build, 'core/instruments.js'));
const { listeningProject, buildPlan } = require(path.join(build, 'audio/plan.js'));
const { TempoMap } = require(path.join(build, 'core/tempo.js'));
const { adjustNotes } = require(path.join(build, 'core/composition.js'));
const { PROGRESSIONS, progression, chordName, generateHarmony, generateHarmonyParts, placeHarmonyParts } = require(path.join(build, 'core/harmony.js'));
const { fitArrangement } = require(path.join(build, 'core/duration.js'));

const piano = gm(0, 'Piano');
const bass = gm(33, 'Bass');
const violin = gm(40, 'Violin');
const drums = gm(0, 'Drums', true);

function song() {
  const project = createProject();
  project.bars = 8;
  project.bpm = 120;
  project.tracks = [piano, bass, violin, drums].map(instrument => {
    const track = makeTrack(instrument);
    track.notes = [makeNote(instrument.isDrum ? 36 : 60, 0, PPQ)];
    return track;
  });
  return project;
}

function preset(name) {
  const result = PROGRESSIONS.find(item => item.name === name);
  assert.ok(result, name);
  return result;
}

const ids = notes => new Set(notes.map(note => note.id));

function options(chords = progression(0, preset('ii7 – V7 – Imaj7'))) {
  return { chords, ticksPerChord: PPQ * 4, step: PPQ / 2, velocity: 100 };
}

function target(track, style = 'block', octave = 4) {
  return { track, style, octave };
}

function adjust(notes, selection, operation, random = () => 1, instrument = piano, project = song(), end = PPQ * 32) {
  return adjustNotes(notes, ids(selection), instrument, operation, new TempoMap(project), end, random);
}

test('major ii–V–I and jazz sevenths transpose in every key', () => {
  assert.deepEqual(progression(0, preset('ii – V – I')).map(chordName), ['Dm', 'G', 'C']);
  assert.deepEqual(progression(0, preset('ii7 – V7 – Imaj7')).map(chordName), ['Dm7', 'G7', 'Cmaj7']);
  for (let root = 0; root < 12; root++) {
    const chords = progression(root, preset('ii7 – V7 – Imaj7'));
    assert.deepEqual(chords.map(chord => chord.root), [2, 7, 0].map(offset => (root + offset) % 12));
    assert.deepEqual(chords.map(chord => chord.quality), ['minor7', 'dominant7', 'major7']);
  }
});

test('minor ii–V–i uses a raised leading tone and half-diminished ii seventh', () => {
  assert.deepEqual(progression(9, preset('ii° – V – i')).map(chordName), ['Bdim', 'E', 'Am']);
  const cadence = progression(9, preset('iiø7 – V7 – i'));
  assert.deepEqual(cadence.map(chordName), ['Bm7♭5', 'E7', 'Am']);
  const notes = generateHarmony(piano, { ...options(cadence), octave: 4, style: 'block' });
  assert.deepEqual(notes.filter(note => note.start === 0).map(note => note.key % 12), [11, 2, 5, 9]);
  assert.deepEqual(notes.filter(note => note.start === 4 * PPQ).map(note => note.key % 12), [4, 8, 11, 2]);
  assert.deepEqual(progression(9, preset('iiø7 – V7 – i7')).map(chordName), ['Bm7♭5', 'E7', 'Am7']);
});

test('new turnarounds, blues and cadences generate playable piano notes', () => {
  assert.equal(PROGRESSIONS.length, 17);
  for (const progressionPreset of PROGRESSIONS) {
    const chords = progression(5, progressionPreset);
    const notes = generateHarmony(piano, { ...options(chords), octave: 3, style: 'block' });
    assert.ok(notes.length >= chords.length * 3);
    assert.ok(notes.every(note => note.key >= 0 && note.key <= 127));
  }
  assert.equal(preset('12-bar blues').degrees.length, 12);
  assert.ok(progression(0, preset('12-bar blues')).every(chord => chord.quality === 'dominant7'));
});

test('shared harmony produces synchronized chords, bass roots, violin arpeggios and drum accompaniment', () => {
  const project = song();
  const parts = generateHarmonyParts([
    target(project.tracks[0]), target(project.tracks[1], 'root', 2),
    target(project.tracks[2], 'arpeggio', 4), target(project.tracks[3])
  ], options(), project.timeSignature);
  assert.equal(parts.length, 4);
  assert.equal(parts[0].notes.length, 12);
  assert.deepEqual(parts[1].notes.map(note => note.key % 12), [2, 7, 0]);
  assert.deepEqual(parts[1].notes.map(note => note.start), [0, 4 * PPQ, 8 * PPQ]);
  assert.ok(parts[1].notes.every(note => note.duration === 4 * PPQ));
  assert.ok(parts[2].notes.every((note, index, list) => index === 0 || note.start >= list[index - 1].start + list[index - 1].duration));
  assert.ok(parts[3].notes.some(note => note.key === 36));
  assert.ok(parts.flatMap(part => part.notes).every(note => note.start + note.duration <= 12 * PPQ));
});

test('shared drum rhythm clips to an exact partial-bar progression', () => {
  const track = makeTrack(drums);
  const parts = generateHarmonyParts([target(track)], { ...options([{ root: 0, quality: 'major' }]), ticksPerChord: PPQ + PPQ / 8 }, [3, 4]);
  assert.ok(parts[0].notes.length > 0);
  assert.ok(parts[0].notes.every(note => note.start + note.duration <= PPQ + PPQ / 8));
  assert.throws(() => generateHarmonyParts([target(makeTrack({ ...drums, bankId: 'custom' }))], options(), [4, 4]), /General MIDI/);
});

test('shared placement preserves existing notes, allocates fresh IDs and is atomic', () => {
  const project = song();
  const parts = generateHarmonyParts([target(project.tracks[0]), target(project.tracks[1], 'root', 2)], options(), [4, 4]);
  const before = JSON.stringify(project);
  const result = placeHarmonyParts(project.tracks, parts, 32 * PPQ, 64 * PPQ);
  assert.equal(JSON.stringify(project), before);
  assert.equal(result.placements.size, 2);
  assert.equal(result.tracks[2], project.tracks[2]);
  assert.equal(result.tracks[3], project.tracks[3]);
  assert.ok(result.tracks[0].notes.includes(project.tracks[0].notes[0]));
  assert.ok(result.tracks[1].notes.includes(project.tracks[1].notes[0]));
  const next = fitArrangement({ ...project, tracks: result.tracks });
  assert.ok(next.bars > project.bars);
  const allNotes = result.tracks.flatMap(track => track.notes);
  assert.equal(ids(allNotes).size, allNotes.length);
  assert.throws(() => placeHarmonyParts(project.tracks, [...parts, { trackId: 'missing', notes: [] }], 0, 64 * PPQ), /no longer available/);
  assert.throws(() => placeHarmonyParts(project.tracks, parts, 60 * PPQ, 64 * PPQ), /length limit/);
  assert.equal(JSON.stringify(project), before);
});

test('shared progression validates every target and bounds generated note counts', () => {
  const project = song();
  assert.throws(() => generateHarmonyParts([], options(), [4, 4]), /Choose instruments/);
  assert.throws(() => generateHarmonyParts([target(project.tracks[0]), target(project.tracks[0])], options(), [4, 4]), /only appear once/);
  assert.throws(() => generateHarmonyParts([target(project.tracks[0]), target(project.tracks[2], 'block')], options(), [4, 4]), /Violin.*playing style/);
  const large = Array.from({ length: 3 }, () => target(makeTrack(piano), 'arpeggio'));
  assert.throws(() => generateHarmonyParts(large, { ...options(Array(32).fill({ root: 0, quality: 'major' })), step: PPQ / 8, ticksPerChord: PPQ * 48 }, [4, 4]), /20,000-note/);
});

test('Track and Ghosts audition overrides never modify saved Mute/Solo or normal playback plans', () => {
  const project = song();
  const [a, b, c, d] = project.tracks;
  a.muted = true;
  c.solo = true;
  const before = JSON.stringify(project);
  const all = listeningProject(project, 'all', a.id, new Set([b.id, d.id]));
  assert.equal(all, project);
  assert.deepEqual(audibleTracks(all).map(track => track.id), [c.id]);
  const track = listeningProject(project, 'track', a.id, new Set([b.id]));
  assert.deepEqual(audibleTracks(track).map(track => track.id), [a.id]);
  const ghosted = listeningProject(project, 'ghosts', a.id, new Set([a.id, b.id, d.id]));
  assert.deepEqual(audibleTracks(ghosted).map(track => track.id), [a.id, b.id, d.id]);
  assert.equal(buildPlan(track).end, buildPlan(ghosted).end);
  assert.equal(JSON.stringify(project), before);
  assert.equal(buildPlan(project).lanes[0].track.id, c.id);
});

test('ghost references exclude current track and incompatible drum mappings', () => {
  const { tracks } = song();
  const [a, b, c, d] = tracks;
  const ghosted = new Set([a.id, b.id, c.id, d.id]);
  assert.deepEqual(ghostTracks(tracks, a, ghosted), [b, c]);
  assert.deepEqual(ghostTracks(tracks, a, new Set()), []);
  const custom = makeTrack({ ...drums, bankId: 'custom' });
  const same = makeTrack({ ...drums, bankId: 'custom' });
  const all = [...tracks, custom, same];
  assert.deepEqual(ghostTracks(all, custom, ids(all)), [same]);
});

test('ghost notes use a visible time window, target pitch rows and independent identities', () => {
  const project = song();
  const source = project.tracks[1];
  const first = { ...makeNote(60, PPQ, 2 * PPQ), fingering: { string: 1 } };
  source.notes = [first, makeNote(64, 10 * PPQ, PPQ)];
  const rows = rowsFor(piano, []);
  const result = visibleGhostNotes([{ track: source, color: '#ffffff' }], rows, 2 * PPQ, 4 * PPQ);
  assert.equal(result.length, 1);
  assert.equal(result[0].note, first);
  assert.equal(result[0].row, rows.findIndex(row => row.key === 60));
  assert.equal(result[0].id, `${source.id}:${first.id}`);
  assert.equal(visibleGhostNotes([{ track: source, color: '#ffffff' }], rows, 3 * PPQ, 4 * PPQ).length, 0);
});

test('absolute and relative group velocity edits preserve note timing, nonselected notes and IDs', () => {
  const notes = [makeNote(60, 0, PPQ, 60), makeNote(64, 0, PPQ, 120), makeNote(67, 0, PPQ, 90)];
  const raised = adjust(notes, notes.slice(0, 2), { kind: 'adjust-velocity', value: 15 });
  assert.deepEqual(raised.notes.map(note => note.velocity), [75, 127, 90]);
  assert.equal(raised.notes[2], notes[2]);
  assert.equal(raised.changed, 2);
  const set = adjust(notes, notes.slice(0, 2), { kind: 'set-velocity', value: 80 });
  assert.deepEqual(set.notes.map(note => note.velocity), [80, 80, 90]);
  assert.deepEqual(set.notes.map(note => note.id), notes.map(note => note.id));
  assert.deepEqual(set.notes.map(note => note.duration), notes.map(note => note.duration));
  assert.equal(adjust(notes, notes, { kind: 'adjust-velocity', value: 0 }).changed, 0);
});

test('quantize moves simultaneous starts together and preserves exact short durations', () => {
  const notes = [makeNote(60, PPQ + 80, 30), makeNote(64, PPQ + 80, PPQ / 2), makeNote(67, PPQ * 2 + 160, 100)];
  const result = adjust(notes, notes, { kind: 'quantize', step: PPQ / 4 });
  assert.deepEqual(result.notes.map(note => note.start), [PPQ, PPQ, PPQ * 2 + PPQ / 4]);
  assert.deepEqual(result.notes.map(note => note.duration), notes.map(note => note.duration));
  assert.equal(result.blocked, 0);
});

test('quantize skips a whole chord if one voice would collide and does not crop any note', () => {
  const obstacle = makeNote(60, 0, 180);
  const chord = [makeNote(60, 100, 120), makeNote(64, 100, 120)];
  const notes = [obstacle, ...chord];
  const result = adjust(notes, chord, { kind: 'quantize', step: PPQ / 4 });
  assert.equal(result.blocked, 2);
  assert.equal(result.changed, 0);
  assert.deepEqual(result.notes, notes);
});

test('quantize never moves a note beyond the editor or to a non-grid end position', () => {
  const note = makeNote(60, 840, 120);
  const result = adjust([note], [note], { kind: 'quantize', step: PPQ }, () => .5, piano, song(), PPQ);
  assert.equal(result.blocked, 1);
  assert.equal(result.notes[0], note);
});

test('humanization uses real tempo-map milliseconds, preserves chords and does not mutate notes', () => {
  const project = song();
  project.tempoChanges = [{ tick: PPQ, bpm: 60 }];
  const notes = [makeNote(60, 2 * PPQ, 100, 90), makeNote(64, 2 * PPQ, 100, 100), makeNote(67, 4 * PPQ, 100, 80)];
  const result = adjust(notes, notes.slice(0, 2), { kind: 'humanize', timingMs: 20, velocity: 5, keepChords: true }, () => 1, piano, project);
  assert.deepEqual(result.notes.map(note => note.start), [2 * PPQ + 19, 2 * PPQ + 19, 4 * PPQ]);
  assert.deepEqual(result.notes.map(note => note.velocity), [95, 105, 80]);
  assert.equal(result.notes[2], notes[2]);
  assert.equal(notes[0].start, 2 * PPQ);
  assert.equal(notes[0].velocity, 90);
});

test('humanization can separate chord attacks, but stays inside the timeline and preserves durations', () => {
  const notes = [makeNote(60, 0, 100), makeNote(64, 0, 100)];
  const randoms = [0, 1];
  const result = adjust(notes, notes, { kind: 'humanize', timingMs: 10, velocity: 0, keepChords: false }, () => randoms.shift());
  assert.equal(result.notes[0].start, 0);
  assert.equal(result.notes[1].start, 19);
  assert.ok(result.notes.every(note => note.duration === 100));
  assert.equal(adjust(notes, notes, { kind: 'humanize', timingMs: 0, velocity: 0, keepChords: true }).changed, 0);
});

test('timing tools preserve other notes in a string editor on the same playing string', () => {
  const guitar = { ...gm(24, 'Guitar'), layout: 'tablature' };
  const existing = { ...makeNote(65, 0, 200), fingering: { string: 0 } };
  const moved = { ...makeNote(64, 100, 100), fingering: { string: 0 } };
  const result = adjust([existing, moved], [moved], { kind: 'quantize', step: PPQ / 4 }, () => .5, guitar);
  assert.equal(result.blocked, 1);
  assert.equal(result.notes[0], existing);
  assert.equal(result.notes[1], moved);
});

test('workspace wiring keeps ghosts read-only, playback snapshot separate from exports, and harmony a single commit', () => {
  const read = name => readFileSync(path.resolve(__dirname, '..', name), 'utf8');
  const app = read('src/App.svelte');
  const grid = read('src/editors/GridEditor.svelte');
  assert.ok(app.includes("let listeningMode = $state<ListeningMode>('all')"));
  assert.ok(app.includes('let ghostIds = $state.raw<Set<string>>(new Set())'));
  assert.ok(app.includes('engine.play(listeningProject(project, listeningMode, selected.id, ghostIds)'));
  assert.ok(app.includes('const snapshot = project;'));
  assert.ok(app.includes('recordWav(snapshot,'));
  assert.ok(app.includes('commit({ ...project, tracks: result.tracks })'));
  assert.ok(grid.includes('pointer-events="none" class="ghost-notes"'));
  assert.ok(grid.includes('return track.notes;'));
  assert.ok(app.includes('onAdjust={adjustSelection}'));
});

const planned = (options = {}) => ({kind:'humanize',style:'phrase',timingMs:16,velocity:10,keepChords:true,...options});

test('Phrase contour builds toward a local high note and relaxes on the way down without rolling dice',()=>{
  const keys=[48,52,55,60,55,52,48];
  const notes=keys.map((k,i)=>makeNote(k,i*240,120,88));
  const before=structuredClone(notes);
  const a=adjust(notes,notes,planned(),()=>assert.fail('unexpected random draw'));
  const v=a.notes.map(n=>n.velocity);
  assert(v[0]<v[1]&&v[1]<v[2]&&v[2]<v[3]&&v[3]>v[4]&&v[4]>v[5]&&v[5]>v[6]);
  assert.equal(a.notes[0].start,0);
  assert(a.notes[1].start<240 && a.notes[3].start>720);
  assert.deepEqual(adjust([...notes].reverse(),notes,planned()).notes.reverse(),a.notes);
  assert.deepEqual(notes,before);
  assert.deepEqual(adjust(notes,notes,planned({timingMs:0,velocity:0})).notes,notes);
  assert.deepEqual(adjust(notes,notes,planned({style:'random'})),adjust(notes,notes,planned({style:undefined})));
});

test('Separate phrase contours reset across rests and unselected attacks, with no bias toward absolute register',()=>{
  const notes=[48,52,55,72,76,79].map((k,i)=>makeNote(k,i*240+(i>2?1800:0),120,80));
  const first=adjust(notes,notes,planned()).notes;
  assert.deepEqual(first.slice(0,3).map(n=>n.velocity),first.slice(3).map(n=>n.velocity));
  const gap=makeNote(127,600,90);
  const joined=notes.map((n,i)=>({...n,start:i*240}));
  const second=adjust([...joined,gap],joined,planned()).notes;
  assert.deepEqual(second.slice(0,6).map(n=>n.velocity),first.map(n=>n.velocity));
  assert.equal(second[6],gap);
});

test('Arpeggio rolls chord attacks in pitch order and an explicit together option preserves simultaneity',()=>{
  const notes=[67,60,64].map(key=>makeNote(key,0,240,96));
  const arp=planned({style:'arpeggio',timingMs:25,keepChords:false});
  assert.deepEqual(adjust(notes,notes,arp).notes.map(n=>n.start),[48,0,24]);
  assert.deepEqual(adjust(notes,notes,{...arp,direction:'down'}).notes.map(n=>n.start),[0,48,24]);
  assert.deepEqual(adjust(notes,notes,{...arp,keepChords:true}).notes.map(n=>n.start),[0,0,0]);
  assert.deepEqual(adjust(notes,notes.slice(0,2),arp).notes.map(n=>n.start),[0,0,0]);
  const velocities=adjust(notes,notes,arp).notes.map(n=>n.velocity);
  assert(velocities[0]>velocities[2] && velocities[2]>velocities[1]);
  assert.throws(()=>adjust(notes,notes,arp,()=>1,drums),/percussion/);
});

test('Planned humanize leaves protected notes, authored velocities, muted strokes and physical links alone',()=>{
  const flags=[{protected:true},{autoHold:true},{velocity:0},{articulation:'dead'},
    {autoKept:{articulation:'pop'}},{fingering:{string:1}},{articulation:'hammer',fingering:{string:1}}];
  for (const style of ['phrase','arpeggio']){
    const notes=flags.map((fields,i)=>({...makeNote(40+i,i*240,100),...fields}));
    notes.push({...makeNote(48,1800,120,21),entryVelocity:'authored'},makeNote(55,2040,120,126));
    const a=adjust(notes,notes,planned({style}));
    notes.slice(0,flags.length).forEach((n,i)=>assert.equal(a.notes[i],n));
    assert.equal(a.notes.at(-2).velocity,21);
    assert.equal(a.notes.at(-1).velocity,127);
    assert(adjust(notes,notes,planned({style,preserveDynamics:false})).notes.at(-2).velocity<21);
  }
});

test('Arpeggio shares free space between neighbours, respects the tempo map and keeps all durations',()=>{
  const p=song();
  p.tempoChanges=[{tick:PPQ,bpm:60}];
  const notes=[makeNote(60,0,240),makeNote(67,0,240),makeNote(60,PPQ,240),makeNote(67,PPQ,240)];
  const arp=planned({style:'arpeggio',timingMs:50,velocity:0,keepChords:false});
  const result=adjust(notes,notes,arp,()=>0,piano,p);
  assert.deepEqual(result.notes.map(n=>n.start),[0,96,PPQ,PPQ+48]);
  const blocker=makeNote(67,247,120);
  const limited=adjust([...notes,blocker],notes,arp,()=>0,piano,p,PPQ+240);
  assert(limited.notes[1].start+240<=blocker.start);
  assert.equal(limited.notes[4],blocker);
  assert.equal(limited.notes[3].start,PPQ);
  assert.deepEqual(limited.notes.slice(0,4).map(n=>n.duration),[240,240,240,240]);
  const fast=[60,64,67,72,60,57,60].map((k,i)=>makeNote(k,2*i,1));
  assert.deepEqual(adjust(fast,fast,arp).notes.map(n=>n.start),fast.map(n=>n.start));
});
