const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const load = name => require(path.join(process.env.STUDIO_TEST_BUILD || path.resolve('.test-build'), name + '.js'));
const { FAMILIES, familyMix, isFretted, suggestedFamily } = load('core/families');
const { gm, createProject, parseProject } = load('core/project');
const { cleanMix } = load('core/mix');
const { eqResponse, readProcessing, slapEq } = load('core/processing');

test('stock programs have family suggestions even with a generic preset name', () => {
  for (const [family, programs] of Object.entries({
    bass: [32,33,34,35,36,37], electric: [26,27,28,29,30,31], acoustic: [25], nylon: [24],
    bowed: [40,41,42,43,44,45,48,49,110], piano: [0,1,2,3], keys: [4,5,7],
    flute: [72,73,74,75,76,77,78,79], reed: [64,65,66,67,68,69,70,71,109,111],
    brass: [56,57,58,59,60,61,62,63], freeReed: [20,21,22,23], drums: [47,115,116,117,118],
    metal: [8,9,10,11,14,112,113,114,119], voice: [52,53,54], synth: [38,39,80,81,88,103], other: [6,12,16,19,120,127]
  })) {
    for (const program of programs)
      assert.equal(suggestedFamily(gm(program,'Preset')),family,'GM ' + program);
  }
  assert.equal(suggestedFamily(gm(0,'Orchestral',true)), 'drums');
  assert.equal(suggestedFamily(gm(24,'Guitar')), 'nylon');
  assert.equal(suggestedFamily(gm(28,'Guitar')), 'electric');
  assert.deepEqual(FAMILIES.filter(f=>isFretted(f.id)).map(f=>f.id).sort(), ['acoustic','bass','electric','nylon']);
});

test('named presets in custom banks use the mechanism before the register or program number', () => {
  const cases = {
    bass: ['Slap Bass 2', '8-string bass', 'Electric bass (finger)', 'Picked Bass', 'J-Bass'],
    electric: ['Jazz Guitar', 'E.Gtr (clean)', 'Electric Guitar (jazz)', 'Palm Muted Guitar', 'Overdrive Guitar'],
    acoustic: ['Steel String Guitar', 'Ac.Gtr', 'Dreadnought'],
    nylon: ['Nylon Str Guitar', 'Nylon String Guitar', 'Classical Guitar'],
    bowed: ['Double Bass','Contrabass','Upright bass','Strings Tremolo','Pizzicato Strings','Solo Violin','Cello'],
    keys: ['Tine Electric Piano','Rhodes','Wurlitzer','E.Piano 2','FM Electric Piano'],
    piano: ['Electric Grand Piano', 'Grand Piano','Honky-Tonk Piano'],
    reed: ['Bass Clarinet','Bassoon','SopranoSax','English Horn','Cor Anglais','Contrabassoon'],
    flute: ['Bass Flute','Concert Flute','Pan_Flute','Shakuhachi'],
    freeReed: ['Harmonica','Bandoneón','Accordion','Reed Organ'],
    brass: ['Bass Trombone','French Horns','Trumpet','Tuba'],
    voice: ['Choir Aahs','Voice Oohs','Vocal Ensemble'],
    drums: ['Bass Drum','Timpani','Taiko drum'],
    metal: ['Steel Drums','Tubular Bells','Hi-Hat','Glockenspiel','Reverse Cymbal'],
    synth: ['Synth Bass 1','Analog Pad'], other: ['Harp','Mystery Patch']
  };
  for (const [family,names] of Object.entries(cases)) for (const name of names) {
    const patch = Object.freeze({ ...gm(0,name),bankId:'custom',bankMSB:3 });
    assert.equal(suggestedFamily(patch),family,name);
  }
  const unknown = {...gm(33,'Patch A'),bankId:'nonstandard'};
  assert.equal(suggestedFamily(unknown),'other');
  assert.equal(suggestedFamily({...unknown,tuning:[43,38,33,28]}),'bass');
  assert.equal(suggestedFamily({...unknown,layout:'strings'}),'bowed');
  assert.equal(suggestedFamily({...unknown,layout:'tablature'}),'acoustic');
  assert.equal(suggestedFamily({...unknown,isDrum:true,name:'Grand Piano'}),'drums');
});

test('family presets supply independent editable settings and round-trip without replacing other stages', () => {
  const song = createProject(), t = song.tracks[0];
  const before = structuredClone(song);
  assert.equal(suggestedFamily(t.instrument),'piano');
  assert.deepEqual(song,before);
  const responses = new Set();
  for (const {id} of FAMILIES) {
    const first = familyMix(id), {eq, compressor, effects, hint} = familyMix(id);
    assert.ok(hint.length > 10);
    assert.ok(eq.enabled && compressor.enabled);
    assert.equal(eq.bands.length,6);
    assert.deepEqual(readProcessing({eq,compressor}),{eq,compressor});
    responses.add(JSON.stringify(eq.bands));
    for (const freq of [20,80,400,1200,4000,16000,20000]) {
      const gain = eqResponse(eq,freq,44100);
      assert.ok(Number.isFinite(gain) && gain < 5);
    }
    const previous = {...cleanMix, profile:'pick', noise:18, processing:{eq:slapEq(), compressor}};
    t.mixEffects = {...previous,...effects};
    assert.equal(t.mixEffects.noise,18);
    assert.equal(t.mixEffects.processing,previous.processing);
    assert.equal(t.mixEffects.profile,'pick');
    assert.ok(t.mixEffects.room > 0);
    t.mixEffects.processing = {eq,compressor};
    assert.deepEqual(parseProject(JSON.stringify(song)),song);
    first.eq.bands[0].frequency = 800;
    first.compressor.ratio = 25;
    first.effects.drive = 90;
    assert.deepEqual(familyMix(id),{eq,compressor,effects,hint});
  }
  assert.equal(responses.size,FAMILIES.length);
});

test('model string pins survive paste, drag and transposition on a six-string guitar override', () => {
  const { makeNote, PPQ } = load('core/project');
  const { changeFamily, fingeringPatch } = load('core/modelling');
  const { rowsFor, retainedBassFingering } = load('core/instruments');
  const { adjustNotes, moveSelectedNotes, capturePattern, pasteAtMarker } = load('core/composition');
  const base = createProject().tracks[0];
  const track = changeFamily(base,'electric');
  const before = structuredClone(track);
  const patch = fingeringPatch(track);
  const rows = rowsFor(track.instrument, []);
  for (const articulation of ['pick', undefined]) {
    const note = { ...makeNote(42,0,PPQ), articulation, fingering:{string:5} };
    const pattern = capturePattern([note],'Sixth string',track.instrument);
    const [copy] = pasteAtMarker([],pattern,0,PPQ,patch).inserted;
    assert.deepEqual(copy.fingering, note.fingering);
    assert.deepEqual(moveSelectedNotes([copy],rows,0,1,PPQ,patch)[0].fingering,note.fingering);
    assert.equal(moveSelectedNotes([copy],rows,0,3,PPQ,patch)[0].fingering,undefined);
    const moved = adjustNotes([copy],new Set([copy.id]),patch,{kind:'transpose',semitones:12},null,PPQ);
    assert.equal(moved.notes[0].key,54);
    assert.deepEqual(moved.notes[0].fingering,note.fingering);
    assert.equal(retainedBassFingering(note,fingeringPatch(changeFamily(track,'bass')),42),undefined);
    const custom = changeFamily(track,'electric',{...track.instrument,tuning:[66,61,57,52,47,44]});
    assert.equal(retainedBassFingering(note,fingeringPatch(custom),42),undefined);
  }
  assert.deepEqual(track,before);
  assert.equal(fingeringPatch(base),base.instrument);
});
