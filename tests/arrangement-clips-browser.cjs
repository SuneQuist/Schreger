// Run node tests/arrangement-clips-browser.cjs [studio URL]. TOUCH checks in
// Chromium via Playwright. Silent generated PCM exercises clip geometry.
const {chromium}=require('playwright-core');
const assert=require('node:assert/strict');
const url=process.argv[2]||'http://127.0.0.1:4173/';
const fixture={version:2,name:'Timeline gestures',bpm:120,bars:48,timeSignature:[4,4],seed:12345,masterVolume:45,
  tracks:Array.from({length:10},(_,i)=>({
    id:'part'+i,name:'Diagnostic part '+(i+1),instrument:{program:40,name:'Violin',bankMSB:0,bankLSB:0,isDrum:false},
    notes:[], sections:[{id:'s'+i,name:'Section '+(i+1),start:0,sourceStart:0,duration:12*1920}],
    sound:{volume:40,pan:0,reverb:10,echo:0,pitch:0,tone:50,repetition:{voices:1,offsetMs:0,random:false}},muted:false,solo:false
  }))};
const wav=Buffer.alloc(44+16000*24);
wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);
wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);
wav.writeUInt32LE(8000,24);wav.writeUInt32LE(16000,28);wav.writeUInt16LE(2,32);
wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(wav.length-44,40);
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  const p=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true,serviceWorkers:'block'});
  const faults=[];
  p.on('pageerror',e=>faults.push(e.message));
  p.setDefaultTimeout(75000);
  const cdp=await p.context().newCDPSession(p);
  const touch=async(type,points=[])=>cdp.send('Input.dispatchTouchEvent',{type:'touch'+type,touchPoints:points.map(([x,y],id)=>({x,y,id:id+1}))});
  const row=p.locator('.arrangement-section').first(),v=p.locator('.arrangement-viewport');
  const state=()=>v.evaluate(el=>({left:el.scrollLeft,top:el.scrollTop,zoom:document.querySelector('.zoom-reset').textContent,
     pressed:document.querySelectorAll('.chosen').length,marker:el.querySelector('.playhead').style.transform,
     width:el.scrollWidth,actions:document.querySelector('.section-action-menu').open}));
  try{
    await p.addInitScript(project=>localStorage.setItem('music-studio-v1-project',JSON.stringify(project)),fixture);
    await p.goto(url);await row.waitFor();await p.waitForTimeout(500);
    const y0=(await row.boundingBox()).y+22;
    const before=await state();
    assert.equal(before.zoom,'100%');
    await touch('Start',[[142,y0],[242,y0]]);
    for(let i=1;i<=8;i++){
      await touch('Move',[[142-9*i,y0],[242+9*i,y0]]);
      await p.waitForTimeout(32);
    }
    await touch('End');
    await p.waitForTimeout(350);
    const zoomed=await state();
    assert.equal(zoomed.marker,before.marker);
    assert.ok(zoomed.width>before.width*1.3);
    assert.equal(zoomed.pressed,0);
    await touch('Start',[[190,y0]]);
    await p.waitForTimeout(660);await touch('End');await p.waitForTimeout(160);
    assert.equal((await state()).pressed,1);
    assert.ok((await state()).actions);
    await p.getByRole('button',{name:'Close actions'}).click();
    await p.locator('.zoom-reset').first().click();
    await v.evaluate(el=>el.scrollTo(0,0));
    await p.locator('input[accept*="audio/wav"]').first().setInputFiles({name:'Probe.wav',mimeType:'audio/wav',buffer:wav});
    const clip=p.locator('.audio-clip').first();
    await clip.waitFor({timeout:15000});
    await p.waitForTimeout(180);
    const y=(await clip.boundingBox()).y+25;
    const start=await state();
    await touch('Start',[[285,y]]);
    for(let i=1;i<=10;i++) {await touch('Move',[[285-20*i,y]]);await p.waitForTimeout(25);}
    await p.waitForTimeout(120);await touch('End');
    await p.waitForTimeout(330);
    const pan=await state();
    assert.ok(pan.left-start.left>=110);
    assert.equal(pan.pressed,start.pressed);
    assert.equal(pan.marker,start.marker);
    assert.equal(pan.actions,false);
    assert.equal(await clip.evaluate(el=>el.style.left),'0px');
    await v.evaluate(el=>el.scrollTo(0,0));
    await p.waitForTimeout(300);
    await p.touchscreen.tap(118,y);
    await p.waitForTimeout(180);
    assert.notEqual((await state()).marker,start.marker);
    assert.equal(await clip.getAttribute('aria-pressed'),'true');
    await p.getByRole('button',{name:'Drag sections and clips'}).tap();
    await touch('Start',[[82,y]]);
    for(let i=1;i<=10;i++)await touch('Move',[[82+8*i,y]]);
    await touch('End');await p.waitForTimeout(350);
    const moved=await clip.evaluate(el=>parseFloat(el.style.left));
    assert.ok(moved>50);
    assert.deepEqual(faults,[]);
    console.log('PASS pinch zoom and long-press actions',zoomed.zoom);
    console.log('PASS audio scroll, tap to seek, and explicit Drag',{scroll:pan.left-start.left,clipDelta:moved});
  } finally {if(faults.length)console.error(faults);await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
