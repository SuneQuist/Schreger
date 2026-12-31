// Production preview URL and the extracted RC61 study root, respectively.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require('playwright-core');
const [url,study]=process.argv.slice(2);
const read=name=>fs.readFileSync(path.resolve(study,'Links/Projects','GU-'+name+'.music.json'),'utf8');
const project=read('Carry'),key='music-studio-v1-project';
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,timeout:120000,args:['--disable-gpu','--autoplay-policy=no-user-gesture-required']});
 try{
 const p=await browser.newPage({viewport:{width:1600,height:940},serviceWorkers:'block'}),faults=[];
 p.on('pageerror',e=>faults.push(e.message));p.setDefaultTimeout(75000);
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
 const written=n=>p.waitForFunction(({key,n})=>JSON.parse(localStorage.getItem(key)).tracks[0].notes.filter(x=>x.autoKept?.heldLink).length===n,{key,n});
 const open=async()=>{await p.keyboard.press('Control+a');await button('Play as slap',p).click();await button('Open').click();await button('Finish links').click()};
 await p.goto(url);await p.locator('[title="Ctrl+Right"]').click();
 const saved=await state();
 await open();
 const duration=panel.getByLabel('Linked note ending'),marked=panel.locator('input:checked');
 assert.equal(await duration.inputValue(),'full');
 assert.equal(await marked.count(),9);
 const choices=panel.getByRole('checkbox');
 for(const width of [320,390,800,1600]){
  await p.setViewportSize({width,height:width<600?700:940});
  assert(await panel.evaluate(el=>[el,el.querySelector('.content'),el.querySelector('.changes')].every(e=>e.clientWidth>=e.scrollWidth-1)));
  assert(await button('Keep checked').isVisible());
 }
 await button('Clear all').click();assert(await button('Keep checked').isDisabled());
 await choices.first().check();assert.equal(await marked.count(),1);
 await duration.selectOption('threeQuarters');assert.equal(await marked.count(),1);
 assert.match(await panel.locator('.gate').first().innerText(),/120 → 180/);
 await button('Back to editor').click();await button('Review slap',p).click();
 assert.equal(await duration.inputValue(),'threeQuarters');assert.equal(await marked.count(),1);
 await button('Keep checked').click();await written(1);const single=await state();
 assert.equal(single[6].duration,180);assert.equal(single[6].autoKept.slapGate,120);
 assert.deepEqual(single.filter((_,i)=>i!==6),saved.filter((_,i)=>i!==6));
 await button('Undo',p).click();await written(0);assert.deepEqual(await state(),saved);
 console.log('PASS 4 widths, parked length, preserve checked subset, single approval and Undo.');
 await open();
 const compare=async(command,count)=>{
   const prev=await p.evaluate(()=>window.takes.length);
   await button(command).click();
   await p.waitForFunction(prev=>window.takes.length===prev+2,prev,{timeout:240000});
   const data=await p.evaluate(()=>{
     const [a,b]=window.takes.slice(-2);
     return {renders:window.renders,aligned:a.at===b.at&&a.buffer.length===b.buffer.length,frames:a.buffer.length,
       loop:a.loop&&b.loop,gain:b.gain.gain.value};
   });
   assert.equal(data.renders,count);assert(data.aligned);assert(data.gain>0);return data;
 };
 for(const [index,[length,take]]of [['full','Finish'],['breath','Breath'],['threeQuarters','Partial']].entries()){
   if(index)await duration.selectOption(length);
   assert.equal(await marked.count(),9);
   const whole=await compare('Play comparison',index+2);
   assert(!whole.loop);
   const hashes=await p.evaluate(async()=>Promise.all(window.takes.slice(-2).map(async({buffer})=>{
    const bytes=new Uint8Array(8*buffer.length);
    for(let i=0;i<2;i++)bytes.set(new Uint8Array(buffer.getChannelData(i).buffer),i*4*buffer.length);
    return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))).map(x=>x.toString(16).padStart(2,'0')).join('');
   })));
   for(const [i,t] of hashes.entries()){
    const wav=fs.readFileSync(path.resolve(study,fs.existsSync(path.resolve(study,'Links/Full'))?'Links/Full':'Listening/Full','GU-'+(i?take:'Carry')+'.wav'));
    const pcm=new Float32Array(whole.frames*2);
    for(let f=0;f<whole.frames;f++)for(let ch=0;ch<2;ch++)pcm[whole.frames*ch+f]=wav.readInt16LE(44+4*f+ch*2)/32768;
    assert.equal(t,require('node:crypto').createHash('sha256').update(Buffer.from(pcm.buffer)).digest('hex'));
   }
   const first=await compare('Hear changes',index+2);assert(first.loop&&first.gain===whole.gain);
   assert.match(await panel.locator('.ending-cue').innerText(),/#9/);
   assert.equal(await marked.count(),9);
   const status=panel.locator('.audition [role=status]');
   const count=Number((await status.innerText()).match(/1 of (\d+)/)[1]);assert(count>=2);
   for(let j=1;j<=count;j++){
     const next=await compare('Next change',index+2);
     assert(next.loop&&next.gain===whole.gain);
     assert((await status.innerText()).includes((1+j%count)+' of '+count));
   }
   assert.match(await panel.locator('.ending-cue').innerText(),/#9/);
   const again=await compare('Whole phrase',index+2);assert.deepEqual(again,whole);
   assert.equal(await panel.locator('.ending-cue').count(),0);
   await button('Original').click();
   await p.waitForFunction(()=>window.takes.at(-2).gain.gain.value>0&&window.takes.at(-1).gain.gain.value===0);
   await button('Preview').click();await button('Stop').click();
   assert.deepEqual(await state(),saved);
   console.log('PASS',take,'preview equals native export before gain, loops',count,'wrapped and returned to Whole phrase. No extra renders.',JSON.stringify(whole));
 }
 await duration.selectOption('full');
 await button('Keep checked').click();await written(9);
 const done=await state();
 assert.deepEqual(done,JSON.parse(read('Finish')).tracks[0].notes);
 await button('Undo',p).click();await written(0);assert.deepEqual(await state(),saved);
 await button('Redo',p).click();await written(9);assert.deepEqual(await state(),done);
 await p.reload();await p.locator('[title="Ctrl+Right"]').click();assert.deepEqual(await state(),done);
 await open();assert.equal(await choices.count(),0);
 await button('Discard').click();
 assert.deepEqual(faults,[]);
 console.log('PASS Finish all changes, Undo, Redo, reload, no re-offer. No uncaught page errors.');
 }finally{await browser.close()}
})().catch(err=>{console.error(err);process.exitCode=1});
