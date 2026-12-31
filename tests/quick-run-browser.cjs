// Run with the production preview URL and the study Listening/Projects folder.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require('playwright-core');
const [url,dir]=process.argv.slice(2);
const read=name=>fs.readFileSync(path.resolve(dir,'GU-'+name+'.music.json'),'utf8');
const project=read('Open'),key='music-studio-v1-project';
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,timeout:120000,args:['--disable-gpu','--autoplay-policy=no-user-gesture-required']});
 try{
 const p=await browser.newPage({viewport:{width:1600,height:940},serviceWorkers:'block'}),faults=[];
 p.on('pageerror',e=>faults.push(e.message));p.setDefaultTimeout(75000);
 await p.addInitScript(({key,project})=>{
  if(!localStorage.getItem(key))localStorage.setItem(key,project);
  window.AudioContext=class extends window.AudioContext{constructor(o){super({...o,sampleRate:48000})}};
  const start=AudioBufferSourceNode.prototype.start;window.takes=[];
  AudioBufferSourceNode.prototype.start=function(at,...args){
    if(this.context instanceof AudioContext&&this.buffer?.duration>1.8)window.takes.push({at,buffer:this.buffer});
    return start.call(this,at,...args);
  };
 },{project,key});
 const panel=p.locator('dialog.slap-preview'),button=(name,loc=panel)=>loc.getByRole('button',{name,exact:true});
 const state=()=>p.evaluate(k=>JSON.parse(localStorage.getItem(k)).tracks[0].notes,key);
 const written=n=>p.waitForFunction(({key,n})=>JSON.parse(localStorage.getItem(key)).tracks[0].notes.filter(x=>x.articulation==='dead').length===n,{key,n});
 const open=async()=>{await p.keyboard.press('Control+a');await button('Play as slap',p).click();await button('Open').click();await button('Quick runs').click()};
 await p.goto(url);await p.locator('[title="Ctrl+Right"]').click();
 const saved=await state(),dead=saved.filter(x=>x.articulation==='dead').length;
 await open();
 assert.equal(await panel.locator('input:checked').count(),4);
 const touch=n=>panel.getByLabel('Touch for note '+n,{exact:true});
 assert.equal(await touch(10).inputValue(),'short');assert.equal(await touch(13).inputValue(),'short');
 for(const width of [320,390,800,1600]){
  await p.setViewportSize({width,height:width<600?700:940});
  assert(await panel.evaluate(el=>[el,el.querySelector('.content'),el.querySelector('.changes')].every(e=>e.clientWidth>=e.scrollWidth-1)));
 }
 await button('Clear all').click();assert(await button('Keep checked').isDisabled());
 await button('Select suggested').click();assert.equal(await panel.locator('input:checked').count(),4);
 await button('Play comparison').click();
 await p.waitForFunction(()=>window.takes.length>=2,null,{timeout:240000});
 const hashes=await p.evaluate(async()=>Promise.all(window.takes.slice(-2).map(async({at,buffer})=>{
  const bytes=new Uint8Array(8*buffer.length);
  for(let i=0;i<2;i++)bytes.set(new Uint8Array(buffer.getChannelData(i).buffer),i*4*buffer.length);
  return {at,frames:buffer.length,hash:Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))).map(x=>x.toString(16).padStart(2,'0')).join('')};
 })));
 assert.equal(hashes[0].at,hashes[1].at);
 for(const [i,t] of hashes.entries()){
  const wav=fs.readFileSync(path.resolve(dir,'../Full',i?'GU-Carry.wav':'GU-Open.wav'));
  const pcm=new Float32Array(t.frames*2);
  for(let f=0;f<t.frames;f++)for(let ch=0;ch<2;ch++)pcm[t.frames*ch+f]=wav.readInt16LE(44+4*f+ch*2)/32768;
  assert.equal(t.hash,require('node:crypto').createHash('sha256').update(Buffer.from(pcm.buffer)).digest('hex'));
 }
 console.log('PASS aligned actual playback equals Open and Carry full exports before gain',JSON.stringify(hashes));
 if(await button('Stop').isVisible())await button('Stop').click();
 await button('Clear all').click();
 await touch(10).selectOption('muted');
 await button('Keep checked').click();await written(dead+1);
 const single=await state();
 assert.equal(single[9].autoKept.quickMute,true);
 assert.deepEqual(single.filter((_,i)=>i!==9),saved.filter((_,i)=>i!==9));
 await button('Undo',p).click();await written(dead);
 assert.deepEqual(await state(),saved);await open();
 console.log('PASS isolated mute preserves every unchecked note and undo restores the input.');
 await touch(10).selectOption('ring');await touch(13).selectOption('muted');
 await button('Back to editor').click();await button('Review slap',p).click();
 assert.equal(await touch(10).inputValue(),'ring');assert.equal(await touch(13).inputValue(),'muted');
 assert.deepEqual(await state(),saved);
 await touch(10).selectOption('ghost');await touch(13).selectOption('ghost');
 await button('Keep checked').click();await written(dead+2);
 const ghost=await state(),facts=ns=>ns.map(n=>[n.id,n.key,n.start,n.duration,n.velocity,n.articulation,n.fingering]);
 assert.deepEqual(facts(ghost),facts(JSON.parse(read('Ghost')).tracks[0].notes));
 await button('Undo',p).click();await written(dead);assert.deepEqual(await state(),saved);
 await button('Redo',p).click();await written(dead+2);assert.deepEqual(await state(),ghost);
 await p.reload();await p.locator('[title="Ctrl+Right"]').click();assert.deepEqual(await state(),ghost);
 assert.deepEqual(faults,[]);
 console.log('PASS 4 widths, parked choices, clear, select suggested, explicit Ghost, Undo, Redo and reload.');
 }finally{await browser.close()}
})().catch(err=>{console.error(err);process.exitCode=1});
