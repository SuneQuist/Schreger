// Production build: node tests/humanize-browser.cjs dist chromium,webkit
// Set SHOTS for evidence. SECOND_BANK=1 installs the additional bundled bank.
// CHECK_LUFS=1 uses a local ffmpeg ebur128 meter to check the actual A/B gains.
'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const http=require('node:http');
const pw=require('playwright-core');
const {openHumanize,humanizeDialog}=require('./humanize-launcher.cjs');

// Original diagnostic duet. Each channel has three groups of four connected
// quarter notes with a quarter rest at each break. MIDI format 1 at 480 PPQ.
function phraseMidi(){
  function part(ch,name,program,keys){
    const events=[0,255,3,name.length,...Buffer.from(name),0,192+ch,program];
    keys.forEach((key,i)=>events.push(...(i&&i%4===0?[131,96]:[0]),
      144+ch,key,126,131,96,128+ch,key,0));
    events.push(0,255,47,0);
    const head=Buffer.from('4d54726b00000000','hex');
    head.writeUInt32BE(events.length,4);
    return Buffer.concat([head,Buffer.from(events)]);
  }
  return Buffer.concat([Buffer.from('4d546864000000060001000201e0','hex'),
    part(0,'Flute',73,[60,62,64,67,65,64,65,62,66,64,62,60]),
    part(1,'Piano',0,[48,47,45,43,41,43,45,47,45,47,43,48])]);
}

// Same original diagnostic as tests/rc642-phrases.cjs, in MIDI form.
// The two banks both contain this GM program with the same instrument name.
function trumpetMidi(){
  const data=[0,192,56];
  const vlq=n=>n<128?[n]:[128|(n>>7),n&127];
  let end=0;
  for(const [at,key,duration] of [[0,60,528],[960,60,365],[1440,64,442],[1920,67,1824],
    [3840,72,2352],[6720,69,528],[7680,67,528],[8640,65,883],[9600,64,922],[10560,62,874],[11520,60,3053]]){
    data.push(...vlq(at-end),144,key,98,...vlq(duration),128,key,0);
    end=at+duration;
  }
  data.push(0,255,47,0);
  const head=Buffer.from('4d546864000000060000000103c04d54726b00000000','hex');
  head.writeUInt32BE(data.length,18);
  return Buffer.concat([head,Buffer.from(data)]);
}

// Observe actual stereo buffers and gain nodes, leaving Web Audio playback
// intact. A pressed toggle by itself is insufficient proof of a working A/B.
function observePreview(){
  const {connect}=AudioNode.prototype;
  const {start}=AudioBufferSourceNode.prototype;
  const targets=new WeakMap();
  window.previewBuffers=[];
  AudioNode.prototype.connect=function(node,...rest){
    if(this instanceof AudioBufferSourceNode&&node instanceof GainNode)targets.set(this,node);
    return connect.call(this,node,...rest);
  };
  AudioBufferSourceNode.prototype.start=function(when,...rest){
    const target=targets.get(this);
    if(target&&this.context instanceof AudioContext&&this.buffer?.duration>=1&&this.buffer.numberOfChannels===2)
      window.previewBuffers.push({buffer:this.buffer,target,when});
    return start.call(this,when,...rest);
  };
}

// Send only the measured stereo comparison buffers to a separate local meter.
// This runs after the switches so sample extraction cannot delay the audition.
async function integratedLevels(p,gains){
  const {spawnSync}=require('node:child_process');
  const levels=[];
  for(const [index,gain] of gains.entries()){
    const {rate,data}=await p.evaluate(({index,gain})=>{
      const {buffer}=window.previewBuffers.slice(-2)[index];
      const l=buffer.getChannelData(0),r=buffer.getChannelData(1);
      const samples=new Float32Array(l.length*2);
      for(let i=0;i<l.length;i++){
        samples[2*i]=l[i]*gain;
        samples[2*i+1]=r[i]*gain;
      }
      const bytes=new Uint8Array(samples.buffer);
      let binary='';
      for(let i=0;i<bytes.length;i+=16384)binary+=String.fromCharCode(...bytes.subarray(i,i+16384));
      return {rate:buffer.sampleRate,data:btoa(binary)};
    },{index,gain});
    const result=spawnSync('ffmpeg',['-hide_banner','-nostats','-f','f32le','-ar',String(rate),'-ac','2',
      '-i','pipe:0','-af','ebur128=framelog=verbose','-f','null','-'],{input:Buffer.from(data,'base64'),encoding:'utf8'});
    if(result.error)throw result.error;
    assert.equal(result.status,0,result.stderr);
    const lufs=Number(result.stderr.match(/Integrated loudness:\s+I:\s+(-?[0-9.]+) LUFS/)?.[1]);
    assert(Number.isFinite(lufs)&&lufs>-70,result.stderr);
    levels.push(lufs);
  }
  console.log('FFmpeg EBU R128 integrated loudness after A/B gain (LUFS)',levels);
  assert(Math.abs(levels[0]-levels[1])<=.3);
}

async function exercise(kind,url){
  const b=await pw[kind].launch(kind==='chromium'?{executablePath:process.env.CHROMIUM_PATH}:{});
  const p=await b.newPage({viewport:{width:1440,height:910},serviceWorkers:'block'});
  const faults=[];
  p.on('pageerror',e=>faults.push(e.message));
  p.on('dialog',d=>d.accept());
  p.setDefaultTimeout(60000);
  const key='music-studio-v1-project',dlg=humanizeDialog(p);
  const btn=(name,root=dlg)=>root.getByRole('button',{name,exact:true}).first();
  const click=(name,root)=>btn(name,root).click();
  const label=name=>dlg.getByLabel(name,{exact:true});
  const scope=label('Scope');
  const read=()=>p.evaluate(k=>JSON.parse(localStorage.getItem(k)).tracks,key);
  const saved=async(n1,n2=0)=>{
    await p.waitForFunction(([k,a,b])=>{
      const t=JSON.parse(localStorage.getItem(k))?.tracks;
      return t?.length===2&&t.every((part,i)=>part.notes.length===12&&
        part.notes.filter(n=>n.rebuilt).length===(i?b:a));
    },[key,n1,n2]);
    return read();
  };
  const shot=async label=>{if(process.env.SHOTS)await p.screenshot({
    path:path.resolve(process.env.SHOTS,kind+'-humanize-'+label+'.png')});};
  const importMidi=async(name,buffer)=>{
    await click('Import',p);
    await p.locator('dialog[open] input[type=file]').first().setInputFiles({name,mimeType:'audio/midi',buffer});
    await p.locator('input[name=import-mode][value=new]').check();
    await click('Open composition',p);
  };
  const ready=async()=>{
    await dlg.waitFor();
    await p.waitForFunction(()=>document.querySelector('dialog[open][aria-label=Humanize][aria-busy=false]'),null,{timeout:150000});
    assert.deepEqual(await dlg.locator('[role=alert]').allTextContents(),[]);
  };
  const current=()=>scope.evaluate(s=>s.selectedOptions[0].textContent.trim());
  const choose=async name=>{
    if(await current()!==name)await scope.selectOption({label:name});
    await ready();
    assert.equal(await current(),name);
  };
  const open=async name=>{
    await openHumanize(p);
    if(name)await choose(name);
    else await ready();
  };
  const finish=async name=>{await click(name);await dlg.waitFor({state:'hidden'});};
  const apply=()=>finish('Apply recommendation');
  const select=async(...indices)=>{
    await p.locator('.grid-notes').press('Escape');
    const notes=p.locator('.grid-notes > rect[fill="var(--note-fill)"],.grid-notes > rect[fill="var(--note-selected)"]');
    for(const i of indices)await notes.nth(i).click({modifiers:['Shift']});
    assert.equal(await p.locator('.grid-notes > rect[fill="var(--note-selected)"]').count(),indices.length);
  };
  const expose=async loc=>{
    const details=loc.locator('xpath=ancestor::details[not(@open)][1]/summary');
    if(await details.count())await details.click();
  };
  const geometry=parts=>parts.map(t=>t.notes.map(({id,key,start,duration})=>[id,key,start,duration]));
  const playback=parts=>parts.map(({notes,instrument,modelling,sound,automation,enhancement,balance,humanized,reconstruction})=>
    ({notes,instrument,modelling,sound,automation,enhancement,balance,humanized,reconstruction}));
  const preview=async()=>{
    await click('Preview');
    await dlg.getByRole('button',{name:/Stop preview|Replay/}).or(dlg.locator('[role=alert]')).first().waitFor({timeout:150000});
    assert.deepEqual(await dlg.locator('[role=alert]').allTextContents(),[]);
    const stats=await p.evaluate(()=>{
      const [a,b]=window.previewBuffers.slice(-2);
      if(!a||!b)return null;
      const x=a.buffer.getChannelData(0),y=b.buffer.getChannelData(0);
      let u=0,v=0,d=0;
      for(let i=0;i<x.length;i++){u+=x[i]**2;v+=y[i]**2;d+=(x[i]-y[i])**2;}
      return {frames:x.length,synchronous:a.when===b.when&&x.length===y.length,
        rms:[u,v,d].map(z=>Math.sqrt(z/x.length))};
    });
    assert(stats?.synchronous&&stats.rms.every(x=>x>1e-6),JSON.stringify(stats));
    const gains=[];
    for(const side of ['Original','Recommended']){
      await click(side);
      assert.equal(await btn(side).getAttribute('aria-pressed'),'true');
      await p.waitForFunction(i=>window.previewBuffers.slice(-2).every(({target},j)=>
        i===j?target.gain.value>0:target.gain.value<.0001),gains.length);
      gains.push(await p.evaluate(i=>window.previewBuffers.slice(-2)[i].target.gain.value,gains.length));
    }
    assert(gains.every(g=>g>0&&g<=1.00001)&&Math.max(...gains)>.999);
    console.log('Stereo A/B',JSON.stringify({...stats,gains}));
    if(process.env.CHECK_LUFS)await integratedLevels(p,gains);
  };
  try{
    if(process.env.SECOND_BANK)await p.addInitScript(()=>{
      // Keep the optional two-bank comparison on the same clock as the
      // source trumpet study. The single-bank run uses the device rate.
      window.AudioContext=class extends window.AudioContext{
        constructor(o){super({...o,sampleRate:48000});}
      };
    });
    await p.addInitScript(observePreview);
    await p.goto(url);
    console.log(kind,b.version(),'additional bank',!!process.env.SECOND_BANK);
    if(process.env.SECOND_BANK){
      await click('Enable audio',p);
      await btn('Play',p).waitFor({timeout:120000});
      const summary=p.locator('.library-panel').first().locator('summary').first();
      await summary.click();
      await click('Add library',p);
      await summary.filter({hasText:'(2)'}).waitFor({timeout:120000});
      await summary.click();
    }
    await importMidi('RC643-Duet.mid',phraseMidi());
    const base=await saved(0);
    assert(base.every(t=>t.notes.every(n=>n.velocity===126)));
    assert.equal(await p.getByRole('button',{name:/^(Composition|Reevaluate performance|Compare SoundFonts)$/}).count(),0);
    await select(1,2);
    await open();
    assert.equal(await current(),'Selected notes');
    assert.equal(await btn('Automatic').getAttribute('aria-pressed'),'true');
    for(const style of ['Expressive','Natural','Automatic']){
      await click(style);await ready();
      assert.equal(await btn(style).getAttribute('aria-pressed'),'true');
    }
    await expose(label('Strength'));
    await label('Strength').fill('0');await ready();
    assert(await btn('Apply recommendation').isDisabled());
    await label('Strength').fill('69');
    await ready();
    assert.equal(await label('Strength').inputValue(),'69');
    await expose(label('Velocity'));
    for(const category of ['Timing','Note length'])assert(!await label(category).isChecked());
    assert(await label('Velocity').isChecked());
    await shot('selected');
    const changes=dlg.locator('summary').filter({hasText:'Note changes'});
    await changes.click();
    const inspected=await dlg.locator('.note').allInnerTexts();
    assert.equal(inspected.length,2);
    assert(inspected.every(text=>/126\s*→/.test(text)&&text.length>22));
    console.log('Selected note explanations',JSON.stringify(inspected));
    await shot('details');
    await changes.click();
    await preview();
    await shot('comparison');
    assert.deepEqual(playback(await read()),playback(base));
    await finish('Discard');
    assert.deepEqual(playback(await read()),playback(base));
    console.log('Automatic, Expressive, Natural, strength, nondestructive preview and discard passed');

    await p.locator('.desktop-note-actions').click();
    await click('Humanize',p.locator('dialog.note-actions[open]'));
    await ready();
    assert.equal(await current(),'Selected notes');
    await expose(label('Velocity'));
    for(const category of ['Articulations','Sustained expression']){
      await label(category).uncheck();await ready();
    }
    await label('Velocity').uncheck();
    await ready();
    assert(await btn('Apply recommendation').isDisabled());
    await label('Velocity').check();
    await ready();
    await apply();
    const scoped=await saved(2);
    assert.deepEqual(geometry(scoped),geometry(base));
    assert.deepEqual(playback(scoped.slice(1)),playback(base.slice(1)));
    scoped[0].notes.forEach((n,i)=>{
      if(i!==1&&i!==2)assert.deepEqual(n,base[0].notes[i]);
      else assert(n.rebuilt.velocity===126&&n.velocity!==126&&!n.actions&&!n.swell&&!n.contour&&!n.noteColour);
    });
    assert(!scoped[0].reconstruction&&!scoped[0].humanized);
    await click('Undo',p);assert.deepEqual(playback(await saved(0)),playback(base));
    await click('Redo',p);assert.deepEqual(playback(await saved(2)),playback(scoped));
    await click('Undo',p);await saved(0);
    console.log('Selection, category approval, undo and redo passed',scoped[0].notes.map(n=>n.velocity));

    await select(1);
    await open('Phrase');
    await shot('phrase');
    await apply();
    const phrase=await saved(4);
    assert(phrase[0].notes.slice(0,4).every(n=>n.rebuilt));
    assert.deepEqual(phrase[0].notes.slice(4),base[0].notes.slice(4));
    assert.deepEqual(playback(phrase.slice(1)),playback(base.slice(1)));
    assert.deepEqual(geometry(phrase),geometry(base));
    await open('Phrase');
    await finish('Restore original');
    assert.deepEqual(playback(await saved(0)),playback(base));
    console.log('Phrase expansion and restore passed',phrase[0].notes.map(n=>n.velocity));

    await open('Phrase');
    await expose(label('Velocity'));
    for(const category of ['Articulations','Sustained expression','Velocity']){
      await label(category).uncheck();await ready();
    }
    await label('Note length').check();await ready();
    await apply();
    const length=await saved(4);
    assert.deepEqual(length[0].notes.slice(4),base[0].notes.slice(4));
    assert.deepEqual(playback(length.slice(1)),playback(base.slice(1)));
    length[0].notes.slice(0,4).forEach(({duration,rebuilt,...note},i)=>{
      const original=base[0].notes[i];
      assert.deepEqual({...note,duration:original.duration},original);
      assert(duration!==original.duration&&duration+rebuilt.extension===original.duration);
    });
    await click('Undo',p);assert.deepEqual(playback(await saved(0)),playback(base));
    console.log('Independent note-length approval and undo passed');
    await open('Instrument');
    const sound=dlg.locator('summary').filter({hasText:'SoundFont checks'});
    await sound.click();
    assert.match(await dlg.innerText(),/Measured preset response/i);
    await shot('instrument');
    console.log('Instrument review',await dlg.innerText());
    await apply();
    const instrument=await saved(12);
    assert.deepEqual(playback(instrument.slice(1)),playback(base.slice(1)));
    assert.deepEqual(geometry(instrument),geometry(base));
    assert.deepEqual(instrument[0].modelling,base[0].modelling);
    assert(!instrument[0].reconstruction);
    assert.equal(instrument[0].instrument.program,73);
    assert(instrument[0].enhancement?.enabled);
    assert.deepEqual(instrument[0].humanized?.enhancement,instrument[0].enhancement);
    assert(instrument[0].notes.some(n=>n.actions&&n.inferredAction));
    assert(instrument[0].notes.every(n=>n.rebuilt.humanized&&n.rebuilt.velocity===126));
    console.log('Instrument applied',instrument[0].notes.map(n=>n.velocity));
    await p.reload();
    await p.locator('[title="Ctrl+Right"]').click();
    assert.deepEqual((await saved(12))[0].notes,instrument[0].notes);
    await open('Instrument');
    assert(await btn('Apply recommendation').isDisabled());
    await finish('Restore original');
    assert.deepEqual(playback(await saved(0)),playback(base));
    console.log('Idempotence, original sources, unchanged model and instrument restore passed');

    await select(0);
    await click('Adjust note',p);
    await click('Protect',p.locator('dialog.combine-dialog[open]'));
    await p.waitForFunction(k=>JSON.parse(localStorage.getItem(k)).tracks[0].notes[0].protected,key);
    const protectedScore=await read();
    await click('Arrangement',p);
    await open();
    assert.equal(await current(),'Arrangement');
    const inspect=label('Inspect instrument');
    assert.equal(await inspect.locator('option').count(),2);
    await inspect.selectOption({label:'Piano · 12'});
    await changes.click();
    assert.equal(await dlg.locator('.note').count(),12);
    await changes.click();
    await inspect.selectOption({index:0});
    console.log('Arrangement review',await dlg.innerText());
    await shot('arrangement');
    for(const [width,height] of [[320,568],[568,320]]){
      await p.setViewportSize({width,height});await p.waitForTimeout(250);
      const fit=await dlg.evaluate(e=>{
        const body=e.querySelector('.scroll'),foot=e.querySelector('footer');
        return {overflow:e.scrollWidth-e.clientWidth,horizontal:body.scrollWidth-body.clientWidth,
          top:e.getBoundingClientRect().top,bottom:foot.getBoundingClientRect().bottom,scrollHeight:body.clientHeight};
      });
      console.log(width,height,'layout',JSON.stringify(fit));
      assert(fit.overflow<=1&&fit.horizontal<=1&&fit.top>=0&&fit.bottom<=height+1&&fit.scrollHeight>=65);
      await shot(width===320?'portrait':'landscape');
    }
    await p.setViewportSize({width:1440,height:910});
    await apply();
    const arranged=await saved(11+Number(!!protectedScore[0].notes[0].rebuilt),12);
    assert.deepEqual(arranged[0].notes[0],protectedScore[0].notes[0]);
    assert.deepEqual(geometry(arranged),geometry(base));
    assert(arranged.every(t=>!t.reconstruction&&t.notes.some(n=>n.velocity!==126)));
    await click('Undo',p);
    assert.deepEqual(playback(await saved(Number(!!protectedScore[0].notes[0].rebuilt))),playback(protectedScore));
    // Session parameter locks are the same ones the reference matcher writes.
    await p.evaluate(k=>JSON.parse(localStorage.getItem(k)).tracks.forEach((t,index)=>
      sessionStorage.setItem('schreger.reference.locks.1.'+t.id+'.'+(index?'piano':'flute')+':sound',
        JSON.stringify(['tone']))),key);
    await open('Arrangement');
    assert(await btn('Apply recommendation').isDisabled());
    await shot('locked');
    await finish('Discard');
    assert.deepEqual(playback(await read()),playback(protectedScore));
    console.log('Locked arrangement, no recommendation and discard passed');
    if(process.env.SECOND_BANK){
      await importMidi('RC643-Trumpet.mid',trumpetMidi());
      const trumpet=async switched=>{
        await p.waitForFunction(([k,b])=>{
          const t=JSON.parse(localStorage.getItem(k))?.tracks;
          return t?.length===1&&t[0].instrument.program===56&&t[0].notes.length===11&&!!t[0].instrument.bankId===b;
        },[key,switched]);
        return read();
      };
      const written=await trumpet(false);
      await open('Instrument');
      console.log('Trumpet review',await dlg.innerText());
      const alternative=dlg.getByRole('checkbox',{name:/Switch to .*Trumpet/i});
      assert.equal(await alternative.count(),1);
      assert(!await alternative.isChecked());
      await alternative.check();await ready();
      await shot('trumpet');
      assert.deepEqual(playback(await read()),playback(written));
      await apply();
      const switched=await trumpet(true);
      assert.equal(switched[0].instrument.name,written[0].instrument.name);
      assert.deepEqual(geometry(switched),geometry(written));
      assert(switched[0].humanized?.preset);
      assert.equal(switched[0].intelligence.profile.digest,switched[0].instrument.bankId);
      assert.equal(switched[0].humanized.preset.original.program,56);
      if(switched[0].enhancement)assert.equal(switched[0].enhancement.digest,switched[0].instrument.bankId);
      await p.reload();
      await p.locator('[title="Ctrl+Right"]').click();
      await open('Instrument');
      await finish('Restore original');
      assert.deepEqual(playback(await trumpet(false)),playback(written));
      console.log('Trumpet opt-in replacement, profile, identity, reload and restore passed');
    }
    assert.deepEqual(faults,[]);
    console.log('PASS',kind,'four scopes, A/B, safety, rotation, category approval, restore, undo and redo');
  }catch(e){
    console.error(faults,await p.locator('body').innerText().then(s=>s.slice(-1800)));
    await shot('failure');
    throw e;
  }finally{await b.close();}
}

async function main(){
  const {serveFile,testPolicy}=await import('../scripts/serve-local.mjs');
  const server=http.createServer((req,res)=>serveFile(req,res,path.resolve(process.argv[2]||'dist'),testPolicy));
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  try{
    for(const kind of (process.argv[3]||'chromium,webkit').split(','))
      await exercise(kind,'http://127.0.0.1:'+server.address().port+'/');
  }finally{server.close();}
}
module.exports={phraseMidi,trumpetMidi};
if(require.main===module)main().catch(e=>{console.error(e);process.exitCode=1;});
