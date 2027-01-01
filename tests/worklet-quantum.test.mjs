import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { setTimeout as wait } from 'node:timers/promises';
import { build } from 'vite';

const bank = 'public/soundfonts/generaluser.sf2';

// Use the current sources, even when npm test precedes prepare-audio.
test('synth keeps routed samples and off-grid events through large host quanta', {
  skip: !existsSync(bank) && 'Requires the bundled GeneralUser SF2'
}, async () => {
  const bundle = await build({
    configFile: false, publicDir: false, logLevel: 'error',
    build: { write: false, target: 'es2022', minify: true,
      lib: { entry: resolve('src/audio/instrument-processor.ts'), name: 'Audio', formats: ['iife'] } }
  });
  const entry = (Array.isArray(bundle) ? bundle[0] : bundle).output.find(o => o.isEntry);
  const bytes = readFileSync(bank);
  const rate = 48000, frames = 16384;
  async function render(quantum, capacity, origin = 0, stale = false) {
    const port = { postMessage() {} };
    let Synth;
    const context = {
      sampleRate: rate, currentFrame: origin, currentTime: origin / rate,
      AudioWorkletProcessor: class { port = port; },
      registerProcessor(name, ctor) { if (name === 'schreger-synth') Synth = ctor; },
      TextDecoder, TextEncoder, performance, setTimeout, clearTimeout, ArrayBuffer,
      Uint8Array, Int8Array, Uint16Array, Int16Array, Uint32Array, Int32Array,
      Float32Array, Float64Array, DataView, WebAssembly, structuredClone, URL, atob, btoa
    };
    runInNewContext(entry.code, context);
    const processor = new Synth({ processorOptions: {
      sampleRate: rate, convolverMode: false, initialTime: stale ? 0 : origin / rate,
      processorConfig: { eventsEnabled: true, ...(capacity && { maxBufferSize: capacity }) }
    } });
    for (let i = 0; i < 500 && !port.onmessage; i++) await wait(10);
    assert.ok(port.onmessage, 'SoundFont processor did not initialize');
    const send = data => port.onmessage({ data });
    send({ type: 'soundBankManager', channelNumber: -1, data: { type: 'addSoundBank', data: {
      soundBankBuffer: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
      bankOffset: 0, id: 'generaluser'
    } } });
    const midi = (frame, ...message) => send({ type: 'midiMessage', channelNumber: -1,
      data: { messageData: new Uint8Array(message), channelOffset: 0, options: { time: (origin + frame) / rate } } });
    send({ type: 'instrumentOutput', channel: 0, slot: 1 });
    midi(0, 0xc0, 40);
    for (const frame of [61, 11007]) send({ type: 'stringBoundary', time: (origin + frame) / rate });
    midi(61, 0x90, 69, 96);
    midi(11007, 0x80, 69, 0);
    const outputs = Array.from({ length: 4 }, () => [new Float32Array(quantum), new Float32Array(quantum)]);
    const samples = new Float32Array(frames * 4);
    for (let at = 0; at < frames; at += quantum) {
      context.currentFrame = origin + at;
      context.currentTime = (origin + at) / rate;
      for (const pair of outputs) for (const ch of pair) ch.fill(0);
      assert.equal(processor.process([], outputs), true);
      for (let i = 0; i < 4; i++) samples.set(outputs[i >> 1][i & 1], i * frames + at);
    }
    assert.ok(samples.every(Number.isFinite));
    assert.ok(samples.subarray(2 * frames).some(x => Math.abs(x) > 1e-4), 'silent instrument route');
    return samples;
  }
  const standard = await render(128);
  assert.deepEqual(await render(256), standard);
  assert.deepEqual(await render(512), standard);
  assert.deepEqual(await render(256, 64), await render(64, 64));
  // The main thread can post a stale context time during startup. Both
  // synths are constructed on the same actual audio frame.
  const current = await render(128, undefined, 512);
  const stale = await render(128, undefined, 512, true);
  assert.ok(current.every((x, i) => x === stale[i]), 'stale UI clock changed the routed samples');
});
