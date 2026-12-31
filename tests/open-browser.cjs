// Test the real editor on the original Connect take. Use a disposable browser profile.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require('playwright-core');
const [url,dir]=process.argv.slice(2);
const read=name=>fs.readFileSync(path.resolve(dir,name+'.music.json'),'utf8');
const project=read('Connect'),original=JSON.parse(project).tracks[0].notes;
const expected=JSON.parse(read('Open')).tracks[0].notes;
const key='music-studio-v1-project';
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,timeout:120000,args:['--disable-gpu','--autoplay-policy=no-user-gesture-required']});
 try{
 const page=await browser.newPage({viewport:{width:1600,height:940},serviceWorkers:'block'}),faults=[];
 page.on('pageerror',e=>faults.push(e.message));page.setDefaultTimeout(75000);
 await page.addInitScript(({key,project})=>{
  if(!localStorage.getItem(key))localStorage.setItem(key,project);
  window.AudioContext=class extends window.AudioContext{constructor(o){super({...o,sampleRate:48000})}};
  const start=AudioBufferSourceNode.prototype.start;window.takes=[];
  AudioBufferSourceNode.prototype.start=function(at,...args){
    if(this.context instanceof AudioContext&&this.buffer?.duration>1.8)window.takes.push({at,buffer:this.buffer});
    return start.call(this,at,...args);
  };
 },{project,key});
 const panel=page.locator('dialog.slap-preview'),button=(name,loc=panel)=>loc.getByRole('button',{name,exact:true});
 const state=()=>page.evaluate(k=>JSON.parse(localStorage.getItem(k)).tracks[0].notes,key);
 const written=async n=>page.waitForFunction(({key,n,original})=>JSON.parse(localStorage.getItem(key)).tracks[0].notes.filter((x,i)=>x.duration!==original[i].duration).length===n,{key,n,original});
 const open=async()=>{await page.keyboard.press('Control+a');await button('Play as slap',page).click();await button('Open').click()};
 await page.goto(url);await page.locator('[title="Ctrl+Right"]').click();
 const saved=await state();
 await open();
 assert.equal(await panel.locator('.gate').count(),10);
 for(const width of [320,390,800,1600]){
   await page.setViewportSize({width,height:width<600?700:940});
   assert(await panel.evaluate(el=>el.clientWidth>=el.scrollWidth-1));
   assert(await button('Keep checked').isVisible());
 }
 console.log('PASS Open ten gates and four widths');
 await button('Play comparison').click();
 await page.waitForFunction(()=>window.takes.length>=2,null,{timeout:210000});
 const hashes=await page.evaluate(async()=>Promise.all(window.takes.slice(-2).map(async({at,buffer})=>{
   const bytes=new Uint8Array(8*buffer.length);
   for(let i=0;i<2;i++)bytes.set(new Uint8Array(buffer.getChannelData(i).buffer),i*4*buffer.length);
   return {at,frames:buffer.length,hash:Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))).map(x=>x.toString(16).padStart(2,'0')).join('')};
 })));
 assert.equal(hashes[0].at,hashes[1].at);
 for(const [i,t] of hashes.entries()){
  const wav=fs.readFileSync(path.resolve(dir,'../Full',i?'Open.wav':'Connect.wav'));
  const pcm=new Float32Array(t.frames*2);
  for(let f=0;f<t.frames;f++)for(let ch=0;ch<2;ch++){
    const v=wav.readInt16LE(44+4*f+ch*2);pcm[t.frames*ch+f]=v/32768;
  }
  assert.equal(t.hash,require('node:crypto').createHash('sha256').update(Buffer.from(pcm.buffer)).digest('hex'));
 }
 console.log('PASS aligned actual playback equals full export prefix before gain',JSON.stringify(hashes));
 if(await button('Stop').isVisible())await button('Stop').click();
 await button('Clear all').click();await panel.getByRole('checkbox').first().check();
 await button('Back to editor').click();await button('Review slap',page).click();
 assert.equal(await panel.locator('input:checked').count(),1);
 assert.deepEqual(await state(),saved);
 await button('Keep checked').click();await written(1);
 const single=await state();assert.equal(single[0].duration,960);assert.deepEqual(single.slice(1),saved.slice(1));
 await button('Undo',page).click();await written(0);assert.deepEqual(await state(),saved);
 await button('Redo',page).click();await written(1);assert.deepEqual(await state(),single);
 await button('Undo',page).click();await written(0);
 await open();await button('Keep checked').click();await written(10);
 const all=await state();
 assert.deepEqual(all.map(n=>n.duration),expected.map(n=>n.duration));
 await page.reload();await page.locator('[title="Ctrl+Right"]').click();
 assert.deepEqual(await state(),all);
 await open();assert.equal(await panel.getByRole('checkbox').count(),0);
 await button('Discard').click();assert.deepEqual(faults,[]);
 console.log('PASS parked single approval, untouched other 42 notes, Undo, Redo, all gates, reload, no further proposals.');
 }finally{await browser.close()}
})().catch(err=>{console.error(err);process.exitCode=1});
