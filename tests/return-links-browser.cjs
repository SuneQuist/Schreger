// Production preview URL and the extracted RC63 study root, respectively.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require('playwright-core');
const [url,study]=process.argv.slice(2);
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,timeout:120000,args:['--no-sandbox','--disable-dev-shm-usage','--disable-gpu','--autoplay-policy=no-user-gesture-required']});
 try{
 for(const bank of ['GU','MS']){
 console.log('Checking',bank);
 const read=name=>fs.readFileSync(path.resolve(study,'Turn/Projects',bank+'-'+name+'.music.json'),'utf8');
const project=read('Finish'),key='music-studio-v1-project';
 const p=await browser.newPage({viewport:{width:1600,height:940},serviceWorkers:'block'}),faults=[];
 p.on('pageerror',e=>faults.push(e.message));p.setDefaultTimeout(75000);
 if(bank==='MS'){
   await p.goto(url+'textures/soundboard-wood.svg');
   await p.evaluate(async id=>{
     const data=await (await fetch('/soundfonts/musescore-general.sf3')).blob();
     if(data.size!==39900972)throw Error('Missing bank');
     await new Promise((ok,fail)=>{
       const req=indexedDB.open('music-studio-library',1);
       req.onupgradeneeded=()=>req.result.createObjectStore('soundfonts',{keyPath:'id'});
       req.onerror=()=>fail(req.error);
       req.onsuccess=()=>{
         const t=req.result.transaction('soundfonts','readwrite');
         t.objectStore('soundfonts').put({id,name:'MuseScore General',data});
         t.oncomplete=()=>{req.result.close();ok()};
         t.onabort=()=>fail(t.error);
       };
     });
   },JSON.parse(project).tracks[0].instrument.bankId);
 }
 await p.addInitScript(({key,project})=>{
  if(!localStorage.getItem(key))localStorage.setItem(key,project);
  window.AudioContext=class extends window.AudioContext{constructor(o){super({...o,sampleRate:48000})}};
  const start=AudioBufferSourceNode.prototype.start,connect=AudioNode.prototype.connect,links=new WeakMap();
  window.takes=[];window.renders=0;
  new MutationObserver(list=>{
    for(const ev of list)for(const n of ev.addedNodes)
       if(n instanceof HTMLIFrameElement&&n.hasAttribute('data-match-trial'))window.renders++;
  }).observe(document,{subtree:true,childList:true});
  AudioNode.prototype.connect=function(node,...args){
    if(this instanceof AudioBufferSourceNode&&node instanceof GainNode)links.set(this,node);
    return connect.call(this,node,...args);
  };
  AudioBufferSourceNode.prototype.start=function(at,...args){
    if(this.context instanceof AudioContext&&this.buffer&&links.has(this))
      window.takes.push({at,buffer:this.buffer,gain:links.get(this),loop:this.loop});
    return start.call(this,at,...args);
  };
 },{project,key});
 const panel=p.locator('dialog.slap-preview'),button=(name,loc=panel)=>loc.getByRole('button',{name,exact:true});
 const state=()=>p.evaluate(k=>JSON.parse(localStorage.getItem(k)).tracks[0].notes,key);

 const written=kind=>p.waitForFunction(({key,kind})=>JSON.parse(localStorage.getItem(key)).tracks[0].notes[36].articulation===kind,{key,kind});
 const open=async()=>{await p.keyboard.press('Control+a');await button('Play as slap',p).click();await button('Open').click();await button('Linked turns').click()};
 await p.goto(url);await p.locator('[title="Ctrl+Right"]').click();
 const saved=await state();
 await open();
 const choices=panel.getByRole('checkbox');
 assert.equal(await choices.count(),1);
 assert.match(await panel.locator('.changes').innerText(),/#37 Slap.*#38 Pull-off/);
 assert.match(await panel.locator('.blocked-turn').innerText(),/#30.*#33.*#31.*#32.*#33/);
 assert.equal(await button('Original').getAttribute('aria-pressed'),'true');
 for(const width of [320,390,800,1600]){
  await p.setViewportSize({width,height:width<600?700:940});
  assert(await panel.evaluate(el=>[el,el.querySelector('.content'),el.querySelector('.changes')].every(e=>e.clientWidth>=e.scrollWidth-1)));
  assert(await button('Keep checked').isVisible());
 }
 await choices.uncheck();assert(await button('Keep checked').isDisabled());
 await button('Back to editor').click();await button('Review slap',p).click();
 assert(!await choices.isChecked());await choices.check();
 console.log('PASS four layouts, withheld group, one explicit turn, parked choices. Original selected first.');
 const compare=async(command)=>{
   const prev=await p.evaluate(()=>window.takes.length);
   await button(command).click();
   await p.waitForFunction(prev=>window.takes.length>=prev+2||document.querySelector('.slap-preview [role=alert]'),prev,{timeout:240000});
   const data=await p.evaluate(()=>{
     const [a,b,c]=window.takes.slice(-3);
     if(!c)throw Error('Missing support. '+document.querySelector('.slap-preview').innerText);
     return {renders:window.renders,aligned:a.at===b.at&&a.at===c.at&&a.buffer.length===b.buffer.length&&a.buffer.length===c.buffer.length,frames:a.buffer.length,
       loop:a.loop&&b.loop&&c.loop,gain:a.gain.gain.value};
   });
   assert.equal(data.renders,3);assert(data.aligned);assert(data.gain>0);return data;
 };
 const whole=await compare('Play comparison');
 assert(!whole.loop);
 const hashes=await p.evaluate(async()=>Promise.all(window.takes.slice(-3).map(async({buffer})=>{
    const bytes=new Uint8Array(8*buffer.length);
    for(let i=0;i<2;i++)bytes.set(new Uint8Array(buffer.getChannelData(i).buffer),i*4*buffer.length);
    return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))).map(x=>x.toString(16).padStart(2,'0')).join('');
 })));
 for(const [i,t] of hashes.entries()){
    const wav=fs.readFileSync(path.resolve(study,'Turn/Full',bank+'-'+['Finish','Return','Supported'][i]+'.wav'));
    const pcm=new Float32Array(whole.frames*2);
    for(let f=0;f<whole.frames;f++)for(let ch=0;ch<2;ch++)pcm[whole.frames*ch+f]=wav.readInt16LE(44+4*f+ch*2)/32768;
    assert.equal(t,require('node:crypto').createHash('sha256').update(Buffer.from(pcm.buffer)).digest('hex'));
 }
 const loop=await compare('Hear changes');assert(loop.loop&&loop.gain===whole.gain);
 assert(loop.frames>32000&&loop.frames<40000);
 const cue=await panel.locator('.turn-cue').innerText();
 assert.match(cue,/#39.*dB quieter/);console.log('PASS following attack cue.',cue);
 const label=await panel.locator('.support-cue').innerText();
 assert.match(label,bank==='GU'?/#39.*2\.9 dB/:/#39.*2\.5 dB/);
 assert(await button('Keep checked').isDisabled());
 for(const i of [1,2,0,2]){
   await button(['Original','Preview','Supported'][i]).click();
   await p.waitForFunction(i=>window.takes.slice(-3).every((x,j)=>j===i?x.gain.gain.value>0:x.gain.gain.value===0),i);
 }
 for(const width of [320,390,800,1600]){
  await p.setViewportSize({width,height:width<600?700:940});
  assert(await panel.evaluate(el=>[el,el.querySelector('.content'),el.querySelector('.audition')].every(e=>e.clientWidth>=e.scrollWidth-1)));
  assert(await button('Keep supported').isVisible());
 }
 await button('Stop').click();
 assert.deepEqual(await state(),saved);
 console.log('PASS native export prefixes match full preview. Synchronized turn loop, gains and no writes.',whole,loop);
 await button('Keep supported').click();await written('slap');
 const supported=await state();
 assert.deepEqual(supported,JSON.parse(read('Supported')).tracks[0].notes);
 await button('Undo',p).click();await written('hammer');assert.deepEqual(await state(),saved);
 await button('Redo',p).click();await written('slap');assert.deepEqual(await state(),supported);
 await p.reload();await p.locator('[title="Ctrl+Right"]').click();assert.deepEqual(await state(),supported);
 await open();assert.equal(await choices.count(),1);
 assert.equal(await button('Finish').getAttribute('aria-pressed'),'true');
 await button('Discard').click();assert.deepEqual(await state(),supported);
 console.log('PASS three-way comparison, one supported approval, undo, redo, reload and recheck.');
 await p.evaluate(({project,key})=>localStorage.setItem(key,project),{project,key});
 await p.reload();await p.locator('[title="Ctrl+Right"]').click();
 await open();
 await button('Preview').click();await button('Keep checked').click();await written('slap');
 const done=await state();
 assert.deepEqual(done,JSON.parse(read('Return')).tracks[0].notes);
 await button('Undo',p).click();await written('hammer');assert.deepEqual(await state(),saved);
 await button('Redo',p).click();await written('slap');assert.deepEqual(await state(),done);
 await p.reload();await p.locator('[title="Ctrl+Right"]').click();assert.deepEqual(await state(),done);
 await open();assert.equal(await choices.count(),0);
 await button('Discard').click();
 assert.deepEqual(faults,[]);
 console.log('PASS discard, approval, Undo, Redo, reload, no re-offer. No uncaught page errors.');
 const fast=JSON.parse(read('Supported'));fast.bpm=140;
 await p.evaluate(({fast,key})=>localStorage.setItem(key,JSON.stringify(fast)),{fast,key});
 await p.reload();await p.locator('[title="Ctrl+Right"]').click();
 await open();assert.equal(await button('Finish').getAttribute('aria-pressed'),'true');
 await button('Hear changes').click();
 await p.waitForFunction(()=>window.takes.length>=2||document.querySelector('.slap-preview [role=alert]'),null,{timeout:240000});
 const tempo=await p.evaluate(()=>({renders:window.renders,takes:window.takes.length,cue:document.querySelector('.turn-cue')?.innerText}));
 assert.equal(tempo.takes,2);assert.equal(tempo.renders,2);
 assert.equal(await button('Supported').count(),0);
 await button('Discard').click();assert.deepEqual(await state(),supported);
 console.log('PASS 140 BPM fresh check. No fixed support.',tempo);
 assert.deepEqual(faults,[]);
 await p.close();
 }
 }finally{await browser.close()}
})().catch(err=>{console.error(err);process.exitCode=1});
