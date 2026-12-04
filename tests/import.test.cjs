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
  assert.throws(() => importParts(project, [{ part: { ...part, duration: PPQ * 4 * (MAX_PROJECT_BARS + 1) }, instrument: gm(0, 'Piano') }], 0), /512-bar/i);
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
  assert.throws(() => importParts(project, [{ part: { ...part, duration: duration + 1 }, instrument }], 0), /513 bars.*512-bar/);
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
