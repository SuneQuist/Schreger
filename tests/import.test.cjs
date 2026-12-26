const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { deflateRawSync } = require('node:zlib');
const { readFileSync } = require('node:fs');
const { DOMParser } = require('@xmldom/xmldom');

// The browser uses its native DOMParser. The test-only implementation lets
// Node run the same importer without adding a browser dependency to the app.
global.DOMParser = DOMParser;

const build = process.env.STUDIO_TEST_BUILD || path.resolve('.test-build');
const { PPQ, MAX_PROJECT_BARS, createProject, makeNote, gm, parseProject, demoProject } = require(path.join(build, 'core/project.js'));
const { parseMusicXml } = require(path.join(build, 'core/import/musicxml.js'));
const { parseMidi } = require(path.join(build, 'core/import/midi.js'));
const { parseMxl } = require(path.join(build, 'core/import/mxl.js'));
const { importParts, requiredImportBars, combinePages } = require(path.join(build, 'core/import/placement.js'));
const { exportMidi } = require(path.join(build, 'export/midi.js'));
const { exportMusicXml } = require(path.join(build, 'export/musicxml.js'));

function xmlScore(measures, definition = '', name = 'Piano') {
  return `<?xml version="1.0"?><score-partwise version="4.0">
    <work><work-title>Test score</work-title></work>
    <part-list><score-part id="P1"><part-name>${name}</part-name>${definition}</score-part></part-list>
    <part id="P1">${measures}</part>
  </score-partwise>`;
}

const attributes = '<attributes><divisions>4</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>';

function pitched(step, octave, duration, extras = '', alter = 0) {
  return `<note>${extras}<pitch><step>${step}</step><alter>${alter}</alter><octave>${octave}</octave></pitch><duration>${duration}</duration></note>`;
}

function fixtureXml() {
  return xmlScore(`<measure number="1">${attributes}
    <note><rest/><duration>4</duration></note>
    ${pitched('C', 4, 4)}
    ${pitched('E', 4, 4, '<chord/>', -1)}
    ${pitched('G', 4, 8, '<tie type="start"/>')}
  </measure>
  <measure number="2">
    ${pitched('G', 4, 4, '<tie type="stop"/>')}
    <note><rest/><duration>12</duration></note>
  </measure>`);
}

test('MusicXML preserves leading rests, chord onsets, spelling and ties', () => {
  const score = parseMusicXml(fixtureXml());
  const notes = score.parts[0].notes;

  assert.deepEqual(score.meter, [4, 4]);
  assert.equal(score.duration, 8 * PPQ);
  assert.deepEqual(notes.map(note => [note.key, note.start, note.duration]), [
    [60, PPQ, PPQ], [63, PPQ, PPQ], [67, 2 * PPQ, 3 * PPQ]
  ]);
  assert.equal(notes[1].notation.spelling, 'eb/4');
});

test('MusicXML handles parallel voices and changing divisions', () => {
  const score = parseMusicXml(xmlScore(`<measure number="1">${attributes}
    ${pitched('C', 5, 16, '<voice>1</voice>')}
    <backup><duration>16</duration></backup>
    ${pitched('C', 3, 8, '<voice>2</voice>')}
    ${pitched('D', 3, 8, '<voice>2</voice>')}
  </measure><measure number="2"><attributes><divisions>8</divisions></attributes>
    ${pitched('F', 4, 32)}
  </measure>`));

  assert.deepEqual(score.parts[0].notes.map(note => [note.start, note.duration]), [
    [0, 4 * PPQ], [0, 2 * PPQ], [2 * PPQ, 2 * PPQ], [4 * PPQ, 4 * PPQ]
  ]);
});

test('MusicXML respects written transposition and pickup measure', () => {
  const score = parseMusicXml(xmlScore(`<measure number="0" implicit="yes">${attributes}
    <attributes><transpose><chromatic>-2</chromatic></transpose></attributes>
    ${pitched('C', 4, 4)}
  </measure><measure number="1">${pitched('D', 4, 16)}</measure>`));

  assert.deepEqual(score.parts[0].notes.map(note => [note.key, note.start]), [[58, 0], [60, PPQ]]);
  assert.equal(score.duration, 5 * PPQ);
});

test('MusicXML uses explicit MIDI percussion mappings, not guessed drum keys', () => {
  const definition = '<midi-instrument id="P1-I1"><midi-channel>10</midi-channel><midi-unpitched>39</midi-unpitched></midi-instrument>';
  const score = parseMusicXml(xmlScore(`<measure>${attributes}
    <note><unpitched><display-step>C</display-step><display-octave>5</display-octave></unpitched><duration>4</duration><instrument id="P1-I1"/></note>
  </measure>`, definition, 'Drums'));

  assert.equal(score.parts[0].percussion, true);
  assert.equal(score.parts[0].notes[0].key, 38);
});

test('MusicXML rejects external entity declarations, unknown score formats and broken XML', () => {
  assert.throws(() => parseMusicXml('<!DOCTYPE score-partwise [<!ENTITY x SYSTEM "file:///private.txt">]><score-partwise/>'), /entity/i);
  assert.throws(() => parseMusicXml('<score-timewise/>'), /partwise/i);
  assert.throws(() => parseMusicXml('<score-partwise><part></score-partwise>'));
});

test('MusicXML export can be imported with exact grid-aligned notes', () => {
  const project = createProject();
  project.bars = 2;
  project.tracks[0].notes = [makeNote(60, PPQ, 4 * PPQ), makeNote(64, PPQ, PPQ)];

  const score = parseMusicXml(exportMusicXml(project));
  const expected = project.tracks[0].notes.map(note => [note.key, note.start, note.duration]);
  const actual = score.parts[0].notes.map(note => [note.key, note.start, note.duration]);

  assert.deepEqual(actual.sort(), expected.sort());
});

test('MIDI round-trip preserves keys, velocity, timing, meter and tempo changes', () => {
  const project = createProject();
  project.bars = 3;
  project.timeSignature = [6, 8];
  project.tempoChanges = [{ tick: 2 * PPQ, bpm: 150 }];
  project.tracks[0].notes = [makeNote(60, 137, 440, 87), makeNote(64, PPQ, 240, 98)];

  const score = parseMidi(exportMidi(project));

  assert.deepEqual(score.meter, project.timeSignature);
  assert.deepEqual(score.tempos.map(change => [change.tick, Math.round(change.bpm)]), [[0, 120], [1920, 150]]);
  assert.deepEqual(score.parts[0].notes.map(note => [note.key, note.start, note.duration, note.velocity]),
    project.tracks[0].notes.map(note => [note.key, note.start, note.duration, note.velocity]));
});

function midiFixture(events, division = 480) {
  const header = Buffer.from([77, 84, 104, 100, 0, 0, 0, 6, 0, 0, 0, 1, division >> 8, division & 255]);
  const trackHeader = Buffer.alloc(8);
  trackHeader.write('MTrk');
  trackHeader.writeUInt32BE(events.length, 4);

  return Buffer.concat([header, trackHeader, Buffer.from(events)]);
}

test('MIDI handles running status, velocity-zero releases and independent percussion', () => {
  const midi = midiFixture([
    0, 0xc0, 40,
    0, 0x90, 60, 90,
    0, 64, 80,
    0, 0x99, 36, 100,
    0x81, 0x70, 0x89, 36, 0,
    0, 0x90, 60, 0,
    0, 64, 0,
    0, 0xff, 0x2f, 0
  ]);
  const score = parseMidi(midi);
  const melody = score.parts.find(part => !part.percussion);
  const drums = score.parts.find(part => part.percussion);

  assert.equal(melody.program, 40);
  assert.deepEqual(melody.notes.map(note => [note.key, note.duration]), [[60, 480], [64, 480]]);
  assert.deepEqual(drums.notes.map(note => [note.key, note.duration]), [[36, 480]]);
});

test('MIDI rejects malformed files and unsupported SMPTE timing', () => {
  assert.throws(() => parseMidi(Buffer.from('bad')));
  assert.throws(() => parseMidi(midiFixture([0, 0xff, 0x2f, 0], 0xe728)), /PPQ/);
  assert.throws(() => parseMidi(midiFixture([0, 0x90, 60])));
});

function crc32(bytes) {
  let crc = 0xffffffff;

  for (const byte of bytes) {
    crc ^= byte;

    for (let bit = 0; bit < 8; bit++)
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }

  return (crc ^ 0xffffffff) >>> 0;
}

function zipFixture(entries, compress = true) {
  const localChunks = [];
  const centralChunks = [];
  let offset = 0;

  for (const [filename, value] of entries) {
    const name = Buffer.from(filename);
    const data = Buffer.from(value);
    const compressed = compress ? deflateRawSync(data) : data;
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    const central = Buffer.alloc(46);

    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(compress ? 8 : 0, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(compress ? 8 : 0, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    localChunks.push(local, name, compressed);
    centralChunks.push(central, name);
    offset += local.length + name.length + compressed.length;
  }

  const directory = Buffer.concat(centralChunks);
  const footer = Buffer.alloc(22);
  footer.writeUInt32LE(0x06054b50, 0);
  footer.writeUInt16LE(entries.length, 8);
  footer.writeUInt16LE(entries.length, 10);
  footer.writeUInt32LE(directory.length, 12);
  footer.writeUInt32LE(offset, 16);

  return Buffer.concat([...localChunks, directory, footer]);
}

function mxlFixture(compress = true) {
  const container = '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="scores/test.xml" media-type="application/vnd.recordare.musicxml+xml"/></rootfiles></container>';

  return zipFixture([['META-INF/container.xml', container], ['scores/test.xml', fixtureXml()]], compress);
}

test('MXL reads stored and deflated score archives', async () => {
  for (const compress of [false, true]) {
    const score = await parseMxl(mxlFixture(compress));

    assert.equal(score.parts[0].notes.length, 3);
    assert.equal(score.parts[0].notes[2].duration, 3 * PPQ);
  }
});

test('MXL refuses corrupted data and traversal rootfiles', async () => {
  const corrupted = mxlFixture(false);
  corrupted[60] ^= 0xff;

  await assert.rejects(() => parseMxl(corrupted));
  await assert.rejects(() => parseMxl(zipFixture([
    ['META-INF/container.xml', '<container><rootfiles><rootfile full-path="../score.xml"/></rootfiles></container>'],
    ['../score.xml', fixtureXml()]
  ])), /root file/i);
});

test('score placement preserves leading rests, expands bars and round-trips the project', () => {
  const project = createProject();
  project.bars = 1;
  const score = parseMusicXml(fixtureXml());
  const part = score.parts[0];
  const marker = PPQ;
  const result = importParts(project, [{ part, instrument: gm(40, 'Violin') }], marker);

  assert.equal(project.bars, 1);
  assert.equal(project.tracks.length, 1);
  assert.equal(result.project.bars, 3);
  assert.equal(result.project.tracks[1].instrument.program, 40);
  assert.equal(result.project.tracks[1].notes[0].start, 2 * PPQ);
  assert.equal(result.insertedIds.length, 3);
  assert.deepEqual(parseProject(JSON.stringify(result.project)), result.project);
});

test('existing notes win import collisions, and tiny fragments are skipped', () => {
  const project = createProject();
  const track = project.tracks[0];
  const existing = makeNote(60, PPQ + 100, PPQ);
  track.notes = [existing];
  const part = { name: 'Melody', notes: [makeNote(60, PPQ, 240), makeNote(64, PPQ, 240)], duration: 2 * PPQ, percussion: false };
  const result = importParts(project, [{ part, instrument: track.instrument, trackId: track.id }], 0);

  assert.equal(result.skipped, 1);
  assert.equal(result.insertedIds.length, 1);
  assert.deepEqual(result.project.tracks[0].notes.find(note => note.id === existing.id), existing);
});

test('score placement rejects incompatible instruments and oversize arrangements atomically', () => {
  const project = createProject();
  const part = parseMusicXml(fixtureXml()).parts[0];

  assert.throws(() => importParts(project, [{ part, instrument: gm(0, 'Drum kit', true) }], 0), /matching/i);
  assert.throws(() => importParts(project, [{ part: { ...part, duration: PPQ * 4 * (MAX_PROJECT_BARS + 1) }, instrument: gm(0, 'Piano') }], 0), new RegExp(`${MAX_PROJECT_BARS}-bar`, 'i'));
  assert.equal(project.tracks[0].notes.length, 0);
});

test('recognized pages concatenate in order and reject changed part layouts', () => {
  const first = parseMusicXml(fixtureXml());
  const second = parseMusicXml(fixtureXml());
  const joined = combinePages([first, second]);

  assert.equal(joined.duration, 16 * PPQ);
  assert.equal(joined.parts[0].notes[3].start, 9 * PPQ);
  assert.throws(() => combinePages([first, { ...second, parts: [{ ...second.parts[0], name: 'Changed' }] }]), /layout/i);
});

class MockWorker extends EventTarget {
  messages = [];
  terminated = false;

  postMessage(message) {
    this.messages.push(message);
  }

  send(message) {
    this.dispatchEvent(new MessageEvent('message', { data: message }));
  }

  terminate() {
    this.terminated = true;
  }
}

const { ScoreReader } = require(path.join(build, 'import/recognition.js'));

test('recognition adapter initializes, ignores stale replies and converts worker MusicXML', async () => {
  const worker = new MockWorker();
  const controller = new AbortController();
  const progress = [];
  const reader = new ScoreReader(worker, controller.signal, message => progress.push(message));

  const initializing = reader.initialize();
  assert.equal(worker.messages[0].type, 'init');
  worker.send({ type: 'progress', stage: 'download', name: 'model.onnx' });
  worker.send({ type: 'ready' });
  await initializing;
  assert.equal(progress.length, 1);

  const recognizing = reader.read(new ArrayBuffer(16));
  assert.equal(worker.messages[1].type, 'recognise');
  worker.send({ type: 'result', id: 1, xml: '<bad/>' });
  worker.send({ type: 'result', id: 2, xml: fixtureXml() });
  const score = await recognizing;

  assert.equal(score.parts[0].notes.length, 3);
  reader.close();
  assert.equal(worker.terminated, true);
});

test('recognition adapter cancels pending requests and reports worker errors', async () => {
  const worker = new MockWorker();
  const controller = new AbortController();
  const reader = new ScoreReader(worker, controller.signal, () => undefined);
  const initializing = reader.initialize();

  controller.abort();
  await assert.rejects(initializing, { name: 'AbortError' });
  await assert.rejects(() => reader.read(new ArrayBuffer(1)), { name: 'AbortError' });
  reader.close();

  const secondWorker = new MockWorker();
  const secondReader = new ScoreReader(secondWorker, new AbortController().signal, () => undefined);
  const secondRequest = secondReader.initialize();

  secondWorker.send({ type: 'error', id: 1, msg: 'No music found' });
  await assert.rejects(secondRequest, /No music found/);
  secondReader.close();
});

test('fixed example fixture has two independently assignable instrument parts', () => {
  const xml = readFileSync(path.join(__dirname, 'fixtures/import-demo.musicxml'), 'utf8');
  const score = parseMusicXml(xml);

  assert.deepEqual(score.parts.map(part => [part.name, part.program, part.notes.length]), [
    ['Violin melody', 40, 5], ['Cello accompaniment', 42, 3]
  ]);

  const project = createProject();
  const assignments = score.parts.map(part => ({ part, instrument: gm(part.program, part.name) }));
  const result = importParts(project, assignments, 0);

  assert.equal(result.project.tracks.length, 3);
  assert.equal(result.insertedIds.length, 8);
});


test('recognized 441.25-beat scores fit and save in both common meters', () => {
  const duration = PPQ * 441.25;
  const parts = [
    { name: 'Violin', duration, percussion: false, notes: [makeNote(69, duration - PPQ, PPQ)] },
    { name: 'Cello', duration: duration - PPQ, percussion: false, notes: [makeNote(48, 0, PPQ)] }
  ];

  for (const [meter, expectedBars] of [[[4, 4], 111], [[3, 4], 148]]) {
    const project = createProject();
    project.timeSignature = meter;

    const assignments = parts.map((part, index) => ({
      part,
      instrument: gm(index === 0 ? 40 : 42, part.name)
    }));

    assert.equal(requiredImportBars(project, parts, 0), expectedBars);

    const result = importParts(project, assignments, 0);

    assert.equal(result.project.bars, expectedBars);
    assert.equal(result.project.tracks[1].notes[0].start, duration - PPQ);
    assert.deepEqual(parseProject(JSON.stringify(result.project)), result.project);
    assert.equal(project.bars, 4);
  }
});

test('import length includes marker and last note end without summing parallel parts', () => {
  const project = createProject();
  const parts = [
    { name: 'Violin', duration: 400 * PPQ, percussion: false, notes: [makeNote(69, 400 * PPQ, PPQ)] },
    { name: 'Cello', duration: 400 * PPQ, percussion: false, notes: [makeNote(48, 0, PPQ)] }
  ];

  assert.equal(requiredImportBars(project, parts, 4 * PPQ), 102);
  assert.equal(requiredImportBars(project, parts.slice(1), 4 * PPQ), 101);

  const result = importParts(project, parts.map(part => ({ part, instrument: gm(0, 'Piano') })), 4 * PPQ);

  assert.equal(result.project.bars, 102);
  assert.equal(result.project.tracks[1].notes[0].start, 404 * PPQ);
});

test('import accepts exactly the shared bar limit and rejects one additional tick', () => {
  const project = createProject();
  const duration = MAX_PROJECT_BARS * 4 * PPQ;
  const part = { name: 'Piano', duration, percussion: false, notes: [makeNote(60, duration - PPQ, PPQ)] };
  const instrument = gm(0, 'Piano');

  const result = importParts(project, [{ part, instrument }], 0);

  assert.equal(result.project.bars, MAX_PROJECT_BARS);
  assert.deepEqual(parseProject(JSON.stringify(result.project)), result.project);
  assert.throws(() => importParts(project, [{ part: { ...part, duration: duration + 1 }, instrument }], 0), new RegExp(`${MAX_PROJECT_BARS + 1} bars.*${MAX_PROJECT_BARS}-bar`));
});

test('overfull recognized MusicXML measures produce warnings without changing durations', () => {
  const score = parseMusicXml(xmlScore(`<measure number="1">${attributes}${pitched('C', 4, 24)}</measure>`));

  assert.equal(score.duration, 6 * PPQ);
  assert.equal(score.parts[0].notes[0].duration, 6 * PPQ);
  assert.ok(score.warnings.some(warning => warning.includes('1 measure(s) exceed')));
});

test('single recognized page preserves the separate part lengths for diagnosis', () => {
  const first = parseMusicXml(fixtureXml());
  const secondPart = { ...first.parts[0], name: 'Short part', duration: 4 * PPQ, notes: first.parts[0].notes.slice(0, 1) };
  const score = combinePages([{ ...first, parts: [...first.parts, secondPart] }]);

  assert.equal(score.duration, 8 * PPQ);
  assert.equal(score.parts[0].duration, 8 * PPQ);
  assert.equal(score.parts[1].duration, 4 * PPQ);
  assert.ok(score.warnings.some(warning => warning.includes('different page lengths')));
});


test('a long 3/4 MusicXML score with a pickup survives import, playback planning and export', () => {
  const { buildPlan } = require(path.join(build, 'audio/plan.js'));
  const meter = '<attributes><divisions>4</divisions><time><beats>3</beats><beat-type>4</beat-type></time></attributes>';
  const pickup = `<measure number="0" implicit="yes">${meter}${pitched('C', 4, 1)}</measure>`;
  const measures = Array.from({ length: 147 }, (_, index) =>
    `<measure number="${index + 1}">${pitched('D', 4, 12)}</measure>`
  ).join('');
  const score = parseMusicXml(xmlScore(pickup + measures));
  const project = createProject();
  project.timeSignature = [3, 4];

  assert.equal(score.duration, 441.25 * PPQ);
  assert.equal(score.parts[0].notes.length, 148);

  const result = importParts(project, [{ part: score.parts[0], instrument: gm(0, 'Piano') }], 0);
  const reopened = parseProject(JSON.stringify(result.project));
  const plan = buildPlan(reopened);

  assert.equal(reopened.bars, 148);
  assert.equal(plan.events.length, 296);
  assert.equal(plan.end, 222);

  const midi = parseMidi(exportMidi(reopened));
  const xml = parseMusicXml(exportMusicXml(reopened));

  const originalNotes = score.parts[0].notes.map(note => [note.key, note.start, note.duration]);

  assert.deepEqual(midi.parts[0].notes.map(note => [note.key, note.start, note.duration]), originalNotes);
  assert.deepEqual(xml.parts[0].notes.map(note => [note.key, note.start, note.duration]), originalNotes);
});


test('audio recordings are rejected by the score importer with supported formats', async () => {
  const { readScore } = require(path.join(build, 'import/read-score.js'));
  const signal = new AbortController().signal;

  for (const extension of ['wav', 'mp3', 'flac', 'ogg', 'm4a', 'aac', 'opus', 'webm']) {
    const recording = new File(['recording'], `recording.${extension}`);

    await assert.rejects(
      readScore(recording, '/', signal, () => {}),
      /Choose MusicXML, MXL, MIDI, PDF, PNG, JPEG or WebP/
    );
  }
});

test('score import entry point still accepts musical data without a model runner', async () => {
  const { readScore } = require(path.join(build, 'import/read-score.js'));
  const signal = new AbortController().signal;
  const project = createProject();
  project.tracks[0].notes = [makeNote(60, PPQ, PPQ), makeNote(64, PPQ, PPQ)];

  const scoreFile = new File([fixtureXml()], 'score.musicxml');
  const midiFile = new File([exportMidi(project)], 'score.mid');
  const score = await readScore(scoreFile, '/', signal, () => {});
  const midi = await readScore(midiFile, '/', signal, () => {});

  assert.equal(score.parts[0].notes.length, 3);
  assert.deepEqual(midi.parts[0].notes.map(note => note.key), [60, 64]);
  assert.ok(midi.parts[0].notes.every(note => note.start === PPQ && note.duration === PPQ));
});


test('demo loader uses MusicXML parts without leaving an empty piano track', async () => {
  const xml = readFileSync(path.join(__dirname, 'fixtures/import-demo.musicxml'), 'utf8');
  const presets = [gm(0, 'Grand Piano'), gm(40, 'Violin'), gm(42, 'Cello')];
  const demo = await demoProject(xml, presets);

  assert.equal(demo.name, 'Import demonstration');
  assert.equal(demo.bars, 2);
  assert.deepEqual(demo.timeSignature, [4, 4]);
  assert.deepEqual(demo.tracks.map(track => track.instrument.program), [40, 42]);
  assert.deepEqual(demo.tracks.map(track => track.notes.length), [5, 3]);
  assert.equal(demo.tracks[0].notes[0].start, PPQ);
  assert.deepEqual(parseProject(JSON.stringify(demo)), demo);
});

test('demo loader preserves a replacement score meter and tempo changes', async () => {
  const xml = xmlScore(`<measure number="1">
    <attributes><divisions>4</divisions><time><beats>3</beats><beat-type>4</beat-type></time></attributes>
    <direction><sound tempo="90"/></direction>
    ${pitched('C', 4, 4)}
    <direction><sound tempo="150"/></direction>
    ${pitched('D', 4, 8)}
  </measure>`, '<midi-instrument id="P1-I1"><midi-program>12</midi-program></midi-instrument>', 'Vibraphone');
  const demo = await demoProject(xml, [gm(11, 'Vibraphone')]);

  assert.equal(demo.name, 'Test score');
  assert.equal(demo.bars, 1);
  assert.deepEqual(demo.timeSignature, [3, 4]);
  assert.equal(demo.bpm, 90);
  assert.deepEqual(demo.tempoChanges, [{ tick: PPQ, bpm: 150 }]);
  assert.equal(demo.tracks.length, 1);
  assert.equal(demo.tracks[0].instrument.program, 11);
  assert.deepEqual(parseProject(JSON.stringify(demo)), demo);
});

test('demo loader retains explicit MIDI programs if the catalog is unavailable', async () => {
  const xml = readFileSync(path.join(__dirname, 'fixtures/import-demo.musicxml'), 'utf8');
  const demo = await demoProject(xml, []);

  assert.deepEqual(demo.tracks.map(track => track.instrument.program), [40, 42]);
});

test('demo loader rejects scores without supported notes', async () => {
  await assert.rejects(demoProject('<score-partwise/>', []));
});

const { openImportedScore, requiredOpenBars } = require(path.join(build, 'core/import/placement.js'));
const { repeatOrder } = require(path.join(build, 'core/import/repeats.js'));
const { TempoMap } = require(path.join(build, 'core/tempo.js'));
const { buildScore } = require(path.join(build, 'core/notation/measure.js'));

function openScore(score) {
  return openImportedScore(score, score.parts.map(part => ({
    part, instrument: gm(part.program ?? 0, part.name, part.percussion)
  }))).project;
}

test('open score replaces default settings and tracks with the source metadata and exact short rhythms', () => {
  const score = parseMusicXml(xmlScore(`<measure number="1">
    <attributes><divisions>960</divisions><key><fifths>2</fifths><mode>minor</mode></key>
    <time><beats>3</beats><beat-type>4</beat-type></time></attributes>
    <direction><sound tempo="87.5" dynamics="80"/></direction>
    ${pitched('D', 4, 60)}${pitched('F', 4, 900, '', 1)}
    <direction><sound tempo="132"/></direction>
    ${pitched('A', 4, 1920)}
  </measure>`));
  const opened = openScore(score);

  assert.equal(opened.name, 'Test score');
  assert.equal(opened.tracks.length, 1);
  assert.equal(opened.bars, 1);
  assert.equal(opened.bpm, 87.5);
  assert.deepEqual(opened.timeSignature, [3, 4]);
  assert.equal(opened.keySignature, 'D'); // two sharps; also B minor
  assert.deepEqual(opened.tempoChanges, [{ tick: PPQ, bpm: 132 }]);
  assert.deepEqual(opened.tracks[0].notes.map(note => [note.key, note.start, note.duration, note.velocity]), [
    [62, 0, 60, 72], [66, 60, 900, 72], [69, 960, 1920, 72]
  ]);
  assert.deepEqual(parseProject(JSON.stringify(opened)), opened);
  assert.equal(requiredOpenBars(score, score.parts), opened.bars);
});

test('insert keeps destination metadata and preserves intact sub-snap notes on existing tracks', () => {
  const project = createProject();
  project.bpm = 112;
  project.keySignature = 'F';
  const existing = makeNote(60, PPQ * 2, PPQ);
  project.tracks[0].notes = [existing];
  const part = { name: 'Short notes', percussion: false, duration: PPQ,
    notes: [makeNote(64, 0, 45, 70), makeNote(60, PPQ, 60, 80)] };
  const placement = importParts(project, [{ part, instrument: project.tracks[0].instrument, trackId: project.tracks[0].id }], PPQ);

  assert.equal(placement.project.bpm, 112);
  assert.equal(placement.project.keySignature, 'F');
  assert.deepEqual(placement.project.timeSignature, [4, 4]);
  assert.equal(placement.skipped, 1);
  assert.equal(placement.insertedIds.length, 1);
  assert.ok(placement.project.tracks[0].notes.some(note => note.duration === 45));
  assert.deepEqual(placement.project.tracks[0].notes.find(note => note.id === existing.id), existing);
});

test('MusicXML dotted beat tempo is converted, with sound tempo taking precedence', () => {
  const xml = xmlScore(`<measure number="1">${attributes}
    <direction><direction-type><metronome><beat-unit>quarter</beat-unit><beat-unit-dot/><per-minute>60</per-minute></metronome></direction-type></direction>
    ${pitched('C', 4, 4)}
    <direction><direction-type><metronome><beat-unit>half</beat-unit><per-minute>50</per-minute></metronome></direction-type><sound tempo="115"/></direction>
    ${pitched('D', 4, 12)}
  </measure>`);
  const score = parseMusicXml(xml);
  assert.deepEqual(score.tempos, [{ tick: 0, bpm: 90 }, { tick: PPQ, bpm: 115 }]);
  assert.equal(openScore(score).bpm, 90);
});

test('MusicXML dynamics follow time and staff, not the order of backup elements', () => {
  const xml = xmlScore(`<measure number="1">${attributes}
    <direction><offset>4</offset><staff>1</staff><sound dynamics="50"/></direction>
    ${pitched('C', 4, 4, '<staff>1</staff>')}
    ${pitched('D', 4, 12, '<staff>1</staff>')}
    <backup><duration>16</duration></backup>
    <direction><direction-type><dynamics><ff/></dynamics></direction-type><staff>2</staff></direction>
    ${pitched('G', 3, 4, '<staff>2</staff>')}
    ${pitched('A', 3, 12, '<staff>2</staff>').replace('<note>', '<note dynamics="60">')}
  </measure>`);
  const score = parseMusicXml(xml);
  const velocities = Object.fromEntries(score.parts[0].notes.map(note => [note.key, note.velocity]));
  assert.deepEqual(velocities, { 60: 90, 62: 45, 55: 105, 57: 54 });
});

test('score measures align across short voices and tempo can be declared on another part', () => {
  const measures = `<measure number="1">${attributes}${pitched('C', 4, 4)}</measure>
    <measure number="2">${pitched('D', 4, 16)}</measure>`;
  const other = `<part id="P2"><measure number="1">${attributes}<direction><sound tempo="76"/></direction>${pitched('C', 3, 16)}</measure>
    <measure number="2">${pitched('D', 3, 16)}</measure></part>`;
  const xml = xmlScore(measures).replace('</score-partwise>', other + '</score-partwise>');
  const score = parseMusicXml(xml);
  assert.deepEqual(score.parts.map(part => part.notes.map(note => note.start)), [[0, 4 * PPQ], [0, 4 * PPQ]]);
  assert.equal(score.duration, 8 * PPQ);
  assert.equal(openScore(score).bpm, 76);
  assert.ok(score.warnings.some(warning => warning.includes('aligned')));
});

test('standard repeats and first/second endings expand together with tempo and dynamics', () => {
  const start = '<barline location="left"><repeat direction="forward"/></barline>';
  const first = '<barline location="left"><ending number="1" type="start"/></barline>';
  const end = '<barline location="right"><ending number="1" type="stop"/><repeat direction="backward"/></barline>';
  const second = '<barline location="left"><ending number="2" type="start"/></barline>';
  const last = '<barline location="right"><ending number="2" type="discontinue"/></barline>';
  const xml = xmlScore(`<measure number="1">${attributes}${start}<direction><sound tempo="100" dynamics="60"/></direction>${pitched('C', 4, 16)}</measure>
    <measure number="2">${first}<direction><sound tempo="140" dynamics="110"/></direction>${pitched('D', 4, 16)}${end}</measure>
    <measure number="3">${second}${pitched('E', 4, 16)}${last}</measure>`);
  const score = parseMusicXml(xml);
  assert.equal(score.duration, 16 * PPQ);
  assert.deepEqual(score.parts[0].notes.map(note => [note.key, note.start, note.velocity]), [[60, 0, 54], [62, 4 * PPQ, 99], [60, 8 * PPQ, 54], [64, 12 * PPQ, 54]]);
  assert.deepEqual(openScore(score).tempoChanges, [{ tick: 4 * PPQ, bpm: 140 }, { tick: 8 * PPQ, bpm: 100 }]);
  assert.equal(parseMusicXml(xml, { expandRepeats: false }).parts[0].notes.length, 3);
});

test('repeat playback uses inherited written divisions when a first ending is skipped', () => {
  const xml = xmlScore(`<measure number="1">${attributes}<barline location="left"><repeat direction="forward"/></barline>${pitched('C', 4, 16)}</measure>
    <measure number="2"><barline location="left"><ending number="1" type="start"/></barline><attributes><divisions>8</divisions></attributes>${pitched('D', 4, 32)}<barline><ending number="1" type="stop"/><repeat direction="backward"/></barline></measure>
    <measure number="3"><barline location="left"><ending number="2" type="start"/></barline>${pitched('E', 4, 32)}<barline><ending number="2" type="discontinue"/></barline></measure>`);
  const score = parseMusicXml(xml);
  assert.deepEqual(score.parts[0].notes.map(note => note.duration), [4, 4, 4, 4].map(beats => beats * PPQ));
});

test('repeat expansion is bounded and ambiguous nested repeat structures are rejected explicitly', () => {
  assert.deepEqual(repeatOrder([{ forward: true }, { backward: 3 }]), [0, 1, 0, 1, 0, 1]);
  assert.deepEqual(repeatOrder([{}, { backward: 2 }]), [0, 1, 0, 1]);
  assert.equal(repeatOrder([{ forward: true }, { forward: true }, { backward: 2 }, { backward: 2 }]), null);
  assert.throws(() => repeatOrder(Array.from({ length: 100 }, (_, index) => index === 99 ? { backward: 64 } : {})), /safety limit/);
});

test('transposing instrument initial key maps to the sounding concert signature', () => {
  const xml = xmlScore(`<measure number="1"><attributes><divisions>4</divisions><key><fifths>2</fifths></key>
    <time><beats>4</beats><beat-type>4</beat-type></time><transpose><diatonic>-1</diatonic><chromatic>-2</chromatic></transpose></attributes>
    ${pitched('D', 4, 16)}</measure>`);
  const score = parseMusicXml(xml);
  assert.equal(score.keySignature, 'C');
  assert.equal(score.parts[0].notes[0].key, 60);
});

test('changing meter preserves absolute note timing and full-measure meter changes', () => {
  const xml = xmlScore(`<measure number="1">${attributes}${pitched('C', 4, 16)}</measure>
    <measure number="2"><attributes><time><beats>3</beats><beat-type>4</beat-type></time></attributes>${pitched('D', 4, 12)}</measure>
    <measure number="3">${pitched('E', 4, 12)}</measure>`);
  const score = parseMusicXml(xml);
  assert.deepEqual(score.meter, [4, 4]);
  assert.deepEqual(score.parts[0].notes.map(note => note.start), [0, 4 * PPQ, 7 * PPQ]);
  assert.deepEqual(score.meterChanges, [{ bar: 1, timeSignature: [3, 4] }]);
  assert.ok(!score.warnings.some(warning => warning.includes('full-measure boundaries')));
});

test('MusicXML export/reimport retains note velocities as well as rhythmic timing', () => {
  const project = createProject();
  project.tracks[0].notes = [makeNote(60, 0, PPQ, 37), makeNote(64, PPQ, PPQ, 117)];
  const score = parseMusicXml(exportMusicXml(project));
  assert.deepEqual(score.parts[0].notes.map(note => note.velocity), [37, 117]);
});

test('MIDI sustain pedal extends released note durations within its own channel', () => {
  const midi = midiFixture([0, 0xb0, 64, 127, 0, 0x90, 60, 82,
    0, 0x91, 64, 70, 0x81, 0x70, 0x80, 60, 0, 0, 0x81, 64, 0,
    0x81, 0x70, 0xb0, 64, 0, 0, 0xff, 0x2f, 0]);
  const score = parseMidi(midi);
  assert.deepEqual(score.parts.flatMap(part => part.notes).map(note => [note.key, note.duration]).sort((a,b) => a[0]-b[0]), [[60, PPQ], [64, PPQ / 2]]);
});

test('long MIDI opens beyond 512 bars with source key, meter and hundreds of tempo changes', () => {
  const project = createProject();
  project.bars = 3000;
  project.timeSignature = [3, 4];
  project.keySignature = 'Eb';
  project.bpm = 24;
  project.tempoChanges = Array.from({ length: 500 }, (_, index) => ({ tick: (index + 1) * 3 * PPQ, bpm: 80 + index % 20 }));
  project.tracks[0].notes = [makeNote(60, 0, PPQ), makeNote(67, (project.bars - 1) * 3 * PPQ, 3 * PPQ)];
  const score = parseMidi(exportMidi(project));
  const imported = openScore(score);
  assert.equal(imported.bars, 3000);
  assert.equal(imported.bpm, 24);
  assert.deepEqual(imported.timeSignature, [3, 4]);
  assert.equal(imported.keySignature, 'Eb');
  assert.equal(imported.tempoChanges.length, 500);
  assert.deepEqual(imported.tracks[0].notes.map(note => [note.key, note.start, note.duration]), project.tracks[0].notes.map(note => [note.key, note.start, note.duration]));
  assert.ok(Math.abs(new TempoMap(imported).duration - new TempoMap(project).duration) < .01);
  assert.deepEqual(parseProject(JSON.stringify(imported)), imported);
});

test('large scoresheet traversal preserves every bar, including long notes across boundaries', () => {
  const notes = Array.from({ length: 4096 }, (_, index) => makeNote(60 + index % 12, index * 4 * PPQ, PPQ));
  notes.push(makeNote(48, 0, 4096 * 4 * PPQ));
  const score = buildScore(notes, 4 * PPQ, 4096);
  assert.equal(score.measures.length, 4096);
  assert.equal(score.measures[4095].index, 4095);
  assert.ok(score.measures[4095].voices.flat().some(segment => segment.notes.some(note => note.key === 48)));
  assert.equal(score.measures.flatMap(measure => measure.voices.flat()).filter(segment => segment.notes.some(note => note.key >= 60)).length, 4096);
});


test('public import profile rejects recognition without attempting to load a reader', async () => {
  const { readScore } = require(path.join(build, 'import/read-score.js'));
  const signal = new AbortController().signal;
  for (const extension of ['pdf', 'png', 'jpg', 'jpeg', 'webp']) {
    await assert.rejects(readScore(new File(['fixture'], `score.${extension}`), '/', signal, () => {}, false), /not included in this public release/);
  }
  const score = await readScore(new File([fixtureXml()], 'score.musicxml'), '/', signal, () => {}, false);
  assert.equal(score.parts[0].notes.length, 3);
});

const { applyRealism, activePreset, applySuggested, suggestedPreset, realismPresets, presetIds } =
  require(path.join(build, 'core/realism-presets.js'));

function sharingProject() {
  const project = createProject();
  project.name = 'Fjord & ø <mix> 🎻';
  project.seed = 993;
  project.masterVolume = 124;
  project.mixEffects = {model:'tape',drive:21,blend:14,body:2,room:14,wow:8,hiss:3,flutter:5,crosstalk:12,mic:10};
  const track = applyRealism(project.tracks[0], 'strings');
  project.tracks[0] = track;
  track.instrument = { ...gm(40, 'Violin'), bankId:'a'.repeat(64) };
  track.mixEffects.noise = 17;
  track.feel.pitch = 2;
  track.sound.volume = 136;
  track.variation = {mode:'velocity',threshold:96,fade:8,alternate:{name:'Second take',program:41,bankMSB:0,bankLSB:0}};
  track.notes = [makeNote(60,0,PPQ,75),makeNote(64,PPQ,PPQ,104),makeNote(69,2*PPQ,PPQ,0)];
  track.automation = [{ parameter:'pitch',value:1,tick:PPQ,curve:'step' }];
  track.sections = [{id:'first',name:'First',start:0,duration:4*PPQ,sourceStart:0},
    {id:'again',name:'Reprise',start:4*PPQ,duration:4*PPQ,sourceStart:0,sound:{...track.sound,volume:144}}];
  project.patterns = [{id:'hidden',name:'Private pattern',percussion:false,duration:PPQ,notes:[makeNote(60,0,PPQ)]}];
  return project;
}

test('every realism preset validates, survives reload and leaves notes, routing, alternate preset and automation alone', () => {
  const project = sharingProject();
  const original = parseProject(JSON.stringify(project));
  for (const id of presetIds) {
    const track = applyRealism(original.tracks[0],id);
    const copy = parseProject(JSON.stringify({...original,tracks:[track]})).tracks[0];
    assert.equal(activePreset(copy), realismPresets[id].name);
    for (const key of ['notes','instrument','variation','automation','sound','sections'])
      assert.deepEqual(copy[key],original.tracks[0][key]);
    track.mixEffects.room = 98;
    assert.equal(activePreset(track),'Custom');
    assert.notEqual(realismPresets[id].mixEffects.room,98);
    assert.equal(activePreset(applyRealism(track,'off')), 'Off');
  }
  assert.deepEqual(project, original);
});

test('preset suggestions use percussion, instrument names and program numbers, batch leaves existing edits untouched', () => {
  assert.equal(suggestedPreset(gm(0,'Acoustic Grand Piano')), 'piano');
  assert.equal(suggestedPreset(gm(0,'Studio Flute')), 'flute');
  assert.equal(suggestedPreset(gm(0,'Piano',true)), 'drums');
  assert.equal(suggestedPreset(gm(0,'Bassoon')), 'reed');
  assert.equal(suggestedPreset(gm(0,'Electric Piano')), 'keys');
  assert.equal(suggestedPreset(gm(27,'Patch 28')), 'electric');
  assert.equal(suggestedPreset(gm(27,'Guitar')), 'electric');
  assert.equal(suggestedPreset(gm(0,'Guitar')), 'acoustic');
  const track = createProject().tracks[0];
  const custom = sharingProject().tracks[0];
  assert.strictEqual(applySuggested(custom),custom);
  assert.equal(activePreset(applySuggested(track)), 'Acoustic piano');
  assert.equal(track.mixEffects,undefined);
});

test('embedded MIDI appends a private chunk without changing a single standard byte and restores native settings', () => {
  const project = sharingProject();
  const plain = exportMidi(project);
  const extended = exportMidi(project,true);
  assert.deepEqual(extended.slice(0,plain.length),plain);
  assert.equal(parseMidi(plain).embeddedProject,undefined);
  assert.ok(!Buffer.from(plain).includes('Private pattern'));
  assert.equal(Buffer.from(extended).subarray(plain.length,plain.length+4).toString(),'Schr');
  const padded = new Uint8Array(extended.length+5);
  padded.set(extended,3);
  const score = parseMidi(padded.subarray(3,-2));
  assert.deepEqual(score.embeddedProject,project);
  assert.equal(score.parts.reduce((n,p) => n+p.notes.length,0),4);
  const { buildPlan } = require(path.join(build,'audio/plan.js'));
  assert.deepEqual(buildPlan(score.embeddedProject).events,buildPlan(project).events);
});

test('MusicXML and compressed MusicXML preserve the project and keep normal score edits independent', async () => {
  const project = sharingProject();
  const xml = exportMusicXml(project,true);
  const plain = exportMusicXml(project);
  assert.ok(!plain.includes('Private pattern'));
  assert.equal(xml.replace(/<identification>[\s\S]*?<\/identification>\n/,''),plain);
  assert.equal(parseMusicXml(plain).embeddedProject,undefined);
  assert.deepEqual(parseMusicXml(xml).embeddedProject,project);
  const changed = parseMusicXml(xml.replace('<step>C</step>','<step>D</step>'));
  assert.equal(changed.parts[0].notes[0].key,62);
  assert.equal(changed.embeddedProject.tracks[0].notes[0].key,60);
  const archive = zipFixture([['META-INF/container.xml','<container><rootfiles><rootfile full-path="test.xml"/></rootfiles></container>'],['test.xml',xml]]);
  assert.deepEqual((await parseMxl(archive)).embeddedProject,project);
});

test('invalid, future and duplicate project data is ignored without losing a usable score', () => {
  const project = sharingProject();
  const xml = exportMusicXml(project,true);
  const field = xml.match(/<miscellaneous-field[\s\S]+?<\/miscellaneous-field>/)[0];
  const midi = exportMidi(project,true);
  const plain = exportMidi(project);
  const duplicate = new Uint8Array(midi.length*2-plain.length);
  duplicate.set(midi);
  duplicate.set(midi.subarray(plain.length),midi.length);
  const malformed = midi.slice();
  malformed[plain.length+8] = 255;
  for (const score of [parseMidi(midi.slice(0,-10)),parseMidi(duplicate),parseMidi(malformed),
      parseMusicXml(xml.replace('Schreger/1','Schreger/2')),parseMusicXml(xml.replace('"wow":8','"wow":108')),
      parseMusicXml(xml.replace(field,field+field))]) {
    assert.equal(score.embeddedProject,undefined);
    assert.ok(score.parts[0].notes.length);
    assert.match(score.warnings.join(' '),/Schreger/);
  }
});

test('a project without audible notes can still be recovered from either file', () => {
  const project = createProject();
  project.tracks[0].notes.push(makeNote(60,0,PPQ,0));
  const midi = parseMidi(exportMidi(project,true));
  assert.equal(midi.parts.length,0);
  assert.deepEqual(midi.embeddedProject,project);
  assert.deepEqual(parseMusicXml(exportMusicXml(project,true)).embeddedProject,project);
});
