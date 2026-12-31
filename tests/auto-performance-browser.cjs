// Run with CHROMIUM_PATH and playwright-core, passing the studio URL as the first argument.
const {chromium}=require('playwright-core');
const assert=require('node:assert/strict');
const key='music-studio-v1-project';
const track={
  id:'bass',name:'Finger Bass',instrument:{name:'Finger Bass',bankMSB:0,bankLSB:0,program:33,isDrum:false},
  notes:[
    {id:'one',key:31,start:0,duration:220,velocity:110},
    {id:'two',key:43,start:240,duration:180,velocity:102},
    {id:'three',key:36,start:960,duration:300,velocity:90,autoHold:true},
    {id:'four',key:41,start:1680,duration:440,velocity:83,articulation:'pick',protected:true}
  ],
  sound:{volume:80,pan:0,reverb:20,echo:0,pitch:0,tone:50,chorus:0,resonance:0,attack:0,decay:0,
    release:0,glide:0,portamento:0,softPedal:0,repetition:{voices:1,offsetMs:0,random:false}},
  muted:false,solo:false
};
const project={version:2,name:'Octave',bpm:120,timeSignature:[4,4],bars:4,seed:12345,masterVolume:70,tracks:[track]};
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,args:['--autoplay-policy=no-user-gesture-required']});
  try {
    const p=await browser.newPage({viewport:{width:1366,height:935},serviceWorkers:'block'});
    const errors=[];
    p.on('pageerror',e=>errors.push(e.message));
    p.setDefaultTimeout(30000);
    await p.addInitScript(({key,project})=>{if(!localStorage.getItem(key))localStorage.setItem(key,JSON.stringify(project))},{key,project});
    await p.goto(process.argv[2]||'http://127.0.0.1:5173/',{timeout:240000});
    await p.locator('[title="Ctrl+Right"]').waitFor();
    await p.keyboard.press('Control+ArrowRight');
    const trigger=p.getByRole('button',{name:'Auto Performance',exact:true});
    const box=p.getByRole('dialog',{name:'Auto Performance'});
    const button=name=>box.getByRole('button',{name});
    const check=box.getByRole('checkbox',{name:'Interpret bass notes'});
    const read=()=>p.evaluate(key=>JSON.parse(localStorage.getItem(key)).tracks[0],key);
    const saved=(enabled,gestures)=>p.waitForFunction(({key,enabled,gestures})=>{
      const t=JSON.parse(localStorage.getItem(key)).tracks[0];
      return t.autoPerformance?.enabled===enabled && t.notes.map(n=>n.articulation??'-').join(',')===gestures;
    },{key,enabled,gestures});
    await trigger.click({timeout:180000}); // Initial bank load may still be in progress.
    assert.equal(await check.isChecked(),false);
    await check.check();
    await button(/Funk/).click();
    const rhythm=box.getByRole('checkbox',{name:'Infer accents from rhythm'});
    assert.equal(await rhythm.isChecked(),true);
    await box.getByText('Reuse bass style',{exact:true}).click();
    await button('Save bass style').click();
    await rhythm.uncheck();
    assert.equal(await rhythm.isChecked(),false);
    await button('Use saved bass style').click();
    assert.equal(await rhythm.isChecked(),true);
    await box.getByText(/None in this part/).waitFor();
    await button(/Inspect G2 /).click();
    await box.getByText('G2 · Pop',{exact:true}).waitFor();
    await saved(true,'-,-,-,pick');
    assert.deepEqual((await read()).notes,track.notes);
    if(process.env.AUTO_SCREEN)await box.screenshot({path:process.env.AUTO_SCREEN});
    await button('Enable audio and hear note').click();
    await box.getByRole('button',{name:'Hear note',exact:true}).waitFor({timeout:90000});
    await button('Keep this gesture').click();
    await saved(true,'-,pop,-,pick');
    const approval=(await read()).notes[1].autoKept;
    assert.equal(approval.articulation,'pop');
    await box.getByText(/Kept suggestion/).waitFor();
    await button('Done').click();
    await p.keyboard.press('Control+z');
    await saved(true,'-,-,-,pick');
    assert.equal((await read()).notes[1].autoKept,undefined);
    await p.keyboard.press('Control+Shift+z');
    await saved(true,'-,pop,-,pick');
    assert.deepEqual((await read()).notes[1].autoKept,approval);
    console.log('PASS  default off, contextual Pop, preview, Keep, autosave, undo and redo');
    await trigger.click();
    await check.uncheck();
    await saved(false,'-,pop,-,pick');
    await check.check();
    await button('Apply all and turn off').click();
    await saved(false,'slap,pop,-,pick');
    const result=await read();
    assert.deepEqual(result.notes.slice(2),track.notes.slice(2));
    await p.keyboard.press('Escape');
    await box.waitFor({state:'hidden'});
    await p.keyboard.press('Control+z');
    await saved(true,'-,pop,-,pick');
    await p.reload({timeout:240000});
    await p.locator('[title="Ctrl+Right"]').waitFor();
    if(!await trigger.isVisible())await p.keyboard.press('Control+ArrowRight');
    await trigger.click();
    assert.equal(await check.isChecked(),true);
    assert.equal(await rhythm.isChecked(),true);
    assert.equal(await button(/Funk/).getAttribute('aria-pressed'),'true');
    assert.equal((await read()).notes[1].articulation,'pop');
    assert.deepEqual((await read()).notes[1].autoKept,approval);
    console.log('PASS  disable, re-enable, apply all, hold, protection, one-step undo and reload');
    for(const width of [1366,1024,390,320]){
      await p.setViewportSize({width,height:740});
      await p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true)))));
      if(!await box.isVisible()){
        if(!await trigger.isVisible()){
          await p.getByRole('button',{name:'Settings',exact:true}).click();
          await p.locator('button.settings-category').filter({hasText:'Instrument, notation'}).click();
        }
        await trigger.click();
      }
      await box.getByText('Interpret bass notes').waitFor();
      assert.ok(await box.evaluate(e=>e.scrollWidth<=e.clientWidth+1&&e.getBoundingClientRect().right<=innerWidth+1),'width '+width);
    }
    assert.deepEqual(errors,[]);
    console.log('PASS  dialog fits 1366, 1024, 390 and 320 px, no uncaught page errors');
  } finally {await browser.close()}
})().catch(err=>{console.error(err);process.exitCode=1});
