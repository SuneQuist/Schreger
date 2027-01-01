// Run from the Studio root after npm run build. A virtual audio sink may be
// necessary for Firefox on a headless host. No autoplay-policy override.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const assert=require('node:assert/strict');
const pw=require('playwright-core');
const out=path.resolve(process.argv[2]||'health-results');
fs.mkdirSync(out,{recursive:true});
const fixture={version:2,name:'Private recovery exercise',bpm:90,bars:48,timeSignature:[4,4],seed:12345,masterVolume:70,
  tracks:[{id:'one',name:'Private violin',instrument:{program:40,name:'Violin',bankMSB:0,bankLSB:0,isDrum:false},
  notes:Array.from({length:48},(_,i)=>({id:'held'+i,key:69,velocity:85,start:i*1920,duration:1919})),
  sound:{volume:80,pan:0,reverb:20,echo:0,pitch:0,tone:50,repetition:{voices:1,offsetMs:0,random:false}},muted:false,solo:false}]};
async function run(kind,url){
  const browser=await pw[kind].launch(kind==='chromium'?{executablePath:process.env.CHROMIUM_PATH,
    args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--disable-gpu']}: {});
  const p=await browser.newPage({viewport:{width:1540,height:910},acceptDownloads:true});
  p.setDefaultTimeout(65000);
  const errors=[];
  const pass=(...a)=>console.log(kind,'PASS',...a);
  p.on('pageerror',e=>{errors.push(e.message);console.error(kind,e.message)});
  p.on('console',e=>{if(e.type()==='error')console.log(kind,e.text().slice(0,200))});
  const by=(name,root=p)=>root.getByRole('button',{name,exact:true}).first();
  const panel=p.locator('dialog[aria-labelledby=health-title]');
  const open=async()=>{
    const view=p.locator('.view-menu');
    if(!await view.evaluate(d=>d.open))await view.locator('summary').click();
    await by('Audio Health',view).click();
    await panel.waitFor();
  };
  const report=async label=>{
    const [download]=await Promise.all([p.waitForEvent('download'),by('Download diagnostic report',panel).click()]);
    const bytes=fs.readFileSync(await download.path(),'utf8');
    assert.doesNotMatch(bytes,/Private|held|music-studio-v1-project|http:|https:/i);
    fs.writeFileSync(path.join(out,kind+'-'+label+'.json'),bytes);
    return JSON.parse(bytes);
  };
  const device=()=>p.evaluate(()=>window.contexts.map(c=>c.state));
  try{
    await p.addInitScript(seed=>{
      if(top!==self)return;
      if(!localStorage.getItem('music-studio-v1-project'))localStorage.setItem('music-studio-v1-project',JSON.stringify(seed));
      window.contexts=[];window.worklets=[];window.gestures=[];
      window.AudioContext=class extends window.AudioContext{
        constructor(...args){super(...args);contexts.push(this);gestures.push(navigator.userActivation?.isActive);}
      };
      window.AudioWorkletNode=class extends window.AudioWorkletNode{
        constructor(ctx,name,options){super(ctx,name,options);worklets.push({node:this,name});}
      };
    },fixture);
    await p.goto(url);
    const project=p.getByRole('textbox',{name:'Project name'});
    await by('Enable audio').click();
    await by('Play').waitFor();
    assert.equal(await project.inputValue(),fixture.name);
    assert.deepEqual(await device(),['running']);
    assert.notEqual(await p.evaluate(()=>gestures[0]),false);
    pass('gesture activation with real worklet and bank');
    await by('Play').click();await by('Pause').waitFor();
    await open();
    await p.waitForTimeout(500);
    const before=await report('live');
    assert.equal(before.state,'playing');assert.equal(before.banks.length,1);
    assert.ok(before.banks[0].outputs<67 && before.banks[0].routes===1);
    assert.ok(before.peak>-95 && before.rms>-95,JSON.stringify(before));
    pass('live signal',before.rate,before.peak,before.rms,before.banks[0]);
    await p.evaluate(async()=>{
      for(let i=0;i<5;i++){
        const end=performance.now()+95;
        while(performance.now()<end){}
        await new Promise(resolve=>setTimeout(resolve,35));
      }
    });
    const slow=await report('pressure');
    assert.ok(slow.reduced && slow.misses>=3,JSON.stringify(slow));
    assert.ok(slow.maxTimerGapMs>=60 && slow.maxFrameGapMs>0,JSON.stringify(slow));
    assert.ok(Number.isInteger(slow.lateBatches) && slow.lateBatches>=0);
    assert.ok(Number.isInteger(slow.maxNoteDelayMs) && slow.maxNoteDelayMs>=0);
    pass('timer, frame and overdue-event measurements present');
    await panel.locator('select').selectOption('full');
    assert.equal((await report('full')).reduced,false);
    await panel.locator('select').selectOption('compatibility');
    assert.equal((await report('compatibility')).reduced,true);
    pass('measured scheduling pressure, automatic adaptation and overrides');
    await p.evaluate(()=>contexts.at(-1).suspend());
    await panel.locator('strong').filter({hasText:'suspended'}).waitFor();
    const held=await p.locator('.clock').first().innerText();
    await by('Close',panel).click();
    await by('Resume audio').click();await by('Play').waitFor();
    assert.deepEqual(await device(),['running']);assert.equal(await p.locator('.clock').first().innerText(),held);
    pass('suspend, freeze and resume',held);
    await by('Play').click();await by('Pause').waitFor();await p.waitForTimeout(460);
    await p.evaluate(()=>worklets.find(w=>w.name==='schreger-synth').node.dispatchEvent(new Event('processorerror')));
    await by('Retry audio').waitFor();
    await p.waitForFunction(()=>contexts.at(-1).state==='closed');
    assert.deepEqual(await device(),['closed']);assert.equal(await project.inputValue(),fixture.name);
    const marker=await p.locator('.clock').first().innerText();
    await open();const fault=await report('fault');
    assert.equal(fault.state,'failed');assert.ok(fault.failures>0&&fault.interruptions>0);
    await by('Test audio',panel).click();await panel.getByText(/soft 440/).waitFor();
    await by('Restart audio engine',panel).click();await panel.getByText(/Audio restarted/).waitFor();
    await by('Test SoundFont',panel).click();await panel.getByText(/Requested a short/).waitFor();
    const recovery=await report('recovered');
    assert.equal(recovery.state,'ready');assert.equal(recovery.mode,'compatibility');
    assert.deepEqual(await device(),['closed','closed','running']);
    assert.equal(await p.locator('.clock').first().innerText(),marker);
    pass('injected processorerror, native probe, fresh engine, violin, marker',marker);
    await panel.locator('details summary').click();await p.waitForTimeout(550);
    await panel.screenshot({path:path.join(out,kind+'-panel.png')});
    await p.setViewportSize({width:390,height:650});await p.waitForTimeout(500);
    assert.ok(await panel.evaluate(d=>{d.scrollTop=d.scrollHeight;return d.scrollWidth<=d.clientWidth+1&&d.querySelector('header').getBoundingClientRect().top>=0;}));
    await p.screenshot({path:path.join(out,kind+'-narrow.png')});
    await by('Close',panel).click();
    assert.deepEqual(errors,[]);
    pass('narrow viewport, reports omit project content, no page exceptions');
  }catch(e){
    console.error(kind,'FAIL',String(e).slice(0,950),e.stack?.split('\n').slice(-4),JSON.stringify(await device().catch(()=>[])));
    console.error((await p.locator('body').innerText()).slice(0,530));
    await p.screenshot({path:path.join(out,kind+'-failure.png')}).catch(()=>{});
    process.exitCode=1;
  }finally{await browser.close();}
}
(async()=>{
  const {serveFile,testPolicy}=await import('../scripts/serve-local.mjs');
  const server=http.createServer((req,res)=>serveFile(req,res,path.resolve('dist'),testPolicy));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try{for(const kind of (process.argv[3]||'chromium,webkit,firefox').split(','))await run(kind,'http://127.0.0.1:'+server.address().port+'/');}
  finally{server.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
