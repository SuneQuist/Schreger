const $ = id => document.getElementById(id);
const manifest = JSON.parse(document.querySelector('meta[name="schreger-audio"]')?.content || 'null');
const build = document.querySelector('meta[name="schreger-build"]')?.content;
const modulePath = name => './' + (manifest?.modules[name] ?? name);
function audioSession() {
    try {
        return navigator.audioSession;
    }
    catch {
        return undefined;
    }
}
function currentSession() {
    try {
        return audioSession()?.type;
    }
    catch {
        return undefined;
    }
}
function controlled() {
    try {
        return !!navigator.serviceWorker?.controller;
    }
    catch {
        return false;
    }
}
const buttons = [...document.querySelectorAll('[data-test]')];
const log = (data) => { $('report').textContent += JSON.stringify(data) + '\n'; };
$('status').textContent = 'Ready. Start with the native tone.';
document.addEventListener('securitypolicyviolation', e => log({ blockedBy: e.effectiveDirective }));
log({ build, controlled: controlled(), userAgent: navigator.userAgent, secure: isSecureContext, platform: navigator.platform, hardwareConcurrency: navigator.hardwareConcurrency, origin: location.origin, audioSession: !!audioSession() });
const wait = ms => new Promise(r => setTimeout(r, ms));
function deadline(p, ms, step) { let timer; return Promise.race([active ? finishable(p, active.signal) : p, new Promise((_, reject) => { timer = setTimeout(() => reject(Error(step + ' timed out')), ms); })]).finally(() => clearTimeout(timer)); }
let active, runNumber = 0, last;
function stop() { active?.abort(); }
function finishable(promise, signal) {
    return new Promise((resolve, reject) => {
        const cancel = () => reject(signal.reason ?? Error('Stopped'));
        if (signal.aborted)
            cancel();
        signal.addEventListener('abort', cancel, { once: true });
        promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel));
    });
}
function reply(port, predicate, abort) {
    return new Promise((resolve, reject) => {
        const finish = () => { port.removeEventListener('message', on); abort.removeEventListener('abort', cancel); };
        const cancel = () => { finish(); reject(Error('Stopped')); };
        const on = e => { for (const m of Array.isArray(e.data) ? e.data : [e.data]) {
            if (m?.type === 'coreResponseError') {
                finish();
                reject(Error(JSON.stringify(m.data)));
                return;
            }
            if (predicate(m)) {
                finish();
                resolve(m);
                return;
            }
        } };
        port.addEventListener('message', on);
        port.start();
        abort.addEventListener('abort', cancel, { once: true });
    });
}
const toneSettings = { "natural": { "touch": { "timing": 0, "velocity": 0, "pitch": 0, "attack": 0, "decay": 0, "release": 0, "tone": 0, "start": 0, "seed": 0, "contour": { "strike": 0.3, "sampleAttack": 0.2, "sampleSustain": -0.1 } } }, "expressive": { "touch": { "timing": 0, "velocity": 0, "pitch": 0, "attack": 0, "decay": 0, "release": 0, "tone": 0, "start": 0, "seed": 0, "contour": { "strike": 0.4, "sampleAttack": 0.3, "sampleSustain": -0.2 } } } };
async function run(kind) {
    if (active)
        return;
    const number = ++runNumber;
    buttons.forEach(b => b.disabled = true);
    $('session').disabled = $('rate').disabled = $('heard').disabled = true;
    $('heard').value = '';
    $('stop').disabled = false;
    $('status').textContent = 'Starting ' + kind + '…';
    let ctx, priorSession, abort = new AbortController(), stage = 'create context';
    active = abort;
    const started = performance.now();
    const mark = (step, extra = {}) => { stage = step; log({ number, test: kind, step, ms: Math.round(performance.now() - started), ...extra }); };
    try {
        if ($('session').checked && audioSession()) {
            try {
                priorSession = currentSession();
                audioSession().type = 'playback';
            }
            catch (e) {
                log({ sessionWarning: String(e) });
            }
        }
        const C = window.AudioContext || window.webkitAudioContext;
        if (!C)
            throw Error('Web Audio unavailable');
        const rate = Number($('rate').value);
        ctx = new C(rate ? { sampleRate: rate } : {});
        ctx.onstatechange = () => log({ test: kind, state: ctx.state, t: ctx.currentTime });
        mark('context', { requestedSession: $('session').checked, requestedRate: rate || 'default', state: ctx.state, rate: ctx.sampleRate, baseLatency: ctx.baseLatency, outputLatency: ctx.outputLatency, audioSession: currentSession() });
        // Called directly from the click, before a network or module await.
        await deadline(ctx.resume(), 5000, 'AudioContext.resume');
        mark('resumed', { state: ctx.state });
        if (kind !== 'native' && (!ctx.audioWorklet || typeof AudioWorkletNode !== 'function'))
            throw Error('AudioWorklet unavailable. Use HTTPS or localhost and check browser support.');
        const meter = ctx.createAnalyser();
        meter.fftSize = 2048;
        const gain = ctx.createGain();
        gain.gain.value = kind === 'native' ? .05 : .2;
        meter.connect(gain).connect(ctx.destination);
        let fault;
        const watch = node => {
            node.addEventListener('processorerror', () => {
                fault = 'AudioWorklet processorerror';
                gain.gain.value = 0;
                log({ test: kind, fault, stage });
                abort.abort(Error(fault));
            }, { once: true });
            return node;
        };
        let node;
        if (kind === 'native') {
            const osc = ctx.createOscillator();
            osc.frequency.value = 440;
            const now = ctx.currentTime;
            gain.gain.setValueAtTime(0, now);
            gain.gain.linearRampToValueAtTime(.05, now + .02);
            gain.gain.setValueAtTime(.05, now + .96);
            gain.gain.linearRampToValueAtTime(0, now + 1);
            osc.connect(meter);
            osc.start();
            osc.stop(now + 1);
        }
        else if (kind === 'worklet') {
            mark('load minimal worklet');
            await deadline(ctx.audioWorklet.addModule(modulePath('apple-probe-processor.js')), 8000, stage);
            node = watch(new AudioWorkletNode(ctx, 'schreger-compat-probe', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] }));
            node.connect(meter);
        }
        else {
            mark('load shipped worklet');
            await deadline(ctx.audioWorklet.addModule(modulePath('audio/spessasynth_processor.min.js')), 15000, stage);
            const count = kind === 'synth2' ? 2 : 67;
            mark('create synth', { outputs: count });
            node = watch(new AudioWorkletNode(ctx, 'schreger-synth', { numberOfOutputs: count, outputChannelCount: Array(count).fill(2), processorOptions: { convolverMode: false, sampleRate: ctx.sampleRate, initialTime: ctx.currentTime, processorConfig: { eventsEnabled: true } } }));
            const port = node.port;
            const ready = reply(port, m => m?.type === 'isFullyInitialized' && m.data?.type === 'sf3Decoder', abort.signal);
            if (kind === 'master') {
                const proc = watch(new AudioWorkletNode(ctx, 'schreger-processing', { numberOfInputs: 2, numberOfOutputs: 1, outputChannelCount: [2], channelCountMode: 'explicit', channelCount: 2 }));
                node.connect(proc, 0, 0);
                node.connect(proc, 0, 1);
                proc.connect(meter);
            }
            else
                node.connect(meter, 0);
            mark('await synth ready');
            await deadline(ready, 12000, stage);
            mark('fetch bundled bank');
            const res = await deadline(fetch('./soundfonts/generaluser.sf2', { integrity: manifest?.bank, signal: abort.signal, redirect: 'error' }), 30000, stage);
            if (!res.ok)
                throw Error('Bank HTTP ' + res.status);
            if (res.headers.get('content-type')?.includes('text/html'))
                throw Error('Bank returned HTML. Check the deployment path.');
            const buffer = await deadline(res.arrayBuffer(), 30000, 'Read bank');
            mark('load bank', { bytes: buffer.byteLength });
            const loaded = reply(port, m => m?.type === 'isFullyInitialized' && m.data?.type === 'soundBankManager', abort.signal);
            const send = (type, data) => port.postMessage({ type, data, channelNumber: -1 });
            port.postMessage({ type: 'soundBankManager', channelNumber: -1, data: { type: 'addSoundBank', data: { soundBankBuffer: buffer, bankOffset: 0, id: 'generaluser' } } }, [buffer]);
            await deadline(loaded, 30000, stage);
            const midi = (...bytes) => send('midiMessage', { messageData: new Uint8Array(bytes), channelOffset: 0, options: { time: ctx.currentTime } });
            midi(0xc0, 40);
            midi(0xb0, 7, 100);
            if (toneSettings[kind])
                port.postMessage({ type: 'attackShape', id: 69, shape: toneSettings[kind] });
            midi(0x90, 69, 96);
            setTimeout(() => { if (!abort.signal.aborted)
                midi(0x80, 69); }, 850);
        }
        mark('measure');
        let peak = 0, sum = 0, n = 0, nonfinite = 0;
        const a = new Float32Array(meter.fftSize);
        const clock = ctx.currentTime, t0 = performance.now();
        for (let i = 0; i < 20 && !abort.signal.aborted; i++) {
            await wait(50);
            meter.getFloatTimeDomainData(a);
            for (const x of a) {
                if (!Number.isFinite(x)) {
                    nonfinite++;
                    continue;
                }
                peak = Math.max(peak, Math.abs(x));
                sum += x * x;
                n++;
            }
        }
        const elapsed = (performance.now() - t0) / 1000, advance = ctx.currentTime - clock;
        if (abort.signal.aborted)
            throw Error('Stopped');
        if (nonfinite || !Number.isFinite(sum))
            fault = 'Nonfinite samples';
        if (ctx.state !== 'running' || advance <= 0)
            fault = 'Audio clock stopped';
        mark('result', { peak, rms: Math.sqrt(sum / Math.max(1, n)), nonfinite, clockSeconds: advance, wallSeconds: elapsed, state: ctx.state, fault: fault || null });
        $('status').textContent = fault ? fault + '. Copy report.' : peak < .00001 ? 'Internal meter is silent. Copy report.' : 'Internal signal detected. Did you hear it? Copy report.';
    }
    catch (e) {
        const stopped = abort.signal.aborted && abort.signal.reason?.name === 'AbortError';
        mark(stopped ? 'stopped' : 'error', { failedAt: stage, message: String(abort.signal.reason ?? e), state: ctx?.state });
        $('status').textContent = stopped ? 'Stopped.' : 'Check failed. Copy the report.';
    }
    finally {
        abort.abort();
        active = undefined;
        if (ctx)
            await deadline(ctx.close(), 1500, 'Close context').catch(e => log({ closeWarning: String(e) }));
        if (priorSession !== undefined)
            try {
                audioSession().type = priorSession;
            }
            catch (e) {
                log({ sessionWarning: String(e) });
            }
        last = { number, test: kind };
        $('session').disabled = $('rate').disabled = $('heard').disabled = false;
        $('stop').disabled = true;
        buttons.forEach(b => b.disabled = false);
    }
}
buttons.forEach(b => b.addEventListener('click', () => run(b.dataset.test)));
$('stop').onclick = stop;
$('copy').onclick = async () => { try {
    await navigator.clipboard.writeText($('report').textContent);
    $('status').textContent = 'Report copied.';
}
catch {
    const sel = getSelection(), range = document.createRange();
    range.selectNodeContents($('report'));
    sel.removeAllRanges();
    sel.addRange(range);
    $('status').textContent = 'Report selected. Copy it manually.';
} };
$('heard').onchange = () => { if (last)
    log({ ...last, heard: $('heard').value }); };
$('save').onclick = () => {
    const link = document.createElement('a');
    link.download = 'schreger-audio-check.jsonl';
    link.href = URL.createObjectURL(new Blob([$('report').textContent], { type: 'application/x-ndjson' }));
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
};
window.addEventListener('pagehide', stop);
