import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test, after, before } from 'node:test';
import { createServer } from 'vite';
import { SoundBankLoader, SpessaSynthProcessor } from 'spessasynth_core';

const sf2 = 'public/soundfonts/generaluser.sf2';
const sf3 = 'public/soundfonts/musescore-general.sf3';
const bank = file => {
  const b = readFileSync(file);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
};
const patch = (program, bankMSB = 0, isDrum = false) =>
  ({ name:'Probe', program, bankMSB, bankLSB:0, isDrum });

let server, openPresetSampler;
before(async () => {
  // Load the actual worker-side module with the app's TypeScript resolver.
  server = await createServer({configFile:false, appType:'custom', logLevel:'error',
    optimizeDeps:{noDiscovery:true}, server:{middlewareMode:true, hmr:false, watch:null}});
  ({openPresetSampler} = await server.ssrLoadModule('/src/audio/preset-sampler.ts'));
});
after(async () => { await server?.close(); });

test('preset sampler rejects invalid containers and sample rates before allocating probes', async () => {
  await assert.rejects(openPresetSampler(new ArrayBuffer(16), 24000), /SoundFont/);
  const bytes = new TextEncoder().encode('RIFF\x04\x00\x00\x00sfbk');
  await assert.rejects(openPresetSampler(bytes.buffer, NaN), /sample rate/);
});

test('dry banked probe matches a fresh MIDI processor and stays identical after unrelated notes', {
  skip: !existsSync(sf2) && 'Requires the bundled GeneralUser SF2'
}, async () => {
  const rate = 24000;
  const sampler = await openPresetSampler(bank(sf2), rate);
  const synth = new SpessaSynthProcessor(rate, { eventsEnabled:false, effectsEnabled:false });
  try {
    await synth.ready;
    synth.soundBankManager.addSoundBank(SoundBankLoader.fromArrayBuffer(bank(sf2)), 'reference');
    synth.controllerChange(0, 0, 12);
    synth.controllerChange(0, 32, 0);
    synth.programChange(0, 0);
    assert.equal(synth.midiChannels[0].preset?.bankMSB, 12);
    synth.noteOn(0, 60, 109);
    const expected = {left:new Float32Array(5352), right:new Float32Array(5352)};
    for (let i=0; i<5352; i+=128)
      synth.process(expected.left, expected.right, i, Math.min(128, 5352-i));
    const actual = sampler.render(patch(0, 12), 60, 109, 223);
    assert.ok(actual.left.some(x => Math.abs(x) > 1e-4));
    assert.deepEqual(actual, expected);
    assert.notDeepEqual(sampler.render(patch(0), 60, 109, 223), actual);
    const attack = sampler.render(patch(37), 43, 96, 224);
    const drum = sampler.render(patch(0, 0, true), 36, 104, 130);
    assert.ok(drum.right.some(x => Math.abs(x) > 1e-4));
    sampler.render(patch(89), 70, 127, 471);
    assert.deepEqual(sampler.render(patch(37), 43, 96, 224), attack);
    assert.deepEqual(sampler.render(patch(0, 12), 60, 109, 223), expected);
    assert.throws(() => sampler.render(patch(0, 127), 60, 100, 120), /absent/);
    for (const params of [[128,100,220],[60,0,220],[60,128,220],[60,98,Infinity],[60,98,0]])
      assert.throws(() => sampler.render(patch(0), ...params), /Invalid/);
  } finally {
    synth.destroy();
    sampler.close();
  }
  sampler.close();
  assert.throws(() => sampler.render(patch(0), 60, 109, 200), /closed/);
});

test('SF3 preset probes decode once and repeat across pitch and velocity changes', {
  skip: !existsSync(sf3) && 'Requires optional MuseScore General SF3'
}, async () => {
  const sampler = await openPresetSampler(bank(sf3), 48000);
  try {
    const p = patch(33);
    const first = sampler.render(p, 43, 74, 199);
    assert.equal(first.left.length, 9552);
    assert.ok(first.right.some(x => Math.abs(x) > 1e-4));
    assert.notDeepEqual(first, sampler.render(p, 43, 106, 199));
    assert.notDeepEqual(first, sampler.render(p, 52, 74, 199));
    assert.deepEqual(first, sampler.render(p, 43, 74, 199));
  } finally {
    sampler.close();
  }
});
