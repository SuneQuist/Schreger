// Final production-build gesture and microphone checks. Chromium records
// generated test input. The injected AudioSession logs intent, not iOS behavior.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const {chromium}=require('playwright-core');
const assert=require('node:assert/strict');
(async()=>{
  const {serveFile}=await import('../scripts/serve-local.mjs');
  const server=http.createServer((req,res)=>serveFile(req,res,path.resolve('dist')));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,
    args:['--disable-gpu','--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']});
  let page;
  try{
    page=await browser.newPage({viewport:{width:1540,height:910},serviceWorkers:'block'});
    page.setDefaultTimeout(75000);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.addInitScript(()=>{
      window.sessions=[];window.devices=[];window.streams=[];window.badStart=true;
      let current='auto';
      Object.defineProperty(navigator,'audioSession',{value:{
        get type(){return current;},
        set type(value){current=value;sessions.push(value);}
      }});
      window.AudioContext=class extends window.AudioContext{
        constructor(...args){super(...args);devices.push(this);}
      };
      window.AudioWorkletNode=class extends window.AudioWorkletNode{
        constructor(ctx,name,options){
          super(ctx,name,options);
          if(name==='schreger-synth'&&badStart){
            badStart=false;
            queueMicrotask(()=>this.dispatchEvent(new Event('processorerror')));
          }
        }
      };
      const mic=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia=async(...args)=>{
        const stream=await mic(...args);
        streams.push(...stream.getTracks());
        return stream;
      };
    });
    const by=(name,root=page)=>root.getByRole('button',{name,exact:true}).first();
    const state=()=>page.evaluate(()=>({sessions,states:devices.map(c=>c.state),mics:streams.map(t=>t.readyState)}));
    await page.goto('http://127.0.0.1:'+server.address().port+'/');
    await by('Enable audio').click();
    await by('Retry audio').waitFor();
    assert.deepEqual((await state()).states,['closed']);
    assert.equal((await state()).sessions.at(-1),'auto');
    console.log('PASS processorerror during startup disposes the first context and releases its session');
    await by('Retry audio').click();
    await by('Play').waitFor();
    assert.deepEqual((await state()).states,['closed','running']);
    assert.equal((await state()).sessions.at(-1),'playback');
    await by('Voice recorder').click();
    const dialog=page.locator('dialog.voice-recorder');
    await by('● Record voice',dialog).click();
    await by('■ Stop recording',dialog).waitFor();
    assert.equal((await state()).sessions.at(-1),'play-and-record');
    await page.waitForTimeout(1400);
    await by('■ Stop recording',dialog).click();
    await by('Download voice WAV',dialog).waitFor();
    assert.deepEqual((await state()).mics,['ended']);
    assert.equal((await state()).sessions.at(-1),'playback');
    const [download]=await Promise.all([page.waitForEvent('download'),by('Download voice WAV',dialog).click()]);
    const bytes=fs.readFileSync(await download.path());
    assert.equal(bytes.toString('ascii',0,4),'RIFF');
    assert.equal(bytes.readUInt16LE(22),1);
    assert.ok(new Int16Array(bytes.buffer,bytes.byteOffset+44,(bytes.length-44)/2).some(v=>Math.abs(v)>50));
    await dialog.locator('audio').evaluate(audio=>audio.play());
    await dialog.locator('audio').evaluate(audio=>audio.pause());
    console.log('PASS backing plus generated microphone input, nonzero mono WAV and dry preview',await state());
    page.on('dialog',d=>d.accept());
    await by('Discard',dialog).click();
    await page.evaluate(()=>{
      const previous=navigator.mediaDevices.getUserMedia;
      navigator.mediaDevices.getUserMedia=async(...args)=>{
        const stream=await previous(...args);
        return new Promise(resolve=>{window.finish=()=>resolve(stream);});
      };
    });
    await by('● Record voice',dialog).click();
    await page.waitForFunction(()=>window.finish);
    await by('Cancel',dialog).click();
    await page.evaluate(()=>window.finish());
    await page.waitForFunction(()=>streams.length===2&&streams.every(t=>t.readyState==='ended'));
    await page.evaluate(()=>navigator.mediaDevices.getUserMedia=async()=>{throw new DOMException('Denied','NotAllowedError');});
    await by('● Record voice',dialog).click();
    await dialog.getByText(/permission denied/).waitFor();
    assert.equal((await state()).sessions.at(-1),'playback');
    await by('Close',dialog).click();
    console.log('PASS late permission, stream release and denial',await state());
    await page.setViewportSize({width:390,height:650});
    await by('Settings').click();
    await page.locator('dialog.mobile-settings button').filter({hasText:/Application/i}).first().click();
    await page.locator('dialog.mobile-settings .view-menu > summary').click();
    await by('Audio Health',page.locator('dialog.mobile-settings')).click();
    const panel=page.locator('dialog[aria-labelledby=health-title]');
    await panel.waitFor();
    assert.ok(await panel.evaluate(d=>d.scrollWidth<=d.clientWidth+1));
    await by('Close',panel).click();
    console.log('PASS mobile Application View settings to Audio Health');
    assert.deepEqual(errors,[]);
  }catch(e){if(page)console.error((await page.locator('body').innerText()).slice(-800));throw e;}
  finally{await browser.close();server.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
