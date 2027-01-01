// With a local Vite server and its current processor build:
// BROWSER=chromium node tests/adaptive-routing-browser.cjs http://127.0.0.1:5173/ out
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const [url, out] = process.argv.slice(2);
if (!url || !out) throw Error('Provide the Vite URL and report directory.');
const browserName = process.env.BROWSER || 'chromium';
const driver = require('playwright-core')[browserName];
fs.mkdirSync(out,{recursive:true});

async function exercise() {
  const {createProject, gm, makeTrack, makeNote} = await import('/src/core/project.ts');
  const {MUSESCORE_GENERAL: sf3} = await import('/src/core/soundfont.ts');
  const {spacePreset} = await import('/src/core/space.ts');
  const {cleanMix} = await import('/src/core/mix.ts');
  const {backingProject} = await import('/src/core/performance.ts');
  const engine = await window.ready;
  const monitor = engine.openMasterMonitor();
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const check = (v, label) => {if (!v) throw Error(label);};
  const rows = [];
  const timings = [];
  const devices = [];
  engine.onDeviceEvent = (event,reason) => devices.push({event,reason});
  const save = (test, data={}) => {
    const row = {test, banks:engine.routingHealth,...data};
    rows.push(row);
    console.log(JSON.stringify(row));
  };
  const measure = async (node, count=10) => {
    const samples = new Float32Array(node.fftSize);
    const started=performance.now();
    const clock=engine.voiceContext.currentTime;
    let peak = 0;
    for (let k=0;k<Math.max(count,90);k++) {
      await sleep(30);
      node.getFloatTimeDomainData(samples);
      for (const x of samples) peak = Math.max(peak,Math.abs(x));
      if(k+1>=count && peak>1e-6)break;
    }
    const timing={wallSeconds:(performance.now()-started)/1000, audioSeconds:engine.voiceContext.currentTime-clock};
    timings.push({testIndex:rows.length,...timing});
    check(peak>1e-6 && Number.isFinite(peak),'Silent or non-finite signal '+JSON.stringify({peak,timing,devices}));
    return peak;
  };
  const info = () => engine.routingHealth[0];
  const sound = {...cleanMix,body:7};
  const arrangement = (count, split=count) => {
    const song = createProject();
    song.bars = 1;
    song.tracks = Array.from({length:count}, (_,i) => {
      const instrument = gm(i%2 === 0 ? 0 : 40,i%2 === 0 ? 'Piano' : 'Violin');
      if (i>=split) instrument.bankId=sf3.id;
      const t = makeTrack(instrument);
      t.id = 'source-'+i;
      t.notes = [{...makeNote(48+(i%36), 0, 960, count>12 ? 34 : 80),id:'note-'+i}];
      return t;
    });
    return song;
  };
  const play = async (song,options={}) => {
    const before = JSON.stringify(song);
    check(await engine.play(song,()=>{}, {loop:false, metronome:false,...options}),'Playback cancelled');
    check(before===JSON.stringify(song),'Project changed during playback');
  };
  const stop = () => {
    engine.stop();
    check(engine.routingHealth.every(b => b.channels===0 && b.routes===0 && b.inserts===0),'Route leaked after stop');
  };
  const wav = async (song,method) => {
    const blob = await engine[method](song,new AbortController().signal,()=>{});
    const buffer = await blob.arrayBuffer();
    const samples = new Int16Array(buffer,44);
    const bytes = new DataView(buffer);
    let peak=0, energy=0, clipped=0;
    for(const x of samples) {
      peak=Math.max(peak,Math.abs(x));
      energy+=x*x;
      if(Math.abs(x)>=32767)clipped++;
    }
    check(peak>20 && clipped===0,'Silent or clipped '+method);
    const hash=await crypto.subtle.digest('SHA-256',buffer);
    return {rate:bytes.getUint32(24,true),channels:bytes.getUint16(22,true),samples:samples.length,
      peak:peak/32768,rms:Math.sqrt(energy/samples.length)/32768,clipped,
      sha256:Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,'0')).join('')};
  };
  try {
    check(info().outputs===4,'Initial bank should have four stereo outputs');
    save('startup',{sampleRate:engine.voiceContext.sampleRate});
    const single=arrangement(1);
    const track=single.tracks[0];
    engine.preview(track,60);
    save('audition',{peak:await measure(monitor.analyser)});
    stop();
    await play(single);
    check(info().routes===1 && info().inserts===0,'Dry ownership');
    engine.setInstrumentEffects(track.id,sound);
    check(info().inserts===1,'Enabling live effect did not acquire insert');
    save('effect switched on during playback',{peak:await measure(monitor.analyser)});
    stop();

    // Deliberately fail one decode, then stop during the next successful
    // decode. Neither may publish a half-initialized or obsolete graph.
    const original=engine.banks.get('generaluser');
    const load=engine.loadBank;
    const growth=arrangement(6);
    try {
      engine.loadBank=async()=>{throw Error('injected resize failure');};
      let failed=false;
      try { await play(growth); } catch (e) { failed=e.message==='injected resize failure'; }
      check(failed && engine.banks.get('generaluser')===original,'Failed resize discarded original');
      save('injected resize failure retained old bank');
      engine.loadBank=async function(...args) {
        const bank=await load.apply(engine,args);
        engine.stop();
        return bank;
      };
      check(!await engine.play(growth,()=>{}),'Cancelled resize started playback');
      check(engine.banks.get('generaluser')===original,'Cancelled resize replaced original');
      save('stop during resize retained old bank');
    } finally {engine.loadBank=load;}
    const live=makeTrack(gm(40,'Violin'));
    live.id='held';
    live.mixEffects=sound;
    const voice=await engine.openPerformance(live,growth);
    voice.press(69,84);
    const backing=backingProject(growth,growth,live,0,{notes:[makeNote(55,0,480)],duration:480});
    await play(backing,{keepPerformance:true});
    engine.setMaster(54);
    const held=engine.routingHealth;
    check(held.length===2 && held[0].routes===7 && held[1].routes===1,'Held channel lost during resize');
    save('held keyboard with accompaniment and previous take',{peak:await measure(monitor.analyser)});
    engine.stop(true);
    voice.release(69);
    await sleep(210);
    voice.press(74,96);
    save('held keyboard after stopping accompaniment',{peak:await measure(monitor.analyser)});
    voice.release(74);
    voice.close();
    check(engine.routingHealth.length===1 && info().channels===0,'Retired bank leaked');
    stop();

    const big=arrangement(64);
    for(const t of big.tracks)t.mixEffects={...cleanMix,noise:2};
    await play(big);
    check(info().outputs===67 && info().routes===64 && info().inserts===64,'Large graph ownership');
    save('64 independent inserts',{peak:await measure(monitor.analyser)});
    stop();
    await play(single);
    check(info().outputs===4,'Surplus outputs were not reclaimed');
    save('return to one track',{peak:await measure(monitor.analyser)});
    stop();

    const data=await (await fetch('/'+sf3.path)).blob();
    await engine.importSoundFont({id:sf3.id,name:sf3.name,data});
    const duo=arrangement(2,1);
    duo.tracks.forEach(t=>t.mixEffects=sound);
    let status;
    const isolated=engine.openMonitor(duo.tracks[1],s=>{status=s;});
    for(let i=0;i<600 && status!=='';i++)await sleep(50);
    check(status==='','Monitor unavailable '+status);
    await play(duo);
    check(engine.routingHealth.every(b => b.outputs===4 && b.routes===1 && b.inserts===1),'Cross-bank ownership');
    const [main, meter]=await Promise.all([measure(monitor.analyser),measure(isolated.analyser)]);
    const solo=engine.monitorTarget.routes.counts;
    check(solo.outputs===2 && solo.routes===1,'Monitor route was not isolated');
    save('SF2 and SF3 with independent inserts and isolated SF3 monitoring',{main,meter,isolated:solo});
    stop();
    isolated.close();

    const multi=arrangement(7,4);
    multi.space=spacePreset('studio');
    await play(multi);
    const [a,b]=engine.routingHealth;
    check(a.inserts===4 && b.inserts===3 && a.outputs===7 && b.outputs===6,'Incorrect per-bank room allocation');
    save('Recording Space per-bank sends',{peak:await measure(monitor.analyser)});
    stop();
    // The dual-bank Body insert's native biquads can vary by one PCM step
    // between offline renders in Chromium. Exercise its wet path above, then
    // compare identical dry projects exactly across a live bounce.
    duo.tracks.forEach(t=>delete t.mixEffects);
    const first=await wav(duo,'renderWav');
    const realtime=await wav(duo,'recordWav');
    const repeat=await wav(duo,'renderWav');
    save('two-bank recording and offline exports',{first,realtime,repeat});
    check(first.sha256===repeat.sha256,'Offline WAV changed after real-time recording');
    check(devices.length===0,'Device reported an interruption');
    return {rows,devices,timings};
  } finally {monitor.close();engine.dispose();}
}

(async()=>{
  const browser=await driver.launch({headless:true,
    executablePath:browserName==='chromium'?process.env.CHROMIUM_PATH:undefined});
  const errors=[];
  const data={platform:process.platform,browser:browserName,version:browser.version(),errors};
  try {
    const page=await browser.newPage({serviceWorkers:'block'});
    page.on('pageerror',e=>{errors.push(e.message);console.error(e.message);});
    page.on('console',m=>{if(m.type()==='error')console.error(m.text()); if(m.type()==='log'){console.log(m.text());try{const row=JSON.parse(m.text());if(row.test)(data.rows??=[]).push(row);}catch{}}});
    await page.route('**/routing.html',route=>route.fulfill({contentType:'text/html',body:'<!DOCTYPE html><button>Start audio</button>'}));
    await page.goto(new URL('/routing.html',url).href);
    await page.evaluate(async()=>{
      const {AudioEngine}=await import('/src/audio/engine.ts');
      document.querySelector('button').onclick=()=>{window.ready=AudioEngine.create();};
    });
    await page.locator('button').click();
    Object.assign(data,await page.evaluate(exercise));
    assert.deepEqual(errors,[]);
    data.pass=true;
  } catch(e) {data.pass=false;data.failure=e.message;throw e;}
  finally {
    fs.writeFileSync(path.join(out,browserName+'.json'),JSON.stringify(data,null,2)+'\n');
    await browser.close();
  }
})().catch(err=>{console.error(err);process.exitCode=1;});
