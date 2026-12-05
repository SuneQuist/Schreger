// Run against compiled framework-independent modules (see README).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const buildDirectory = process.env.STUDIO_TEST_BUILD || path.resolve('.test-build');
const { PPQ, createProject, makeTrack, duplicateTrack, makeNote, gm, parseProject, barTicks, songTicks, patchId } = require(path.join(buildDirectory, 'core/project.js'));
const { rowsFor, rowForNote, noteOnRow, layoutFor } = require(path.join(buildDirectory, 'core/instruments.js'));
const { buildPlan, random01, voiceSettings } = require(path.join(buildDirectory, 'audio/plan.js'));
const { capturePattern, insertPattern, duplicateNotes, toggleNote, placeCopies, pasteAtMarker, notesInRectangle } = require(path.join(buildDirectory, 'core/composition.js'));
const { validateSoundFont, readSoundFont, soundFontId } = require(path.join(buildDirectory, 'core/soundfont.js'));
const { acquireBankChannels, releaseBankChannels } = require(path.join(buildDirectory, 'audio/leases.js'));

function session() {
  const project = createProject();

  project.bars = 1;

  return project;
}

test('project round-trip preserves common notes, fingering and notation', () => {
  const project = session();

  project.tracks[0].notes = [{ ...makeNote(64, 0, PPQ), fingering: { string: 1 }, notation: { spelling: 'E', voice: 1 } }];

  assert.deepEqual(parseProject(JSON.stringify(project)), project);
});
test('invalid note, timing and duplicate IDs rejected', () => {
  const project = session();
  const note = makeNote(128, 0, PPQ);

  project.tracks[0].notes = [note];

  assert.throws(() => parseProject(JSON.stringify(project)));

  note.key = 60;
  note.duration = songTicks(project) + 1;

  assert.throws(() => parseProject(JSON.stringify(project)));

  note.duration = PPQ;

  project.tracks[0].notes.push({ ...note });
  assert.throws(() => parseProject(JSON.stringify(project)));
});
test('meter and tick conversion', () => {
  const project = session();

  project.timeSignature = [6, 8];

  assert.equal(barTicks(project), 2880);

  project.tracks[0].notes = [makeNote(60, 960, 960)];

  const plan = buildPlan(project);

  assert.equal(plan.events[0].time, .5);
  assert.equal(plan.events[1].time, 1);
  assert.equal(plan.end, 1.5);
});
test('tracks with identical instruments have independent lanes', () => {
  const project = session();

  project.tracks[0].notes = [makeNote(60, 0, PPQ)];

  const second = makeTrack(project.tracks[0].instrument);

  second.notes = [makeNote(60, 0, PPQ)];

  project.tracks.push(second);

  const plan = buildPlan(project);

  assert.equal(plan.lanes.length, 2);
  assert.notEqual(plan.events[0].lane, plan.events[1].lane);
});
test('overlapping same pitch gets a separate lane; other pitches can share', () => {
  const project = session();

  project.tracks[0].notes = [makeNote(60, 0, PPQ * 2), makeNote(60, PPQ, PPQ), makeNote(64, 0, PPQ)];

  const plan = buildPlan(project);

  assert.equal(plan.lanes.length, 2);
  assert.notEqual(plan.events.find(event => event.on && event.key === 60 && event.time === 0).lane, plan.events.find(event => event.on && event.key === 60 && event.time === .5).lane);
});
test('adjacent equal pitches reuse lane with note-off before note-on', () => {
  const project = session();

  project.tracks[0].notes = [makeNote(60, 0, PPQ), makeNote(60, PPQ, PPQ)];

  const plan = buildPlan(project);

  assert.equal(plan.lanes.length, 1);
  assert.deepEqual(plan.events.filter(event => event.time === .5).map(event => event.on), [false, true]);
});
test('deterministic repetition spans max offset without duplicating saved notes', () => {
  const project = session();

  project.tracks[0].notes = [makeNote(60, 0, PPQ)];
  project.tracks[0].sound.repetition = { voices: 4, offsetMs: 30, random: false };

  let plan = buildPlan(project);

  assert.equal(plan.lanes.length, 4);
  assert.deepEqual(plan.events.filter(event => event.on).map(event => Math.round(event.time * 1000)), [0, 10, 20, 30]);

  project.tracks[0].sound.repetition.random = true;
  plan = buildPlan(project);

  assert.deepEqual(buildPlan(project), plan);
  assert.ok(plan.events.filter(event => event.on).every(event => event.time >= 0 && event.time <= .03));
  assert.equal(project.tracks[0].notes.length, 1);
  assert.equal(random01(5, 'a', 1), random01(5, 'a', 1));
});
test('mute and solo resolve before planning', () => {
  const project = session();

  project.tracks[0].notes = [makeNote(60, 0, PPQ)];

  const drums = makeTrack(gm(0, 'Kit', true));

  drums.notes = [makeNote(36, 0, PPQ / 4)];
  drums.solo = true;

  project.tracks.push(drums);
  assert.equal(buildPlan(project).lanes[0].track.id, drums.id);

  drums.muted = true;

  assert.equal(buildPlan(project).lanes[0].track.id, project.tracks[0].id);
});
test('editor mapping preserves pitch and string without note duplication', () => {
  const guitar = { ...gm(24, 'Guitar'), layout: 'tablature' };
  const rows = rowsFor(guitar, []);
  const mapping = noteOnRow(rows[1], 5);

  assert.equal(mapping.key, 64);

  const note = { ...makeNote(64, 0, PPQ), ...mapping };

  assert.equal(rowForNote(rows, note), 1);
  assert.equal(rowForNote(rows, makeNote(64, 0, PPQ)), 0);
  assert.equal(layoutFor(gm(40, 'Violin')), 'keyboard');
  assert.ok(rowsFor(gm(0, 'Kit', true), []).some(row => row.key === 36 && row.label.includes('Kick')));
  assert.notEqual(patchId(gm(0, 'Piano')), patchId(gm(0, 'Kit', true)));
});
test('a project with three independent instruments round-trips and plans playback', () => {
  const project = createProject();

  project.tracks.push(
    makeTrack(gm(33, 'Fingered Bass')),
    makeTrack(gm(0, 'Standard Kit', true))
  );

  for (const track of project.tracks)
    track.notes.push(makeNote(track.instrument.isDrum ? 36 : 60, 0, PPQ));

  assert.equal(parseProject(JSON.stringify(project)).tracks.length, 3);
  assert.equal(buildPlan(project).lanes.length, 3);
  assert.equal(voiceSettings(project.tracks[0], 0).pitch, 0);
});

const { ChannelPool } = require(path.join(buildDirectory, 'audio/channels.js'));

function backend() {
  const listeners = new Map();

  return {
    currentTime: 0,
    midiChannels: [{}, {}],
    eventHandler: { addEvent: (event, id, callback) => listeners.set(id, callback), removeEvent: (event, id) => listeners.delete(id) },
    addNewChannel() {
      queueMicrotask(() => {
        this.midiChannels.push({});
        [...listeners.values()].forEach(callback => callback());
      });
    }
  };
}

test('channel allocation waits for worklet acknowledgment, reserves audition channel', async () => {
  const synth = backend();
  const pool = new ChannelPool(synth);
  const leased = await pool.acquire(3);

  assert.deepEqual(leased, [1, 2, 3]);
  assert.equal(synth.midiChannels.length, 4);
  assert.deepEqual(await pool.acquire(1), [4]);
});
test('released channels remain quarantined until scheduled events expire', async () => {
  const synth = backend();
  const pool = new ChannelPool(synth);

  assert.deepEqual(await pool.acquire(1), [1]);
  pool.release([1], 1);

  synth.currentTime = .5;

  assert.deepEqual(await pool.acquire(1), [2]);

  synth.currentTime = 1.1;

  assert.deepEqual(await pool.acquire(1), [1]);
});

const { buildScore, SCORE_STEP, DURATIONS } = require(path.join(buildDirectory, 'core/notation/measure.js'));
const { pitchFromSpelling, spellPitch, staffStep, bottomStep, spellingAtStep, clefFor } = require(path.join(buildDirectory, 'core/notation/pitch.js'));
const { buildClicks, clipLoop, RepeatingCursor, songSeconds } = require(path.join(buildDirectory, 'audio/transport.js'));

test('score quantization is display-only, including short off-grid notes', () => {
  const notes = [makeNote(60, 17, 107), makeNote(64, 1000, 601)];
  const original = JSON.stringify(notes);
  const score = buildScore(notes, PPQ * 4, 1);

  assert.equal(score.roundedCount, 2);
  assert.equal(JSON.stringify(notes), original);
  assert.ok(score.measures[0].voices.flat().every(segment => segment.duration % SCORE_STEP === 0));
});

test('equal timing becomes a chord and all measures are filled by rests', () => {
  const notes = [makeNote(60, PPQ, PPQ), makeNote(64, PPQ, PPQ), makeNote(67, PPQ, PPQ)];
  const score = buildScore(notes, PPQ * 4, 2);
  const firstVoice = score.measures[0].voices[0];

  assert.equal(firstVoice.find(segment => segment.notes.length).notes.length, 3);
  assert.ok(firstVoice.some(segment => !segment.notes.length));
  assert.ok(score.measures[1].voices[0].every(segment => !segment.notes.length));

  for (const measure of score.measures) {
    for (const voice of measure.voices)
      assert.equal(voice.reduce((sum, segment) => sum + segment.duration, 0), measure.duration);
  }
});

test('cross-bar notes retain their identity and receive incoming and outgoing ties', () => {
  const note = makeNote(67, PPQ * 3, PPQ * 2);
  const { measures } = buildScore([note], PPQ * 4, 2);
  const first = measures[0].voices[0].find(segment => segment.notes.length);
  const second = measures[1].voices[0].find(segment => segment.notes.length);

  assert.equal(first.notes[0].id, note.id);
  assert.equal(second.notes[0].id, note.id);
  assert.equal(first.tieTo, true);
  assert.equal(second.tieFrom, true);
  assert.equal(second.tieTo, false);
});

test('overlapping unequal durations and identical pitches use separate written voices', () => {
  const notes = [makeNote(60, 0, PPQ * 2), makeNote(60, 0, PPQ * 2), makeNote(64, PPQ, PPQ * 2)];
  const { measures } = buildScore(notes, PPQ * 4, 1);

  assert.equal(measures[0].voices.length, 3);
});

test('dotted quarter and compound-meter empty measures have exact written durations', () => {
  const note = makeNote(60, 0, PPQ * 1.5);
  const { measures } = buildScore([note], PPQ * 3, 2);
  const segment = measures[0].voices[0][0];

  assert.equal(DURATIONS.find(duration => duration.ticks === segment.duration).dots, 1);
  assert.equal(segment.duration, PPQ * 1.5);
  assert.equal(measures[1].voices[0][0].duration, PPQ * 3);
});

test('all supported meters produce complete, nonoverlapping written voices', () => {
  for (const denominator of [2, 4, 8, 16]) {
    for (let numerator = 1; numerator <= 12; numerator++) {
      const measureTicks = PPQ * 4 * numerator / denominator;
      const notes = [makeNote(60, 0, measureTicks * 2 - 1), makeNote(64, 13, 61)];
      const { measures } = buildScore(notes, measureTicks, 2);

      for (const measure of measures) {
        for (const voice of measure.voices) {
          let cursor = measure.start;

          for (const segment of voice) {
            assert.equal(segment.start, cursor);

            cursor += segment.duration;
          }

          assert.equal(cursor, measure.start + measure.duration);
        }
      }
    }
  }
});

test('enharmonic spelling and key signatures preserve the actual MIDI key', () => {
  assert.equal(pitchFromSpelling('db/4'), 61);
  assert.equal(pitchFromSpelling('c#/4'), 61);
  assert.equal(pitchFromSpelling('cb/4'), 59);
  assert.equal(spellPitch(makeNote(61, 0, PPQ), 'Db'), 'db/4');
  assert.equal(spellPitch(makeNote(61, 0, PPQ), 'D'), 'c#/4');
  assert.equal(spellPitch({ ...makeNote(61, 0, PPQ), notation: { spelling: 'db/4' } }, 'D'), 'db/4');
  assert.equal(spellingAtStep(staffStep('f/4'), '', 'G'), 'f#/4');
  assert.equal(pitchFromSpelling(spellingAtStep(staffStep('f/4'), 'n', 'G')), 65);
});

test('all 128 MIDI keys have valid spellings in every supported key', () => {
  const { KEY_SIGNATURES } = require(path.join(buildDirectory, 'core/notation/pitch.js'));

  for (const signature of KEY_SIGNATURES) {
    for (let key = 0; key < 128; key++)
      assert.equal(pitchFromSpelling(spellPitch(makeNote(key, 0, PPQ), signature)), key);
  }
});

test('staff geometry and automatic clefs map to the expected pitches', () => {
  assert.equal(staffStep('e/4'), bottomStep('treble'));
  assert.equal(staffStep('g/2'), bottomStep('bass'));
  assert.equal(staffStep('f/3'), bottomStep('alto'));
  assert.equal(clefFor(gm(42, 'Cello')), 'bass');
  assert.equal(clefFor(gm(41, 'Viola')), 'alto');
  assert.equal(clefFor(gm(0, 'Kit', true)), 'percussion');
});

test('legacy project files remain valid and key signature is optional', () => {
  const project = session();

  assert.deepEqual(parseProject(JSON.stringify(project)), project);

  project.keySignature = 'Eb';

  assert.deepEqual(parseProject(JSON.stringify(project)), project);

  project.keySignature = 'invalid';

  assert.throws(() => parseProject(JSON.stringify(project)));
});

test('metronome accents each bar and groups compound meter', () => {
  const project = session();

  project.bars = 2;

  assert.deepEqual(buildClicks(project).filter(click => click.accent).map(click => click.time), [0, 2]);

  project.timeSignature = [6, 8];

  assert.deepEqual(buildClicks(project), [
    { time: 0, accent: true }, { time: .75, accent: false },
    { time: 1.5, accent: true }, { time: 2.25, accent: false }
  ]);
});

test('loop clipping preserves nominal length and note-off before the next cycle', () => {
  const project = session();

  project.tracks[0].notes = [makeNote(60, PPQ * 3, PPQ)];
  project.tracks[0].sound.repetition = { voices: 2, offsetMs: 200, random: false };

  const plan = clipLoop(buildPlan(project), songSeconds(project));

  assert.equal(plan.end, 2);
  assert.ok(plan.events.every(event => event.time <= 2));
  assert.equal(plan.events.at(-1).on, false);

  const cursor = new RepeatingCursor([{ time: 0, on: true }, { time: 2, on: false }], 2, true);
  const observed = [];

  for (let index = 0; index < 4; index++) {
    observed.push([cursor.peek().time, cursor.peek().item.on]);
    cursor.advance();
  }

  assert.deepEqual(observed, [[0, true], [2, false], [2, true], [4, false]]);
});

test('nonlooping and empty transport cursors terminate safely', () => {
  const empty = new RepeatingCursor([], 2, true);

  assert.equal(empty.peek(), null);

  const cursor = new RepeatingCursor([{ time: .5 }], 2, false);

  assert.equal(cursor.peek().time, .5);
  cursor.advance();
  assert.equal(cursor.peek(), null);
});

test('loop clipping drops both events for repetitions starting beyond the boundary', () => {
  const project = session();

  project.tracks[0].notes = [makeNote(60, PPQ * 4 - 10, 10)];
  project.tracks[0].sound.repetition = { voices: 2, offsetMs: 200, random: false };

  const plan = clipLoop(buildPlan(project), songSeconds(project));

  assert.equal(plan.events.length, 2);
  assert.equal(plan.events[0].on, true);
  assert.equal(plan.events[1].on, false);
  assert.equal(plan.events[0].lane, plan.events[1].lane);
});

function soundFontFixture() {
  const buffer = new ArrayBuffer(16);
  const header = new DataView(buffer);

  header.setUint32(0, 0x52494646, false);
  header.setUint32(4, 8, true);
  header.setUint32(8, 0x7366626b, false);

  return buffer;
}

test('captured pattern preserves relative timing, duration and notation', () => {
  const instrument = { ...gm(24, 'Guitar'), layout: 'tablature' };
  const first = { ...makeNote(64, PPQ, PPQ), fingering: { string: 0 }, notation: { spelling: 'E4' } };
  const second = makeNote(67, PPQ * 3, PPQ / 2, 73);
  const notes = [first, second];
  const snapshot = structuredClone(notes);

  const pattern = capturePattern(notes, 'Riff', instrument);
  const inserted = insertPattern(pattern, PPQ * 4, PPQ * 8, instrument);

  assert.deepEqual(notes, snapshot);
  assert.equal(pattern.duration, PPQ * 2.5);
  assert.deepEqual(pattern.notes.map(note => note.start), [0, PPQ * 2]);
  assert.deepEqual(inserted.map(note => note.start), [PPQ * 4, PPQ * 6]);
  assert.deepEqual(inserted[0].fingering, first.fingering);
  assert.deepEqual(inserted[0].notation, first.notation);
  assert.equal(inserted[1].velocity, 73);
  assert.equal(new Set([...notes, ...pattern.notes, ...inserted].map(note => note.id)).size, 6);
});

test('pattern insertion rejects out-of-range placement and incompatible percussion', () => {
  const instrument = gm(0, 'Piano');
  const pattern = capturePattern([makeNote(60, 0, PPQ)], 'Theme', instrument);

  assert.throws(() => insertPattern(pattern, -1, PPQ * 4, instrument));
  assert.throws(() => insertPattern(pattern, PPQ * 4, PPQ * 4, instrument));
  assert.throws(() => insertPattern(pattern, 0, PPQ * 4, gm(0, 'Kit', true)));
  assert.equal(insertPattern(pattern, PPQ * 3, PPQ * 4, instrument).length, 1);
});

test('pattern insertion clears incompatible fingering without changing pitch', () => {
  const guitar = { ...gm(24, 'Guitar'), layout: 'tablature' };
  const note = { ...makeNote(64, 0, PPQ), fingering: { string: 0 } };
  const pattern = capturePattern([note], 'Guitar', guitar);
  const [inserted] = insertPattern(pattern, 0, PPQ * 4, gm(0, 'Piano'));

  assert.equal(inserted.key, note.key);
  assert.equal(inserted.fingering, undefined);
  assert.deepEqual(pattern.notes[0].fingering, note.fingering);
});

test('duplicate creates new IDs and retains gaps, fingering and note durations', () => {
  const first = { ...makeNote(60, PPQ, PPQ), fingering: { string: 1 } };
  const second = makeNote(64, PPQ * 3, PPQ);
  const notes = [first, second];
  const duplicates = duplicateNotes(notes, PPQ * 8);

  assert.deepEqual(duplicates.map(note => note.start), [PPQ * 4, PPQ * 6]);
  assert.deepEqual(duplicates[0].fingering, first.fingering);
  assert.equal(duplicates[0].duration, first.duration);
  assert.notEqual(duplicates[0].id, first.id);
  assert.throws(() => duplicateNotes(notes, PPQ * 6));
});

test('selection toggles without mutating the old selection', () => {
  const selection = ['first', 'second'];

  assert.deepEqual(toggleNote(selection, 'third'), ['first', 'second', 'third']);
  assert.deepEqual(toggleNote(selection, 'first'), ['second']);
  assert.deepEqual(selection, ['first', 'second']);
});

test('projects persist named patterns and never schedule their template notes', () => {
  const project = session();
  const track = project.tracks[0];

  track.notes = [makeNote(60, 0, PPQ)];
  project.patterns = [capturePattern(track.notes, 'Theme', track.instrument)];

  const restored = parseProject(JSON.stringify(project));

  assert.deepEqual(restored, project);
  assert.equal(buildPlan(restored).events.length, 2);
});

test('malformed pattern timing or duplicate template identities are rejected', () => {
  const project = session();
  const track = project.tracks[0];

  track.notes = [makeNote(60, 0, PPQ)];
  project.patterns = [capturePattern(track.notes, 'Theme', track.instrument)];
  project.patterns[0].notes[0].duration = PPQ + 1;

  assert.throws(() => parseProject(JSON.stringify(project)));

  project.patterns[0].notes[0].duration = PPQ;
  project.patterns[0].notes[0].id = track.notes[0].id;

  assert.throws(() => parseProject(JSON.stringify(project)));
});

test('same MIDI address in different SoundFonts has distinct stable identity', () => {
  const defaultPatch = gm(0, 'Piano');
  const customPatch = { ...defaultPatch, bankId: 'a'.repeat(64), name: 'Acoustic bass' };
  const anotherPatch = { ...customPatch, bankId: 'b'.repeat(64) };

  assert.notEqual(patchId(defaultPatch), patchId(customPatch));
  assert.notEqual(patchId(customPatch), patchId(anotherPatch));
  assert.equal(patchId(customPatch), patchId({ ...customPatch, name: 'Renamed', layout: 'tablature' }));

  const project = session();

  project.tracks.push(makeTrack(customPatch), makeTrack(anotherPatch));

  assert.deepEqual(parseProject(JSON.stringify(project)), project);
});

test('imported presets use a generic layout until explicitly configured', () => {
  const patch = { ...gm(0, 'Bass'), bankId: 'a'.repeat(64) };

  assert.equal(layoutFor(patch), 'keyboard');

  const customPatch = { ...patch, layout: 'tablature', tuning: [43, 38, 33, 28] };
  const rows = rowsFor(customPatch, []);

  assert.deepEqual(rows.slice(0, 4).map(row => row.key), [43, 38, 33, 28]);
  assert.equal(noteOnRow(rows[0], 5).key, 48);

  const project = session();

  project.tracks[0] = makeTrack(customPatch);

  assert.deepEqual(parseProject(JSON.stringify(project)), project);
});

test('custom drum kits expose every MIDI key instead of claiming GM drum names', () => {
  const instrument = { ...gm(0, 'Custom kit', true), bankId: 'a'.repeat(64) };
  const rows = rowsFor(instrument, []);

  assert.equal(rows.length, 128);
  assert.equal(rows[0].key, 0);
  assert.equal(rows[127].key, 127);
  assert.equal(rows[36].label, 'Drum · 36');
});

test('invalid SoundFont identities, tunings and percussion layout are rejected', () => {
  const project = session();
  const patch = project.tracks[0].instrument;

  patch.bankId = 'invalid';
  assert.throws(() => parseProject(JSON.stringify(project)));

  patch.bankId = 'a'.repeat(64);
  patch.tuning = [128];
  assert.throws(() => parseProject(JSON.stringify(project)));

  patch.tuning = [43, 38, 33, 28];
  patch.layout = 'percussion';
  assert.throws(() => parseProject(JSON.stringify(project)));
});

test('RIFF header guard rejects truncated or non-SoundFont data', () => {
  assert.doesNotThrow(() => validateSoundFont(soundFontFixture()));
  assert.throws(() => validateSoundFont(new ArrayBuffer(8)));

  const invalid = soundFontFixture();
  new DataView(invalid).setUint32(8, 0x57415645, false);

  assert.throws(() => validateSoundFont(invalid));
});

test('SoundFont identity is content-based, not filename-based', async () => {
  const buffer = soundFontFixture();
  const first = await readSoundFont(new File([buffer], 'first.sf2'));
  const renamed = await readSoundFont(new File([buffer], 'renamed.sf2'));

  assert.equal(first.id, renamed.id);
  assert.equal(first.id, await soundFontId(buffer));
  assert.equal(first.data.size, buffer.byteLength);

  new Uint8Array(buffer)[15] = 1;

  assert.notEqual(await soundFontId(buffer), first.id);
  await assert.rejects(() => readSoundFont(new File([buffer], 'archive.rar')));
});

function testBank(name) {
  const backend = {
    currentTime: 0,
    midiChannels: Array.from({ length: 4 }, () => ({})),
    eventHandler: { addEvent() {}, removeEvent() {} },
    addNewChannel() { throw Error('Test unexpectedly needed another channel'); }
  };

  return { name, pool: new ChannelPool(backend), backend };
}

test('bank channel allocation preserves lane order and quarantines each pool independently', async () => {
  const pianoBank = testBank('Piano bank');
  const bassBank = testBank('Bass bank');
  const leases = await acquireBankChannels([pianoBank, bassBank, pianoBank], () => 0, () => false);

  assert.deepEqual(leases.map(lease => [lease.bank.name, lease.channel]), [
    ['Piano bank', 1], ['Bass bank', 1], ['Piano bank', 2]
  ]);

  releaseBankChannels(leases, .5);

  assert.deepEqual(await pianoBank.pool.acquire(1), [3]);
  assert.deepEqual(await bassBank.pool.acquire(1), [2]);

  pianoBank.backend.currentTime = 1;
  bassBank.backend.currentTime = 1;

  assert.deepEqual(await pianoBank.pool.acquire(1), [1]);
  assert.deepEqual(await bassBank.pool.acquire(1), [1]);
});

test('cancelled multi-bank allocation releases partially allocated channels', async () => {
  const bank = testBank('Bank');
  let calls = 0;

  const leases = await acquireBankChannels([bank, bank], () => 0, () => ++calls > 1);

  assert.equal(leases, null);
  assert.deepEqual(await bank.pool.acquire(1), [1]);
});

test('multi-bank allocation rolls back earlier leases when a later bank fails', async () => {
  const firstBank = testBank('First');
  const failingBank = testBank('Full');

  await failingBank.pool.acquire(3);

  await assert.rejects(() => acquireBankChannels(
    [firstBank, failingBank],
    () => 0,
    () => false
  ));

  assert.deepEqual(await firstBank.pool.acquire(1), [1]);
});

function noteTiming(note) {
  return [note.start, note.duration];
}

function overlap(left, right) {
  return left.start < right.start + right.duration &&
    right.start < left.start + left.duration;
}

function assertCopyClear(placement, laneFor = note => note.key) {
  for (const copy of placement.inserted) {
    const conflict = placement.notes.find(note =>
      note.id !== copy.id && laneFor(note) === laneFor(copy) && overlap(copy, note)
    );

    assert.equal(conflict, undefined);
  }
}

test('trim copy stops at the next same-pitch note without altering existing notes', () => {
  const instrument = gm(0, 'Piano');
  const blocker = makeNote(60, 480, 480);
  const copy = makeNote(60, 0, 960);
  const placement = placeCopies([blocker], [copy], instrument);

  assert.deepEqual(noteTiming(placement.inserted[0]), [0, 480]);
  assert.equal(placement.notes[0], blocker);
  assert.equal(copy.duration, 960);
  assert.equal(placement.trimmedCopies, 1);
  assertCopyClear(placement);
});

test('trim copy clips a covered beginning and stops at the next blocker', () => {
  const instrument = gm(0, 'Piano');
  const blockers = [makeNote(60, 0, 240), makeNote(60, 600, 240)];
  const placement = placeCopies(blockers, [makeNote(60, 120, 840)], instrument);

  assert.deepEqual(noteTiming(placement.inserted[0]), [240, 360]);
  assertCopyClear(placement);
});

test('fully covered copies are skipped but touching endpoints and chords remain legal', () => {
  const instrument = gm(0, 'Piano');
  const existing = makeNote(60, 0, 480);
  const copies = [makeNote(60, 0, 480), makeNote(64, 0, 480), makeNote(60, 480, 480)];
  const placement = placeCopies([existing], copies, instrument);

  assert.equal(placement.skippedCopies, 1);
  assert.deepEqual(placement.inserted.map(note => note.id), copies.slice(1).map(note => note.id));
  assertCopyClear(placement);
});

test('a pasted note never trims or removes a sustained existing note', () => {
  const instrument = gm(0, 'Piano');
  const existing = makeNote(60, 0, 960);
  const copy = makeNote(60, 480, 960);

  const placement = placeCopies([existing], [copy], instrument);

  assert.equal(placement.notes[0], existing);
  assert.deepEqual(noteTiming(existing), [0, 960]);
  assert.deepEqual(noteTiming(placement.inserted[0]), [960, 480]);
  assertCopyClear(placement);
});

test('a copy spanning multiple existing notes is shortened without replacing any of them', () => {
  const instrument = gm(0, 'Piano');
  const next = makeNote(60, 480, 960);
  const covered = makeNote(60, 120, 240);
  const existing = [next, covered];

  const placement = placeCopies(existing, [makeNote(60, 0, 960)], instrument);

  assert.equal(placement.notes[0], next);
  assert.equal(placement.notes[1], covered);
  assert.deepEqual(noteTiming(placement.inserted[0]), [0, 120]);
  assertCopyClear(placement);
});

test('a note fully covered by a sustained existing note is skipped', () => {
  const instrument = gm(0, 'Piano');
  const sustained = makeNote(60, 0, 960);
  const placement = placeCopies([sustained], [makeNote(60, 240, 240)], instrument);

  assert.deepEqual(placement.notes, [sustained]);
  assert.equal(placement.notes[0], sustained);
  assert.equal(placement.skippedCopies, 1);
});

test('copies cannot overlap each other even if the source pattern contained overlaps', () => {
  const instrument = gm(0, 'Piano');
  const copies = [makeNote(60, 0, 960), makeNote(60, 480, 960), makeNote(60, 480, 240)];
  const placement = placeCopies([], copies, instrument);

  assert.deepEqual(placement.inserted.map(noteTiming), [[0, 960], [960, 480]]);
  assert.equal(placement.trimmedCopies, 1);
  assert.equal(placement.skippedCopies, 1);
  assertCopyClear(placement);
});

test('string collisions depend on the displayed string rather than only the MIDI pitch', () => {
  const instrument = { ...gm(24, 'Guitar'), layout: 'tablature' };
  const existing = { ...makeNote(64, 0, 960), fingering: { string: 0 } };
  const copies = [
    { ...makeNote(67, 0, 480), fingering: { string: 0 } },
    { ...makeNote(64, 0, 480), fingering: { string: 1 } }
  ];
  const placement = placeCopies([existing], copies, instrument);

  assert.equal(placement.skippedCopies, 1);
  assert.equal(placement.inserted[0].id, copies[1].id);
  assertCopyClear(placement, note => note.fingering.string);
});

test('drums block copies on the same drum but not simultaneous different drums', () => {
  const instrument = gm(0, 'Drums', true);
  const kick = makeNote(36, 0, 480);
  const placement = placeCopies([kick], [makeNote(36, 0, 480), makeNote(42, 0, 480)], instrument);

  assert.deepEqual(placement.inserted.map(note => note.key), [42]);
  assertCopyClear(placement);
});

test('paste uses the current marker rather than the original or stale insertion position', () => {
  const instrument = gm(0, 'Piano');
  const source = [makeNote(60, 240, 240), makeNote(64, 720, 240)];
  const pattern = capturePattern(source, 'Phrase', instrument);

  const first = pasteAtMarker(source, pattern, 1200, 3840, instrument);
  const second = pasteAtMarker(first.notes, pattern, 2160, 3840, instrument);

  assert.deepEqual(first.inserted.map(noteTiming), [[1200, 240], [1680, 240]]);
  assert.deepEqual(second.inserted.map(noteTiming), [[2160, 240], [2640, 240]]);
  assert.equal(first.notes[0], source[0]);
  assert.equal(first.notes[1], source[1]);
  assertCopyClear(second);
});

test('paste at the marker protects the next note and permits chords and touching endpoints', () => {
  const instrument = gm(0, 'Piano');
  const source = makeNote(60, 0, 960);
  const pattern = capturePattern([source], 'Phrase', instrument);
  const blocker = makeNote(60, 1440, 480);
  const harmony = makeNote(64, 960, 960);
  const existing = [source, blocker, harmony];

  const placement = pasteAtMarker(existing, pattern, 960, 3840, instrument);

  assert.deepEqual(placement.inserted.map(noteTiming), [[960, 480]]);
  assert.deepEqual(placement.notes.slice(0, existing.length), existing);
  assertCopyClear(placement);
});

test('paste and duplicate can opt into clipping at the arrangement boundary', () => {
  const instrument = gm(0, 'Piano');
  const note = makeNote(60, 0, 960);
  const pattern = capturePattern([note], 'Phrase', instrument);
  const copies = insertPattern(pattern, 720, 960, instrument, true);
  const duplicates = duplicateNotes([note], 1200, true);

  assert.deepEqual(copies.map(noteTiming), [[720, 240]]);
  assert.deepEqual(duplicates.map(noteTiming), [[960, 240]]);
  assert.deepEqual(duplicateNotes([note], 960, true), []);
});

test('marker paste clips at arrangement end, preserves fresh identities and serializes', () => {
  const project = session();
  const track = project.tracks[0];
  const source = makeNote(60, 0, 480);
  const end = songTicks(project);

  track.notes = [source];

  const pattern = capturePattern([source], 'Phrase', track.instrument);
  const placement = pasteAtMarker(track.notes, pattern, end - 120, end, track.instrument);

  assert.equal(new Set(placement.notes.map(note => note.id)).size, 2);
  assert.deepEqual(placement.inserted.map(noteTiming), [[end - 120, 120]]);
  assert.equal(track.notes.length, 1);

  track.notes = placement.notes;

  assert.deepEqual(parseProject(JSON.stringify(project)), project);
  assert.throws(() => pasteAtMarker(track.notes, pattern, end, end, track.instrument), /playback marker/);
});

test('copy collision rules leave unrelated existing overlaps unchanged', () => {
  const instrument = gm(0, 'Piano');
  const existing = [makeNote(60, 0, 960), makeNote(60, 480, 960)];
  const placement = placeCopies(existing, [makeNote(64, 0, 960)], instrument);

  assert.deepEqual(placement.notes.slice(0, 2), existing);
  assertCopyClear(placement);
});

const { TempoMap, setTempoAt } = require(path.join(buildDirectory, 'core/tempo.js'));
const { playbackWindow, windowEvents, windowClicks, WindowCursor, positionAtElapsed } = require(path.join(buildDirectory, 'audio/transport.js'));
const { resolveNoteEdits } = require(path.join(buildDirectory, 'core/composition.js'));
const { exportMidi, variableLength } = require(path.join(buildDirectory, 'export/midi.js'));
const { exportMusicXml } = require(path.join(buildDirectory, 'export/musicxml.js'));
const { pcmWav } = require(path.join(buildDirectory, 'export/wav.js'));

function near(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} should equal ${expected}`);
}

test('tempo map integrates multiple changes and inverts seconds to ticks', () => {
  let project = session();

  project = setTempoAt(project, PPQ, 60);
  project = setTempoAt(project, PPQ * 3, 240);

  const tempo = new TempoMap(project);

  near(tempo.secondsAt(PPQ), .5);
  near(tempo.secondsAt(PPQ * 2), 1.5);
  near(tempo.duration, 2.75);

  for (let tick = 0; tick <= PPQ * 4; tick += 17)
    near(tempo.tickAt(tempo.secondsAt(tick)), tick);
});

test('tempo map changes persist, replace, and remove without changing the note data', () => {
  let project = session();
  const note = makeNote(60, 0, PPQ);

  project.tracks[0].notes.push(note);
  project = setTempoAt(project, PPQ, 60);
  project = setTempoAt(project, PPQ, 90);
  project = setTempoAt(project, PPQ * 2, 130);
  project = setTempoAt(project, PPQ, null);
  project = setTempoAt(project, 0, 100);

  assert.deepEqual(project.tempoChanges, [{ tick: PPQ * 2, bpm: 130 }]);
  assert.equal(project.bpm, 100);
  assert.equal(project.tracks[0].notes[0], note);
  assert.deepEqual(parseProject(JSON.stringify(project)), project);
});

test('invalid tempo markers are rejected by editing and import', () => {
  const project = session();

  assert.throws(() => setTempoAt(project, -1, 120));
  assert.throws(() => setTempoAt(project, songTicks(project), 120));
  assert.throws(() => setTempoAt(project, PPQ, 0));

  project.tempoChanges = [{ tick: PPQ, bpm: 120 }, { tick: PPQ, bpm: 90 }];
  assert.throws(() => parseProject(JSON.stringify(project)));

  project.tempoChanges = [{ tick: PPQ * 2, bpm: 120 }, { tick: PPQ, bpm: 90 }];
  assert.throws(() => parseProject(JSON.stringify(project)));

  project.tempoChanges = [{ tick: songTicks(project), bpm: 120 }];
  assert.throws(() => parseProject(JSON.stringify(project)));
});

test('note durations and metronome follow the same tempo map', () => {
  const project = setTempoAt(session(), PPQ, 60);

  project.tracks[0].notes = [makeNote(60, PPQ / 2, PPQ)];

  const plan = buildPlan(project);
  const clicks = buildClicks(project);

  near(plan.events[0].time, .25);
  near(plan.events[1].time, 1);
  assert.deepEqual(clicks.map(click => click.time), [0, .5, 1.5, 2.5]);
  near(plan.end, 3.5);
});

test('seeking retriggers a held note and preserves its remaining duration', () => {
  const project = session();

  project.tracks[0].notes = [makeNote(60, 0, PPQ * 3)];

  const plan = buildPlan(project);
  const events = windowEvents(plan.events, .5, 2);

  assert.deepEqual(events.map(event => [event.time, event.on]), [[0, true], [1, false]]);
  assert.equal(events[0].velocity, 100);
  assert.equal(plan.events[0].time, 0);
});

test('notes ending exactly at the seek boundary are not retriggered', () => {
  const project = session();

  project.tracks[0].notes = [makeNote(60, 0, PPQ), makeNote(60, PPQ, PPQ)];

  const plan = buildPlan(project);
  const events = windowEvents(plan.events, .5, 1.5);

  assert.deepEqual(events.map(event => [event.time, event.key, event.on]), [[0, 60, true], [.5, 60, false]]);
});

test('window releases each sustained lane at the loop boundary', () => {
  const project = session();

  project.tracks[0].notes = [makeNote(60, 0, PPQ * 3), makeNote(60, PPQ / 2, PPQ * 3)];

  const plan = buildPlan(project);
  const events = windowEvents(plan.events, .5, 1);

  assert.equal(events.length, 4);
  assert.equal(new Set(events.filter(event => event.on).map(event => event.lane)).size, 2);
  assert.ok(events.filter(event => !event.on).every(event => event.time === .5));
});

test('loop first pass may start in the middle before repeating the entire region', () => {
  const project = session();
  const region = playbackWindow(project, {
    loop: true, metronome: true, startTick: PPQ * 2, loopStart: PPQ, loopEnd: PPQ * 3
  }, 2);
  const clicks = buildClicks(project);
  const first = windowClicks(clicks, region.start, region.end);
  const repeated = windowClicks(clicks, region.loopStart, region.end);
  const cursor = new WindowCursor(first, repeated, region);
  const times = [];

  for (let index = 0; index < 5; index++) {
    times.push(cursor.peek().time);
    cursor.advance();
  }

  assert.deepEqual(times, [0, .5, 1, 1.5, 2]);
  near(positionAtElapsed(region, .25), 1.25);
  near(positionAtElapsed(region, .5), .5);
  near(positionAtElapsed(region, 1.75), .75);
});

test('nonlooping window begins at requested tick and stops at song end', () => {
  const project = session();
  const region = playbackWindow(project, { loop: false, metronome: false, startTick: PPQ }, 2);
  const cursor = new WindowCursor([{ time: 0 }], [{ time: 0 }], region);

  assert.equal(cursor.peek().time, 0);
  cursor.advance();
  assert.equal(cursor.peek(), null);
  near(positionAtElapsed(region, 10), 2);
});

test('ordinary placement resolver protects existing notes', () => {
  const instrument = gm(0, 'Piano');
  const existing = makeNote(60, PPQ, PPQ);
  const moving = makeNote(60, 0, PPQ / 2);
  const proposed = { ...moving, duration: PPQ * 1.5 };
  const previous = [moving, existing];

  const protect = resolveNoteEdits(previous, [proposed, existing], instrument);

  assert.equal(protect.find(note => note.id === moving.id).duration, PPQ);
  assert.equal(protect.find(note => note.id === existing.id).duration, PPQ);
  assert.equal(protect.find(note => note.id === existing.id), existing);
});

test('ordinary placement restores a completely blocked note edit', () => {
  const instrument = gm(0, 'Piano');
  const moving = makeNote(60, 0, PPQ);
  const existing = makeNote(60, PPQ, PPQ);
  const previous = [moving, existing];

  const moved = resolveNoteEdits(previous, [{ ...moving, start: PPQ }, existing], instrument);

  assert.deepEqual(moved, previous);
});

test('editing velocity or deleting notes does not normalize existing overlaps', () => {
  const instrument = gm(0, 'Piano');
  const notes = [makeNote(60, 0, PPQ * 2), makeNote(60, PPQ, PPQ)];
  const proposed = [{ ...notes[0], velocity: 50 }, notes[1]];

  assert.deepEqual(resolveNoteEdits(notes, proposed, instrument), proposed);
  assert.deepEqual(resolveNoteEdits(notes, [notes[1]], instrument), [notes[1]]);
});

test('new notes respect collisions while chords remain legal', () => {
  const instrument = gm(0, 'Piano');
  const existing = makeNote(60, 0, PPQ);
  const copies = [makeNote(60, 0, PPQ), makeNote(64, 0, PPQ)];
  const result = resolveNoteEdits([existing], [existing, ...copies], instrument);

  assert.deepEqual(result.map(note => note.key), [60, 64]);
});

// A small independent decoder checks SMF chunk boundaries and delta times.
function decodeMidi(file) {
  const bytes = Buffer.from(file);
  const trackCount = bytes.readUInt16BE(10);
  const tracks = [];
  let offset = 14;

  function readDelta() {
    let value = 0;
    let byte;

    do {
      byte = bytes[offset++];
      value = value * 128 + (byte & 127);
    } while (byte & 128);

    return value;
  }

  for (let index = 0; index < trackCount; index++) {
    assert.equal(bytes.toString('ascii', offset, offset + 4), 'MTrk');

    const length = bytes.readUInt32BE(offset + 4);
    const end = offset + 8 + length;
    const events = [];

    offset += 8;
    let tick = 0;

    while (offset < end) {
      tick += readDelta();

      const status = bytes[offset++];

      if (status === 255) {
        const type = bytes[offset++];
        const size = readDelta();
        const data = [...bytes.subarray(offset, offset + size)];

        offset += size;
        events.push({ tick, status, type, data });
      } else {
        const size = (status & 240) === 192 ? 1 : 2;
        const data = [...bytes.subarray(offset, offset + size)];

        offset += size;
        events.push({ tick, status, data });
      }
    }

    assert.equal(offset, end);
    assert.equal(events.at(-1).type, 47);
    tracks.push(events);
  }

  assert.equal(offset, bytes.length);

  return tracks;
}

test('MIDI variable-length values encode standard boundary cases', () => {
  assert.deepEqual(variableLength(0), [0]);
  assert.deepEqual(variableLength(127), [127]);
  assert.deepEqual(variableLength(128), [129, 0]);
  assert.deepEqual(variableLength(16384), [129, 128, 0]);
  assert.throws(() => variableLength(-1));
});

test('MIDI export includes header, exact ticks, meter, key and tempo changes', () => {
  const project = setTempoAt(session(), PPQ, 60);

  project.keySignature = 'Eb';
  project.tracks[0].notes = [makeNote(60, 137, 333, 87)];

  const file = Buffer.from(exportMidi(project));
  const tracks = decodeMidi(file);

  assert.equal(file.toString('ascii', 0, 4), 'MThd');
  assert.equal(file.readUInt16BE(8), 1);
  assert.equal(file.readUInt16BE(12), PPQ);
  assert.deepEqual(tracks[0].filter(event => event.type === 81).map(event => [event.tick, event.data]), [
    [0, [7, 161, 32]], [PPQ, [15, 66, 64]]
  ]);
  assert.deepEqual(tracks[0].find(event => event.type === 89).data, [253, 0]);
  assert.deepEqual(tracks[1].filter(event => [128, 144].includes(event.status & 240)).map(event => [event.tick, event.status, event.data]), [
    [137, 144, [60, 87]], [470, 128, [60, 0]]
  ]);
});

test('MIDI independently allocates melodic tracks, overlaps and multiple drum kits', () => {
  const project = session();
  const piano = project.tracks[0];
  const bass = makeTrack(gm(33, 'Bass'));
  const drums = makeTrack(gm(0, 'Drums', true));
  const secondKit = makeTrack(gm(8, 'Second kit', true));

  piano.notes = [makeNote(60, 0, PPQ), makeNote(60, PPQ / 2, PPQ)];
  bass.notes = [makeNote(36, 0, PPQ)];
  drums.notes = [makeNote(36, 0, PPQ)];
  secondKit.notes = [makeNote(38, 0, PPQ)];
  project.tracks.push(bass, drums, secondKit);

  const tracks = decodeMidi(exportMidi(project)).slice(1);
  const channels = tracks.map(events => ({
    port: events.find(event => event.type === 33).data[0],
    channel: events.find(event => (event.status & 240) === 192).status & 15
  }));

  assert.deepEqual(channels, [
    { port: 0, channel: 0 }, { port: 0, channel: 1 }, { port: 0, channel: 2 },
    { port: 0, channel: 9 }, { port: 1, channel: 9 }
  ]);
});

test('MusicXML includes escaped titles, score parts, chords, ties and tempo directions', () => {
  let project = session();

  project.bars = 2;
  project = setTempoAt(project, PPQ * 4, 90);
  project.name = 'Strings & <piano>';
  project.tracks[0].notes = [makeNote(60, PPQ * 3, PPQ * 2), makeNote(64, PPQ * 3, PPQ * 2)];

  const xml = exportMusicXml(project);

  assert.match(xml, /<score-partwise version="4.0">/);
  assert.match(xml, /Strings &amp; &lt;piano&gt;/);
  assert.match(xml, /<divisions>960<\/divisions>/);
  assert.match(xml, /<chord\/>/);
  assert.match(xml, /<tie type="start"\/>/);
  assert.match(xml, /<tie type="stop"\/>/);
  assert.match(xml, /<sound tempo="90"\/>/);
});

test('MusicXML preserves stable voice numbers and percussion MIDI identities', () => {
  const project = session();
  const piano = project.tracks[0];
  const drums = makeTrack(gm(0, 'Drums', true));

  project.bars = 2;
  piano.notes = [makeNote(60, 0, PPQ * 4), makeNote(64, PPQ, PPQ * 5)];
  drums.notes = [makeNote(36, 0, PPQ)];
  project.tracks.push(drums);

  const score = buildScore(piano.notes, PPQ * 4, 2);
  const xml = exportMusicXml(project);

  assert.deepEqual(score.measures[0].voiceNumbers, [1, 2]);
  assert.deepEqual(score.measures[1].voiceNumbers, [2]);
  assert.match(xml, /<backup><duration>3840<\/duration><\/backup>/);
  assert.match(xml, /<unpitched>/);
  assert.match(xml, /<midi-unpitched>37<\/midi-unpitched>/);
  assert.match(xml, /<instrument id="P2-D36"\/>/);
});

test('PCM WAV writer has a correct stereo header and exact sample bytes', async () => {
  const samples = new ArrayBuffer(8);
  const view = new DataView(samples);

  view.setInt16(0, -32768, true);
  view.setInt16(2, 32767, true);

  const blob = pcmWav([samples], 48000, 2);
  const bytes = Buffer.from(await blob.arrayBuffer());

  assert.equal(bytes.toString('ascii', 0, 4), 'RIFF');
  assert.equal(bytes.readUInt32LE(4), 44);
  assert.equal(bytes.toString('ascii', 8, 12), 'WAVE');
  assert.equal(bytes.readUInt16LE(22), 2);
  assert.equal(bytes.readUInt32LE(24), 48000);
  assert.equal(bytes.readUInt16LE(34), 16);
  assert.equal(bytes.readUInt32LE(40), 8);
  assert.equal(bytes.readInt16LE(44), -32768);
  assert.equal(bytes.readInt16LE(46), 32767);
  assert.throws(() => pcmWav([samples], 48000, 3));
});

test('PCM recorder captures exact frames across worklet blocks and stays silent at output', () => {
  const vm = require('node:vm');
  const fs = require('node:fs');
  const messages = [];
  let Recorder;

  const context = vm.createContext({
    AudioWorkletProcessor: class {
      constructor() {
        this.port = { postMessage: message => messages.push(message) };
      }
    },
    registerProcessor: (name, processor) => { Recorder = processor; },
    currentFrame: 0
  });
  const source = fs.readFileSync(path.resolve(__dirname, '../public/audio/pcm-recorder.js'), 'utf8');

  vm.runInContext(source, context);

  const recorder = new Recorder();
  recorder.port.onmessage({ data: { firstFrame: 25, frames: 16500 } });

  for (let frame = 0; frame < 16768; frame += 128) {
    context.currentFrame = frame;

    const left = new Float32Array(128).fill(.5);
    const right = new Float32Array(128).fill(-.5);
    const output = new Float32Array(128);

    recorder.process([[left, right]], [[output]]);
    assert.ok(output.every(sample => sample === 0));
  }

  const chunks = messages.filter(message => message.chunk).map(message => Buffer.from(message.chunk));
  const data = Buffer.concat(chunks);

  assert.equal(data.length, 16500 * 4);
  assert.equal(data.readInt16LE(0), 16384);
  assert.equal(data.readInt16LE(2), -16384);
  assert.equal(messages.filter(message => message.done).length, 1);
});


test('marker paste rounds fractional clock ticks once and works at tick zero', () => {
  const instrument = gm(0, 'Piano');
  const pattern = capturePattern([makeNote(60, 240, 240)], 'Phrase', instrument);
  const start = pasteAtMarker([], pattern, 0, 3840, instrument);
  const paused = pasteAtMarker([], pattern, 960.6, 3840, instrument);

  assert.deepEqual(start.inserted.map(noteTiming), [[0, 240]]);
  assert.deepEqual(paused.inserted.map(noteTiming), [[961, 240]]);
});

test('marker paste uses only the destination track for overlap checks', () => {
  const instrument = gm(0, 'Piano');
  const source = makeNote(60, 960, 480);
  const pattern = capturePattern([source], 'Phrase', instrument);

  const destination = pasteAtMarker([], pattern, 960, 3840, instrument);

  assert.deepEqual(destination.inserted.map(noteTiming), [[960, 480]]);
  assert.notEqual(destination.inserted[0].id, source.id);
});

test('rectangle selection includes intersecting note lengths and is independent of drag direction', () => {
  const instrument = gm(0, 'Piano');
  const sustained = makeNote(64, 0, 960);
  const middle = makeNote(62, 480, 240);
  const wrongRow = makeNote(60, 480, 240);
  const rightEdge = makeNote(64, 960, 240);
  const leftEdge = makeNote(63, 0, 240);
  const notes = [sustained, middle, wrongRow, rightEdge, leftEdge];

  const first = { tick: 240, row: 127 - 64 + 0.2 };
  const last = { tick: 960, row: 127 - 62 + 0.8 };
  const expected = [sustained.id, middle.id];

  assert.deepEqual(notesInRectangle(notes, instrument, first, last), expected);
  assert.deepEqual(notesInRectangle(notes, instrument, last, first), expected);
});

test('rectangle selection uses displayed guitar strings rather than pitch', () => {
  const instrument = { ...gm(24, 'Guitar'), layout: 'tablature' };
  const firstString = { ...makeNote(64, 240, 240), fingering: { string: 0 } };
  const secondString = { ...makeNote(64, 240, 240), fingering: { string: 1 } };
  const notes = [firstString, secondString];

  const selected = notesInRectangle(notes, instrument, { tick: 0, row: 1.1 }, { tick: 720, row: 1.9 });

  assert.deepEqual(selected, [secondString.id]);
});

test('rectangle selection uses named percussion rows', () => {
  const instrument = gm(0, 'Drums', true);
  const kick = makeNote(36, 0, 480);
  const snare = makeNote(38, 0, 480);
  const notes = [kick, snare];
  const row = rowForNote(rowsFor(instrument, notes), snare);

  const selected = notesInRectangle(notes, instrument, { tick: 0, row: row + 0.1 }, { tick: 480, row: row + 0.9 });

  assert.deepEqual(selected, [snare.id]);
});

const { MIN_COPY_TICKS } = require(path.join(buildDirectory, 'core/composition.js'));
const { DEFAULT_PREFERENCES, normalizePreferences } = require(path.join(buildDirectory, 'core/preferences.js'));
const { createBackup, restoreBackup, expiredBackups, backupOrder, shouldCheckpoint, BACKUP_LIMIT, BACKUP_INTERVAL_MS } = require(path.join(buildDirectory, 'core/recovery.js'));

// The threshold applies to the actual surviving copy, including clipping at the
// arrangement boundary, not to the existing note or the original pattern.
test('paste skips collision fragments shorter than half a sixteenth note', () => {
  const instrument = gm(0, 'Piano');
  const existing = makeNote(60, MIN_COPY_TICKS - 1, PPQ);
  const pattern = capturePattern([makeNote(60, 0, PPQ)], 'Phrase', instrument);

  const placement = pasteAtMarker([existing], pattern, 0, PPQ * 4, instrument);

  assert.equal(MIN_COPY_TICKS, 120);
  assert.equal(placement.skippedCopies, 1);
  assert.deepEqual(placement.inserted, []);
  assert.deepEqual(placement.notes, [existing]);
  assert.equal(placement.notes[0], existing);
});

test('paste keeps a surviving copy exactly at the minimum duration', () => {
  const instrument = gm(0, 'Piano');
  const existing = makeNote(60, MIN_COPY_TICKS, PPQ);
  const pattern = capturePattern([makeNote(60, 0, PPQ)], 'Phrase', instrument);

  const placement = pasteAtMarker([existing], pattern, 0, PPQ * 4, instrument);

  assert.equal(placement.inserted[0].duration, MIN_COPY_TICKS);
  assert.equal(placement.trimmedCopies, 1);
  assert.equal(placement.skippedCopies, 0);
});

test('paste drops tiny trailing fragments and tiny originals but keeps longer chord notes', () => {
  const instrument = gm(0, 'Piano');
  const existing = makeNote(60, 0, PPQ - 30);
  const copies = [makeNote(60, 0, PPQ), makeNote(62, 0, 60), makeNote(64, 0, PPQ)];

  const placement = placeCopies([existing], copies, instrument);

  assert.deepEqual(placement.inserted.map(note => note.key), [64]);
  assert.equal(placement.skippedCopies, 2);
});

test('paste and duplicate skip tiny fragments clipped at the arrangement end', () => {
  const instrument = gm(0, 'Piano');
  const totalTicks = PPQ * 4;
  const pattern = capturePattern([makeNote(60, 0, PPQ)], 'Phrase', instrument);
  const placement = pasteAtMarker([], pattern, totalTicks - 119, totalTicks, instrument);

  assert.equal(placement.inserted.length, 0);

  const source = makeNote(60, totalTicks - PPQ - 60, PPQ);
  const duplicates = duplicateNotes([source], totalTicks, true);

  assert.equal(duplicates[0].duration, 60);
  assert.equal(placeCopies([source], duplicates, instrument).inserted.length, 0);
});

test('the copy threshold does not delete deliberate short notes or ordinary edits', () => {
  const instrument = gm(0, 'Piano');
  const short = makeNote(60, 0, 60);
  const moved = { ...short, start: 120 };

  assert.deepEqual(resolveNoteEdits([], [short], instrument), [short]);
  assert.deepEqual(resolveNoteEdits([short], [moved], instrument), [moved]);
});

test('view preferences reject invalid values and clamp zoom and widths', () => {
  assert.deepEqual(normalizePreferences(null), DEFAULT_PREFERENCES);
  assert.deepEqual(normalizePreferences({ theme: 'bad', zoom: 900, tracksWidth: -10, soundWidth: NaN }), {
    theme: 'dark', zoom: 400, scoreZoom: 100, arrangementZoom: 100, tracksWidth: 160, soundWidth: 236
  });
  assert.equal(normalizePreferences({ theme: 'system', zoom: 50 }).theme, 'system');
});

test('recovery snapshots preserve the complete independent project', () => {
  const project = session();
  const note = makeNote(60, 0, PPQ);

  project.tracks[0].notes = [note];

  const backup = createBackup(project, 1000);
  const restored = restoreBackup(backup);

  project.tracks[0].notes[0].velocity = 10;

  assert.equal(restored.tracks[0].notes[0].velocity, 100);
  assert.equal(backup.name, project.name);
  assert.equal(backup.createdAt, 1000);
  assert.throws(() => restoreBackup({ ...backup, data: '{' }));
});

test('recovery keeps the ten most recent checkpoints without mutating its input', () => {
  const project = session();
  const backups = Array.from({ length: BACKUP_LIMIT + 3 }, (_, index) => createBackup(project, index));
  const oldest = backups.slice(0, 3).map(backup => backup.id);
  const expired = expiredBackups(backups);

  assert.deepEqual(new Set(expired), new Set(oldest));
  assert.equal(backupOrder(backups)[0].createdAt, BACKUP_LIMIT + 2);
  assert.equal(backups[0].createdAt, 0);
});

test('automatic recovery skips identical and too-frequent snapshots; manual checkpoints bypass interval', () => {
  const project = session();
  const previous = createBackup(project, 0);
  const unchanged = createBackup(project, BACKUP_INTERVAL_MS * 2);

  assert.equal(shouldCheckpoint(previous, unchanged, true), false);

  project.name = 'Edited';

  const early = createBackup(project, BACKUP_INTERVAL_MS - 1);
  const due = createBackup(project, BACKUP_INTERVAL_MS);

  assert.equal(shouldCheckpoint(undefined, early), true);
  assert.equal(shouldCheckpoint(previous, early), false);
  assert.equal(shouldCheckpoint(previous, early, true), true);
  assert.equal(shouldCheckpoint(previous, due), true);
});

const { loadPreferences, savePreferences } = require(path.join(buildDirectory, 'storage/preferences.js'));

test('preferences survive reload independently of project storage and tolerate invalid JSON', () => {
  const previousStorage = global.localStorage;
  const values = new Map([['music-studio-v1-project', 'existing project']]);

  global.localStorage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value)
  };

  try {
    assert.deepEqual(loadPreferences(), DEFAULT_PREFERENCES);

    const preferences = { ...DEFAULT_PREFERENCES, theme: 'light', zoom: 150 };

    savePreferences(preferences);

    assert.deepEqual(loadPreferences(), preferences);
    assert.equal(values.get('music-studio-v1-project'), 'existing project');

    values.set('music-studio-view-preferences', '{');

    assert.deepEqual(loadPreferences(), DEFAULT_PREFERENCES);
  } finally {
    if (previousStorage === undefined)
      delete global.localStorage;
    else
      global.localStorage = previousStorage;
  }
});


const { MAX_PROJECT_BARS, MAX_PROJECT_TICKS } = require(path.join(buildDirectory, 'core/project.js'));
const { rulerMarks, visibleGridTicks } = require(path.join(buildDirectory, 'core/timeline.js'));

test('long projects and patterns use the same persistent timing limit', () => {
  const project = createProject();
  project.bars = MAX_PROJECT_BARS;
  project.timeSignature = [12, 2];
  project.tracks[0].notes = [makeNote(60, MAX_PROJECT_TICKS - PPQ, PPQ)];
  project.patterns = [{ id: 'long-pattern', name: 'Long pattern', percussion: false,
    duration: MAX_PROJECT_TICKS, notes: [makeNote(60, MAX_PROJECT_TICKS - PPQ, PPQ)] }];

  assert.equal(songTicks(project), MAX_PROJECT_TICKS);
  assert.deepEqual(parseProject(JSON.stringify(project)), project);

  project.bars++;

  assert.throws(() => parseProject(JSON.stringify(project)), /numeric project field/);
});

test('long arrangement ruler uses bounded labels with the exact total bar span', () => {
  assert.deepEqual(rulerMarks(4), [0, 1, 2, 3].map(bar => ({ bar, length: 1 })));

  for (const bars of [111, 148, 512, MAX_PROJECT_BARS]) {
    const marks = rulerMarks(bars);

    assert.ok(marks.length <= 16);
    assert.equal(marks[0].bar, 0);
    assert.equal(marks.reduce((sum, mark) => sum + mark.length, 0), bars);
    assert.equal(marks.at(-1).bar + marks.at(-1).length, bars);
  }
});

test('long grid renders viewport divisions with stable absolute coordinates', () => {
  const spacing = PPQ / 8;
  const pixelsPerTick = 60 / PPQ;
  const labelWidth = 130;
  const viewportWidth = 1000;
  const scrollLeft = labelWidth + 4000 * 4 * PPQ * pixelsPerTick;
  const totalTicks = MAX_PROJECT_BARS * 4 * PPQ;
  const ticks = visibleGridTicks(totalTicks, spacing, pixelsPerTick, labelWidth, scrollLeft, viewportWidth);

  assert.ok(ticks.length < 300);
  assert.ok(ticks.every(tick => tick % spacing === 0));
  assert.ok(ticks.includes(4000 * 4 * PPQ));
  assert.ok(ticks.at(-1) * pixelsPerTick + labelWidth >= scrollLeft + viewportWidth);
  assert.equal(visibleGridTicks(totalTicks, spacing, pixelsPerTick, labelWidth, 0, viewportWidth)[0], 0);
  assert.equal(visibleGridTicks(totalTicks, spacing, pixelsPerTick, labelWidth, totalTicks * pixelsPerTick + labelWidth - viewportWidth, viewportWidth).at(-1), totalTicks);
});


test('duplicating an instrument creates independent note, arrangement, tuning and automation data', () => {
  const project = session();
  const track = project.tracks[0];
  track.instrument = { ...gm(24, 'Guitar'), tuning: [40, 45, 50, 55, 59, 64], layout: 'tablature' };
  track.notes = [{ ...makeNote(64, 0, 7), fingering: { string: 5 }, notation: { spelling: 'E', voice: 1 } }];
  track.sections = [{ id: 'original-section', name: 'Intro', start: 0, duration: PPQ }];
  track.automation = [{ parameter: 'volume', tick: 0, value: 9.421421556107922, curve: 'smooth' }];
  track.editorBars = 5;
  track.muted = true;
  track.solo = true;
  const copy = duplicateTrack(track);

  assert.notEqual(copy.id, track.id);
  assert.notEqual(copy.notes[0].id, track.notes[0].id);
  assert.notEqual(copy.sections[0].id, track.sections[0].id);
  assert.equal(copy.name, `${track.name} copy`);
  assert.equal(copy.editorBars, 5);
  assert.deepEqual(copy.sound, track.sound);
  assert.deepEqual(copy.instrument, track.instrument);
  assert.deepEqual(copy.automation, track.automation);
  assert.equal(copy.notes[0].duration, 7);
  assert.equal(copy.muted, false);
  assert.equal(copy.solo, false);
  project.tracks.push(copy);
  assert.deepEqual(parseProject(JSON.stringify(project)), project);

  copy.notes[0].fingering.string = 2;
  copy.notes[0].notation.voice = 2;
  copy.sections[0].name = 'New';
  copy.instrument.tuning[0] = 38;
  copy.sound.repetition.voices = 3;
  copy.automation[0].value = 20;
  assert.equal(track.notes[0].fingering.string, 5);
  assert.equal(track.notes[0].notation.voice, 1);
  assert.equal(track.sections[0].name, 'Intro');
  assert.equal(track.instrument.tuning[0], 40);
  assert.equal(track.sound.repetition.voices, 1);
  assert.equal(track.automation[0].value, 9.421421556107922);
});

test('duplicating a maximum-length name and an empty track remains valid', () => {
  const project = session();
  project.tracks[0].name = 'a'.repeat(200);
  const copy = duplicateTrack(project.tracks[0]);
  assert.equal(copy.name.length, 200);
  assert.ok(copy.name.endsWith(' copy'));
  assert.deepEqual(copy.notes, []);
  assert.equal(copy.sections, undefined);
  project.tracks.push(copy);
  assert.doesNotThrow(() => parseProject(JSON.stringify(project)));
});
