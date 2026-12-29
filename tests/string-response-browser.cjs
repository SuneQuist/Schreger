// Run against a Vite dev server prepared with npm run dev. Use the same
// Chromium and banks on the two checkouts. The stimulus is frozen here so a
// future preset change can't silently change both sides of the comparison.
// CHROMIUM_PATH=... node tests/string-response-browser.cjs http://127.0.0.1:5173 [new-directory]
// Optionally set SCHREGER_TEST_SF3 to a second GM bank. MATRIX_SMOKE=1 runs the core cases.
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

function cases(smoke) {
  const tests = [];
  for (const evolving of [false, true]) {
    const add = (name, values = {}) => tests.push({ name, evolving, ...values });
    add('proxy', { save:true, repeatCheck:true });
    add('proxy-standard', { quality:'standard' });
    add('medium', { action:50 });
    add('contact', { action:35, save:true });
    add('low', { action:10 });
    add('rc28-bright', { rig:'bright', save:true });
    add('rc28-factory', { rig:'factory' });
    add('upper-0', { harmonics:0 });
    add('upper-100', { harmonics:100 });
    add('contact-off', { dynamic:false });
    if (smoke) continue;
    // Keep every other parameter fixed, including velocity and playing hand.
    for (const value of [25, 50]) add('upper-'+value, { harmonics:value });
    for (const field of ['decay','stiffness','matDamping','damping','hardness','displacement',
      'strength','position','pickup','action','impact','gauge','tension','duration','direction',
      'fretHardness','restitution','friction']) {
      // A high-action no-contact stroke cannot demonstrate restitution.
      const colliding = ['impact','direction','fretHardness','restitution','friction'].includes(field);
      for (const v of [0,100]) add(field+'-'+v, { ...(colliding && {action:35}), [field]:v });
    }
    add('contact-35-off', { action:35, dynamic:false });
    for (const material of ['steel','plated','nickel','nylon']) add('material-'+material, { material });
    for (const gesture of ['finger','pick','slap','pop']) {
      for (const velocity of [40,70,98,124]) {
        if (gesture === 'pop' && velocity === 98) continue; // already "medium"
        add(gesture+'-'+velocity, { gesture, velocity, action:50 });
      }
    }
    add('D-fret-5', { string:1 });
    add('D-fret-5-medium', { string:1, action:50 });
    add('E-open', { key:28, string:3, action:50 });
    add('G-fret-12', { key:55, action:50 });
    add('repeat', { pattern:'repeat', action:50 });
    add('simultaneous', { pattern:'simultaneous', action:50 });
    add('blend', { path:'current' });
    add('sample', { path:'sample' });
  }
  return tests;
}

async function start({ second }) {
  const { AudioEngine } = await import('/src/audio/engine.ts');
  const { createProject, PPQ, gm, parseProject } = await import('/src/core/project.ts');
  const { materialPreset } = await import('/src/core/physical.ts');
  const { auditionProject, analyse } = await import('/src/audio/reference.ts');
  const { inspectStage, stageTiming, bandPower } = await import('/src/audio/inspection-analysis.ts');
  const { frameMeter } = await import('/src/audio/spectrum.ts');
  const { pcmWav } = await import('/src/export/wav.ts');
  const { readSoundFont } = await import('/src/core/soundfont.ts');
  const engine = await AudioEngine.create();
  const version = (await (await fetch('/package.json')).json()).version;
  const signal = new AbortController().signal;
  const check = (v, why) => { if (!v) throw Error(why); };
  const builtIn = gm(36,'Slap Bass 1');
  let patch = builtIn;
  // A single, unpadded-to-silence Hann window for an independent edge check.
  // This favours mid-window vibration and underweights the initial transient.
  const meters = new Map();
  function hann(audio, a, b) {
    const rate = audio.sampleRate, i = Math.round(a*rate/1000), n = Math.round(b*rate/1000)-i;
    const size = 2 ** Math.ceil(Math.log2(n));
    if (!meters.has(size)) meters.set(size, frameMeter(size));
    const spectrum = meters.get(size)(audio.getChannelData(0),audio.getChannelData(1),i,n);
    return 10*Math.log10(bandPower(spectrum,rate/size,3000,3300)/(.375*n*size));
  }
  function measure(stage,key,details) {
    const pitchHz = key===43 ? 98 : 440 * 2 ** ((key - 69) / 12);
    const time = stageTiming(stage);
    const read = (startMs,endMs,lowHz=3000,highHz=3300) =>
      inspectStage(stage,{pitchHz,startMs,endMs,align:false,lowHz,highHz},time);
    const whole = read(0,224), air = read(0,224,2000,5000), attack = read(0,40), sustain = read(80,180);
    check(Number.isFinite(whole.level), 'Silence in '+stage.name);
    const main = {
      stage:stage.name, rmsDb:whole.level, peakDb:20*Math.log10(whole.peak),
      centroidHz:whole.centroid, above1kPct:100*whole.highShare, band2to5kPct:100*air.bandShare,
      riseMs:whole.riseMs, first12dbDropMs:whole.dropMs,
      attackRmsDb:attack.level, sustainRmsDb:sustain.level,
      attackHighPct:100*attack.highShare, sustainHighPct:100*sustain.highShare,
      band3to3p3kPct:100*whole.bandShare, bandDb:whole.bandDb, partial33Db:10*Math.log10(whole.harmonics[32]),
      attackBandDb:attack.bandDb, sustainBandDb:sustain.bandDb, bandChangeDb:sustain.bandDb-attack.bandDb,
      cutSensitive:whole.edgeSensitive||attack.edgeSensitive||sustain.edgeSensitive,
      hannAttackDb:hann(stage.audio,0,40), hannSustainDb:hann(stage.audio,80,180),
      hannMiddleDb:hann(stage.audio,40,80), hannLateDb:hann(stage.audio,120,220)
    };
    if (details) {
      const reading = analyse({left:stage.audio.getChannelData(0),right:stage.audio.getChannelData(1),rate:stage.audio.sampleRate});
      main.detectedPitchHz = reading.hz;
      main.pitchConfidencePct = reading.confidence*100;
      main.outsideHarmonicsPct = reading.frames[0].offGrid*100;
    }
    return main;
  }
  if (second) {
    const file = document.querySelector('#bank-test').files[0];
    const bank = await readSoundFont(file);
    await engine.importSoundFont(bank);
    patch = engine.presets.find(x=>x.bankId===bank.id&&!x.isDrum&&!x.bankLSB&&!x.bankMSB&&x.program===36);
    check(patch,'No Slap Bass 1 in second bank');
  }
  window.experiment = async function run(q) {
    const {name,evolving,rig='proxy',quality='high',gesture='pop',velocity=98,key=43,string=0,
      pattern='single',path='model',dynamic=true} = q;
    const p = createProject(), t = p.tracks[0], proxy = rig==='proxy', bright=rig==='bright';
    p.seed = 634;
    p.bpm = 120;
    t.id = 'bass';
    t.name = 'Slap Bass 1';
    t.instrument = patch;
    t.modelling = {override:'bass'};
    Object.assign(t.sound,{volume:80,pan:0,reverb:0,chorus:0,echo:0});
    const material = q.material ? materialPreset(q.material) : proxy
      ? { preset:'custom',stiffness:83,density:73,damping:q.matDamping??15,roughness:64,hardness:87,
        harmonics:q.harmonics??75,decay:q.decay??6,inharmonicity:58,resonance:78 }
      : { preset:bright?'custom':'plated',stiffness:62,density:70,damping:38,roughness:51,hardness:65,
        harmonics:bright?100:63,decay:bright?0:39,inharmonicity:43,resonance:62 };
    const physical = {enabled:true,quality,material,
      vibration:evolving?{enabled:true,coupling:42,body:45}:undefined,
      strings:{gauge:q.gauge??50,tension:q.tension??(proxy?41:50),scale:proxy?34.21:34,
        action:q.action??(proxy?90:43),sympathy:30,pickup:q.pickup??(proxy?28:bright?10:39),winding:'round'},
      contact:{hardness:q.hardness??(proxy||bright?85:50),duration:q.duration??(proxy?33:50),
        displacement:q.displacement??(proxy?65:50),impact:q.impact??50,brightness:50,tail:50,releaseNoise:15},
      frets:{enabled:dynamic,material:'steel',hardness:q.fretHardness??64,restitution:q.restitution??42,
        friction:q.friction??32,direction:q.direction??72,residual:28},
      companion:{enabled:false,count:1,material:'steel',interval:12,volume:35,velocity:50,offset:2.5,detune:3,
        duration:90,damping:42,attack:23,release:41,pan:0,noise:18,strike:'shared'}};
    t.articulation = {enabled:true,blend:50,strength:q.strength??55,stiffness:q.stiffness??(proxy?33:40),
      damping:q.damping??(proxy?14:40),variation:0,position:q.position??(proxy?64:40),buzz:35,
      contact:45,friction:30,legato:80,physical};
    const gate = Math.round(.448*PPQ);
    const note = {id:'pop',key,velocity,start:0,duration:gate,actions:{strike:gesture,mute:'none',transition:'normal',bend:2},
      articulation:gesture,fingering:{string}};
    t.notes = pattern==='repeat' ? [{...note,duration:gate/2},{...note,id:'again',start:gate/2,duration:gate/2}]
      : pattern==='simultaneous' ? [note,{...note,id:'d',key:38,fingering:{string:1}}] : [note];
    const s = auditionProject(p,t,{path,mode:'notes',selection:t.notes.map(n=>n.id),seconds:.224,
      room:false,key,velocity,start:0});
    let trace;
    const before = performance.now();
    const wav = await engine.renderWav(s,signal,()=>{},undefined,{seconds:.224,receive:q=>trace=q});
    const renderMs = performance.now()-before;
    const bytes = await wav.arrayBuffer(), pcm = new Int16Array(bytes,44);
    const final = trace.stages.at(-1), attack = trace.attacks[0], rate = final.audio.sampleRate;
    check(final.name==='Final output'&&final.audio.length===Math.round(rate*.224),'Wrong tap length');
    check(trace.sampleAttacks===(path==='model'?0:1),'Wrong sample routing');
    check(trace.attacks.length===(path==='sample'?0:t.notes.length),'Wrong string routing');
    if (attack) {
      check(attack.gesture===gesture&&attack.velocity===velocity&&attack.evolving===evolving,'Wrong gesture or solver');
      for(const n of t.notes) check(trace.attacks.some(a=>a.key===n.key&&a.open===[43,38,33,28][n.fingering.string]&&a.fret===n.key-a.open),'Wrong string');
      check(attack.partials.every(m=>m.hz<.47*rate&&Number.isFinite(m.energy)&&m.loss>=0),'Invalid oscillator');
      check(attack.partials.length===attack.modes,'Mode count mismatch');
      if(!dynamic||q.impact===0) check(!attack.impacts,'Contact should be bypassed');
    }
    for (let ch=0;ch<2;ch++) {
      const samples = final.audio.getChannelData(ch);
      check(samples.every((v,i)=>Math.abs(v-pcm[2*i+ch]/32768)<.00005), 'WAV sample mismatch');
    }
    if(q.repeatCheck) {
      const plain = new Int16Array(await (await engine.renderWav(s,signal,()=>{})).arrayBuffer(),44);
      check(plain.length===pcm.length&&pcm.every((x,i)=>Math.abs(plain[i]-x)<=1),'Inspection changed ordinary playback');
    }
    const identity = {version,bank:second?'Second GM':'GeneralUser GS',model:evolving?'Evolving':'Classic',name};
    const sum = attack?.partials.reduce((s,m)=>s+m.energy,0);
    const share = test=>sum ? 100*attack.partials.reduce((s,m)=>s+(test(m)?m.energy:0),0)/sum : undefined;
    const detail = name==='proxy'||name==='medium'||name==='contact'||name==='rc28-bright'||name==='rc28-factory'||name==='proxy-standard';
    const diagnostics = attack?.diagnostics, contact = diagnostics?.contact;
    if (diagnostics) {
      check(diagnostics.frames.length>1&&Math.abs(diagnostics.initialEnergy-sum)<1e-10,'Invalid probe');
      if(contact) check(contact.points.reduce((n,p)=>n+p.impacts,0)===attack.impacts,'Crown counts disagree');
      if(pattern==='single'&&gesture==='pop'&&evolving)
        check(attack.displacement<0&&attack.speed===0,'Pop must start lifted and at rest');
    }
    const picked = detail ? trace.stages : trace.stages.filter(s=>['Free vibration','String vibration','Pickup response','Final output'].includes(s.name));
    const rows = picked.map(stage=>({...identity,...measure(stage,key,stage===final)}));
    const summary = {...rows.at(-1),quality,gesture,velocity,key,string,pattern,path,rate,gateMs:trace.releaseMs,
      sampleAttacks:trace.sampleAttacks,strings:trace.attacks.length,contacts:attack&&trace.attacks.reduce((c,a)=>c+a.impacts,0),
      modes:attack?.modes,highestHz:attack?.highestHz,initial1to2Pct:share(m=>m.n<=2),initialUpperPct:share(m=>m.hz>=1000),
      initialBandPct:share(m=>m.hz>=3000&&m.hz<=3300),firstX:attack?.displacement,firstY:attack?.speed,renderWallMs:renderMs};
    if (diagnostics) Object.assign(summary, {
      bandwidth95Hz:diagnostics.bandwidthHz,initialEnergy:diagnostics.initialEnergy,
      maxInitDisp:diagnostics.peakDisplacement,peakStrikeSpeed:diagnostics.peakVelocity,
      minGap:contact?.points.length?Math.min(...contact.points.map(p=>p.minGap)):undefined,
      firstContactMs:contact?.firstMs, transferred:contact?.transferred, dissipated:contact?.dissipated,
      peakImpulse:contact?.maxImpulse
    });
    const partials = detail && attack ? attack.partials.map((m,i)=>{
      const mode = {...identity,order:m.n,idealHz:attack.partials[0].hz*m.n,actualHz:m.hz,
        initialPct:100*m.energy/sum,lossPerSecond:m.loss,pickupWeight:m.weight};
      if(diagnostics) {
        mode.beforeFirstContact = contact?.before[i];
        mode.afterFirstContact = contact?.after[i];
        for(const ms of [10,40,120,180]) {
          // Snapshots are sampled in the simulation. Record the actual time.
          const f = diagnostics.frames.find(frame=>frame.ms>=ms);
          if(f){
            mode['t'+ms+'Ms'] = f.ms;
            mode['freq'+ms+'Hz'] = f.fundamental*m.hz/attack.partials[0].hz;
            mode['observed'+ms] = f.actual[i];
            mode['free'+ms] = f.free[i];
          }
        }
      }
      return mode;
    }) : [];
    const files = {};
    if (q.save) {
      const basename = 'G2-'+name+'-'+identity.model;
      files[basename+'.music.json'] = JSON.stringify(parseProject(JSON.stringify({...s,name:basename,timeSignature:[4,4]})),null,2);
      const n = Math.round(.64*rate);
      const clip = pcmWav([bytes.slice(44,44+4*n)],rate,n);
      const a = new Uint8Array(await clip.arrayBuffer());
      let text='';
      for(let i=0;i<a.length;i+=8192)text+=String.fromCharCode(...a.subarray(i,i+8192));
      files[basename+'.wav'] = btoa(text);
    }
    const samples = evolving && ['proxy','blend','sample'].includes(name)
      ? Array.from(pcm.slice(0,Math.round(.224*rate)*2)) : undefined;
    return {summary,rows,partials,files,samples};
  };
  window.closeExperiment = () => engine.dispose();
  return version;
}

function csv(rows) {
  const keys = [...new Set(rows.flatMap(r=>Object.keys(r)))];
  const field = x=>Number.isFinite(x)? Number(x.toPrecision(10)):typeof x==='string'?JSON.stringify(x):typeof x==='boolean'?x:'';
  return [keys.join(','),...rows.map(r=>keys.map(k=>field(r[k])).join(','))].join('\n')+'\n';
}
(async()=>{
  const [url='http://127.0.0.1:5173',dir] = process.argv.slice(2);
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  const smoke = !!process.env.MATRIX_SMOKE, extra = process.env.SCHREGER_TEST_SF3;
  const summary=[], stages=[], modes=[], clips={};
  try {
    let baseline;
    for (const second of extra?[false,true]:[false]) {
      const all = second ? ['proxy','blend','sample'].map((name,i)=>({name,evolving:true,path:['model','current','sample'][i]})) : cases(smoke);
      const pcm={};
      // Release all OfflineAudioContexts between batches. Avoid initializing
      // the full editor and its own live engine for a renderer-only test.
      let index=0, retries=0;
      while(index<all.length){
        const end=Math.min(index+8,all.length);
        const page = await browser.newPage(), errors=[];
        page.on('pageerror',err=>errors.push(err.message));
        try {
          await page.route('**/matrix-blank',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><body></body>'}));
          await page.goto(new URL('/matrix-blank',url).href);
          if(second) {
            await page.evaluate(()=>{const el=document.createElement('input');el.type='file';el.id='bank-test';document.body.appendChild(el);});
            await page.locator('#bank-test').setInputFiles(extra);
          }
          const version = await page.evaluate(start,{second});
          while(index<end) {
            const q=all[index];
            const {summary:r,rows,partials,files,samples}=await page.evaluate(q=>window.experiment(q),q);
            assert.equal(r.version,version);
            assert.equal(r.rate,summary[0]?.rate??r.rate);
            summary.push(r);
            stages.push(...rows);
            modes.push(...partials);
            Object.assign(clips,files);
            if(samples) pcm[q.name]=samples;
            index++;
            console.log(index,all.length,version,r.model,q.name,r.centroidHz.toFixed(2),r.above1kPct.toFixed(2),r.contacts,r.renderWallMs.toFixed(0));
          }
          await page.evaluate(()=>window.closeExperiment());
        } catch(e) {
          if(!e.message.includes('Target crashed')||++retries>3) throw e;
          console.warn('Restarting Chromium page after memory pressure',index);
        } finally {await page.close().catch(()=>{});}
        assert.deepEqual(errors,[]);
      }
      if(second) {
        assert.deepEqual(pcm.proxy,baseline.proxy);
        if(!smoke)for(const route of ['blend','sample'])assert.notDeepEqual(pcm[route],baseline[route]);
      } else baseline=pcm;
    }
    const compare = summary.filter(r=>r.model==='Evolving'&&r.bank==='GeneralUser GS');
    const get = name=>compare.find(r=>r.name===name);
    assert.ok(get('proxy').modes > get('proxy-standard').modes);
    assert.ok(get('upper-100').initialUpperPct>get('upper-0').initialUpperPct);
    assert.ok(get('low').contacts>0);
    if(!smoke){
      assert.ok(get('decay-0').sustainHighPct>get('decay-100').sustainHighPct);
      assert.ok(get('pop-124').initialUpperPct>get('finger-40').initialUpperPct);
      assert.notEqual(get('pickup-0').centroidHz,get('pickup-100').centroidHz);
    }
    if(dir){
      fs.mkdirSync(dir);
      for(const [name,data] of Object.entries(clips))
        fs.writeFileSync(path.join(dir,name),data,name.endsWith('.wav')?'base64':'utf8');
      for(const [name,rows] of Object.entries({summary,stages,modes}))
        fs.writeFileSync(path.join(dir,name+'.csv'),csv(rows));
    }
    console.log('Passed',summary.length,'renders,',stages.length,'stages and',modes.length,'mode readings');
  } finally { await browser.close(); }
})().catch(err=>{console.error(err);process.exitCode=1;});
