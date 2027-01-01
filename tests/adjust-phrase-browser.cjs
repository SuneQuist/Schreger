// node tests/adjust-phrase-browser.cjs [dist or Vite URL] [chromium,webkit]
const {openAdvanced}=require('./humanize-launcher.cjs');
const assert=require('node:assert/strict');
const pw=require('playwright-core');
const path=require('node:path');
const http=require('node:http');

// Eight original test notes, two groups separated by one quarter rest.
function flute(){
  const head=Buffer.from('4d546864000000060000000101e04d54726b00000000','hex');
  const data=[0,0xc0,73];
  [60,62,64,67,65,64,62,60].forEach((key,i)=>{
    data.push(...(i===5?[0x83,0x60]:[0]),0x90,key,96,...(i===7?[0x87,0x40]:[0x83,0x60]),0x80,key,0);
  });
  data.push(0,0xff,0x2f,0);head.writeUInt32BE(data.length,18);
  return Buffer.concat([head,Buffer.from(data)]);
}
async function exercise(kind,url){
  const b=await pw[kind].launch(kind==='chromium'?{executablePath:process.env.CHROMIUM_PATH}:{});
  const p=await b.newPage({viewport:{width:1440,height:910},serviceWorkers:'block'});
  const faults=[];
  p.setDefaultTimeout(60000);
  p.on('pageerror',e=>faults.push(e.message));
  p.on('dialog',d=>d.accept());
  const d=p.locator('dialog.combine-dialog[open]');
  const button=(name,root=d)=>root.getByRole('button',{name,exact:true});
  const click=(name,root)=>button(name,root).click();
  const status=d.locator('.suggestion b');
  const saved=async()=>p.evaluate(()=>JSON.parse(localStorage.getItem('music-studio-v1-project')).tracks[0]);
  const open=async(i=0)=>{
    await click('Adjust note',p);
    await status.waitFor();
    for(let n=0;n<i;n++)await click('Next note');
    return status.innerText();
  };
  const shot=async label=>{if(process.env.SHOTS)await p.screenshot({path:path.resolve(process.env.SHOTS,kind+'-adjust-'+label+'.png')});};
  try{
    await p.goto(url);
    await click('Import',p);
    await p.locator('dialog[open] input[type=file]').first().setInputFiles({name:'phrase.mid',mimeType:'audio/midi',buffer:flute()});
    await p.locator('input[name=import-mode][value=new]').check();
    await click('Open composition',p);
    assert.equal(await open(),'Suggested');
    assert.match(await d.locator('.suggestion strong').innerText(),/Breath|Tongue/);
    assert((await d.locator('.suggestion small').first().innerText()).length>12);
    await click('Hear note');
    await p.waitForFunction(()=>[...document.querySelectorAll('dialog.combine-dialog[open] button')].some(e=>e.textContent==='Hear note'&&!e.disabled));
    assert.equal(await d.locator('[role=alert]').count(),0);
    await shot('desktop');
    await p.waitForFunction(()=>JSON.parse(localStorage.getItem('music-studio-v1-project'))?.tracks[0].notes.length===8);
    const before=await saved();
    await click('Keep');
    await p.waitForFunction(()=>JSON.parse(localStorage.getItem('music-studio-v1-project')).tracks[0].intelligence?.decisions?.[0]?.choice==='keep');
    const kept=await saved();
    assert(kept.intelligence.decisions[0].decision.actions);
    assert.deepEqual(kept.notes,before.notes);
    assert.equal(await open(),'Kept');
    await click('Follow phrase');
    assert.equal(await open(1),'Suggested');
    assert.equal(await d.getByLabel('Transition').inputValue(),'legato');
    const vibrato=d.getByLabel('Vibrato (cents)');
    await shot('connected');
    await vibrato.fill('17');
    await d.getByLabel('Swell (dB)').fill('1.5');
    assert.equal(await status.innerText(),'Draft');
    assert(await button('Protect').isDisabled());
    await click('Apply');
    await p.waitForFunction(()=>JSON.parse(localStorage.getItem('music-studio-v1-project')).tracks[0].notes[1].actions?.expression?.vibrato===17);
    const edited=await saved();
    assert.equal(edited.notes[1].swell,1.5);
    assert(edited.notes[1].rebuilt.edited);
    assert.equal(edited.notes[1].inferredAction,'Edited in Adjust note');
    assert.deepEqual(edited.modelling,before.modelling);
    assert.deepEqual(edited.notes.filter((_,i)=>i!==1),before.notes.filter((_,i)=>i!==1));
    assert.equal(await open(1),'Edited');
    await click('Protect');
    assert.equal(await open(1),'Protected');
    assert(await d.getByLabel('Swell (dB)').isDisabled());
    assert(await vibrato.isDisabled());
    assert(await button('Apply').isDisabled());
    await click('Unprotect');
    assert.equal(await open(1),'Edited');
    await click('Restore original');
    assert.equal(await open(1),'As written');
    await click('Follow phrase');
    assert.equal(await open(1),'Suggested');
    await click('Previous note');
    await click('Protect');
    await p.waitForFunction(()=>JSON.parse(localStorage.getItem('music-studio-v1-project')).tracks[0].notes[0].protected);
    const protectedTrack=await saved();
    assert.deepEqual(protectedTrack.notes[0].actions,kept.intelligence.decisions[0].decision.actions);
    assert.deepEqual(protectedTrack.notes.slice(1),before.notes.slice(1));
    assert.equal(await open(),'Protected');
    await click('Unprotect');
    assert.equal(await open(),'Applied');
    await click('Follow phrase');
    await p.waitForFunction(()=>!JSON.parse(localStorage.getItem('music-studio-v1-project')).tracks[0].notes[0].rebuilt);
    assert.deepEqual((await saved()).notes,before.notes);
    console.log(kind,b.version(),'8-note flute, audition, keep, edit, protect, original and automatic pass');
    const review=p.locator('dialog[aria-labelledby=review-title][open]');
    const rebuild=async()=>{
      await openAdvanced(p,'Reevaluate performance');
      await review.locator('.totals strong').waitFor();
    };
    await rebuild();await click('Apply',review);
    await p.waitForFunction(()=>JSON.parse(localStorage.getItem('music-studio-v1-project')).tracks[0].notes.some(n=>n.rebuilt));
    const direct=await saved();
    assert(!direct.reconstruction);
    assert(direct.notes.some(n=>n.velocity!==96));
    assert(direct.notes.filter(n=>n.actions&&n.inferredAction).length>=4);
    assert.deepEqual(direct.modelling,before.modelling);
    assert(await p.locator('.grid-notes rect title').count()>0);
    const index=direct.notes.findIndex(n=>n.actions&&n.inferredAction);
    assert.equal(await open(index),'Applied');
    await shot('applied');
    await vibrato.fill('22');await click('Apply');
    await rebuild();await click('Restore original',review);
    await p.waitForFunction(()=>JSON.parse(localStorage.getItem('music-studio-v1-project')).tracks[0].notes.filter(n=>n.rebuilt).length===1);
    const restored=await saved();
    assert.equal(restored.notes[index].actions.expression.vibrato,22);
    assert.deepEqual(restored.notes.filter((_,i)=>i!==index),before.notes.filter((_,i)=>i!==index));
    assert.equal(await open(index),'Edited');
    await click('Follow phrase');
    await p.waitForFunction(()=>!JSON.parse(localStorage.getItem('music-studio-v1-project')).tracks[0].notes.some(n=>n.rebuilt));
    assert.deepEqual((await saved()).notes,before.notes);
    console.log(kind,'direct application, grid indicators, edited-note priority and restoration pass');
    await p.setViewportSize({width:320,height:568});
    await click('Settings',p);
    await p.locator('.settings-category').filter({hasText:'Instrument, notation'}).click();
    assert.equal(await open(1),'Suggested');
    for(const [width,height] of [[320,568],[568,320]]){
      await p.setViewportSize({width,height});await p.waitForTimeout(200);
      const fit=await d.evaluate(e=>{
        const body=e.querySelector('.body');
        return [e.scrollWidth-e.clientWidth,body.scrollWidth-body.clientWidth,body.clientHeight,e.querySelector('footer').getBoundingClientRect().bottom];
      });
      console.log(kind,width,height,fit);
      assert(fit[0]<=1&&fit[1]<=1&&fit[2]>=80&&fit[3]<=height);
      await shot(width);
    }
    await click('Cancel');
    assert.deepEqual(faults,[]);
  }catch(e){
    console.error(faults,await p.locator('body').innerText().then(s=>s.slice(-1400)));
    await shot('failure');
    throw e;
  }finally{await b.close();}
}
(async()=>{
  let url=process.argv[2]||'dist',server;
  if(!url.startsWith('http')){
    const root=path.resolve(url),{serveFile,testPolicy}=await import('../scripts/serve-local.mjs');
    server=http.createServer((req,res)=>serveFile(req,res,root,testPolicy));
    await new Promise(done=>server.listen(0,'127.0.0.1',done));
    url='http://127.0.0.1:'+server.address().port+'/';
  }
  try{for(const kind of (process.argv[3]||'chromium,webkit').split(','))await exercise(kind,url);}
  finally{server?.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
