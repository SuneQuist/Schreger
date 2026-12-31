// CHROMIUM_PATH=... node tests/slap-browser.cjs <Vite URL> <Grid.music.json> [screenshot folder]
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {chromium}=require('playwright-core');
const [url,fixture,out]=process.argv.slice(2);
const project=fs.readFileSync(fixture,'utf8'),key='music-studio-v1-project';
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,timeout:120000,args:['--disable-gpu','--autoplay-policy=no-user-gesture-required']});
 const p=await browser.newPage({viewport:{width:1600,height:940},serviceWorkers:'block'}),faults=[];
 p.setDefaultTimeout(120000);
 p.on('pageerror',e=>{faults.push(e.message);console.error(String(e))});
 await p.addInitScript(({key,project})=>{
  if(!localStorage.getItem(key))localStorage.setItem(key,project);
  window.AudioContext=class extends window.AudioContext{constructor(o){super({...o,sampleRate:48000})}};
  const connect=AudioNode.prototype.connect,start=AudioBufferSourceNode.prototype.start,links=new WeakMap();
  window.clips=[];window.renders=0;
  new MutationObserver(list=>{
    for(const ev of list)for(const n of ev.addedNodes)
       if(n instanceof HTMLIFrameElement&&n.hasAttribute('data-match-trial'))window.renders++;
  }).observe(document,{subtree:true,childList:true});
  document.addEventListener('click',event=>{
    if(event.target.closest('dialog.slap-preview .audition button'))window.clicked=performance.now();
  },true);
  AudioNode.prototype.connect=function(node,...args){
    if(this instanceof AudioBufferSourceNode&&node instanceof GainNode)links.set(this,node);
    return connect.call(this,node,...args);
  };
  AudioBufferSourceNode.prototype.start=function(at,...args){
    if(this.context instanceof AudioContext&&this.buffer?.duration>1.8&&links.has(this)){
      let energy=0;
      for(let i=0;i<2;i++)for(const n of this.buffer.getChannelData(i))energy+=n*n;
      window.clips.push({at,gain:links.get(this),rms:Math.sqrt(energy/(2*this.buffer.length)),frames:this.buffer.length,
        loop:this.loop,stamp:performance.now()-window.clicked,buffer:this.buffer});
    }
    return start.call(this,at,...args);
  };
 },{project,key});
 const screen=async tag=>{if(out){fs.mkdirSync(out,{recursive:true});await p.screenshot({path:path.join(out,tag+'.png')})}};
 const panel=p.locator('dialog.slap-preview'),button=(name,loc=panel)=>loc.getByRole('button',{name,exact:true});
 const projectNow=()=>p.evaluate(key=>JSON.parse(localStorage.getItem(key)),key);
 const changed=async count=>p.waitForFunction(({key,count})=>JSON.parse(localStorage.getItem(key)).tracks[0].notes.filter(n=>n.autoKept).length===count,{key,count});
 const savedNotes=async()=>(await projectNow()).tracks[0].notes;
 const chooseAll=async()=>{await p.keyboard.press('Control+a');await button('Play as slap',p).click();await panel.waitFor({state:'visible'})};
 const compare=async (name,renders,command='Play comparison')=>{
   const prev=await p.evaluate(()=>window.clips.length);
   await button(command).click();
   await p.waitForFunction(count=>window.clips.length===count+2,prev,{timeout:180000});
   const stats=await p.evaluate(()=>{
     const [a,b]=window.clips.slice(-2);
     const x=a.buffer,y=b.buffer;
     const l=x.getChannelData(0),r=x.getChannelData(1),ll=y.getChannelData(0),rr=y.getChannelData(1);
     const first=l.findIndex((v,i)=>v!==ll[i]||r[i]!==rr[i]);
     return {renders:window.renders,frames:a.frames,elapsed:a.stamp,first,loop:a.loop&&b.loop,
       matchedClock:a.at===b.at,edges:[l,r,ll,rr].every(row=>row[0]===0&&row.at(-1)===0)};
   });
   assert.equal(stats.renders,renders);assert(stats.matchedClock);assert(stats.elapsed>=0);
   console.log('Timing',name,JSON.stringify(stats));return stats;
 };
 const checks=panel.getByRole('checkbox');
 try{
  await p.goto(url,{timeout:150000});await p.locator('[title="Ctrl+Right"]').click();
  const original=await savedNotes();
  await chooseAll();
  assert.equal(await checks.count(),11);assert.equal(await button('Follow').getAttribute('aria-pressed'),'true');
  await screen('follow');
  const first=await compare('Follow',2);
  assert(first.first>0&&!first.loop);
  const levels=()=>p.evaluate(()=>window.clips.slice(-2).map(x=>[x.at,x.gain.gain.value,x.rms,x.frames]));
  const [a,b]=await levels();assert(a[0]===b[0]&&a[1]===0&&b[1]>0&&b[1]<=1&&a[3]===b[3]);
  await button('Original').click();
  await p.waitForFunction(()=>window.clips[0].gain.gain.value>0&&window.clips[1].gain.gain.value===0);
  const x=(await levels())[0];assert(Math.abs(x[1]*x[2]-b[1]*b[2])<1e-7);
  console.log('PASS aligned actual playback, matched stereo levels',x[1]*x[2],b[1]*b[2],x[3],'frames');
  const focus=await compare('Hear changes',2,'Hear changes');
  assert(focus.loop&&focus.edges&&focus.first===9600&&focus.frames===91200);
  assert.equal((await levels())[0][1],x[1]);
  const whole=await compare('Whole phrase',2,'Whole phrase');
  assert(!whole.loop&&whole.frames===first.frames&&whole.first===first.first);
  await button('Stop').click();
  await button('Thumb').click();assert.equal(await checks.count(),27);
  await compare('Thumb',3);await button('Stop').click();
  await button('Connect').click();assert.equal(await panel.locator('.gate').count(),10);
  await compare('Connect',4);await button('Stop').click();
  assert(await p.evaluate(()=>{
    const src=window.clips[0].buffer;
    return [4,6,8].every(i=>[0,1].every(c=>{
      const a=src.getChannelData(c),b=window.clips[i].buffer.getChannelData(c);
      return a.length===b.length&&a.every((v,k)=>v===b[k]);
    }));
  }));
  console.log('PASS 4 renders for 3 modes. Two replay ranges with unchanged original, pair gains and a 200 ms lead.');

  assert.match(await panel.locator('.gate').first().textContent(),/120 → 240 ticks/);
  await screen('connect');
  await button('Clear all').click();assert(await button('Keep checked').isDisabled());
  await panel.locator('label').filter({has:panel.page().locator('.gate')}).first().getByRole('checkbox').check();
  await button('Back to editor').click();await button('Review slap',p).click();
  assert.equal(await panel.locator('input:checked').count(),1);
  assert.deepEqual(await savedNotes(),original);
  await button('Keep checked').click();await changed(2);
  const committed=await savedNotes();
  assert.equal(committed.filter((n,i)=>n.duration!==original[i].duration).length,1);
  committed.forEach((n,i)=>{for(const k of ['key','start','velocity','id'])assert.equal(n[k],original[i][k]);if(!n.autoKept)assert.deepEqual(n,original[i])});
  await button('Undo',p).click();await changed(0);assert.deepEqual(await savedNotes(),original);
  await button('Redo',p).click();await changed(2);assert.deepEqual(await savedNotes(),committed);
  await button('Undo',p).click();await changed(0);
  console.log('PASS one linked approval, park and reopen, one undo, redo, pitch/start/velocity, untouched notes');
  // The pending list should survive a real bulk dynamics edit and history.
  await chooseAll();
  await button('Back to editor').click();
  const adjust=p.locator('dialog.note-actions');
  const dynamics=async value=>{
    await p.locator('button.desktop-note-actions').click({timeout:15000});
    await adjust.getByLabel('Velocity (0 = silent)').fill(String(value),{timeout:10000});
    await button('Apply',adjust).click();
    await adjust.waitFor({state:'hidden',timeout:10000});
  };
  const waitVelocity=async value=>p.waitForFunction(({key,value})=>
    JSON.parse(localStorage.getItem(key)).tracks[0].notes.every(n=>n.velocity===value&&n.entryVelocity==='authored'),
    {key,value},{timeout:10000});
  await dynamics(99);await waitVelocity(99);
  await button('Review slap',p).click();
  assert.equal(await panel.locator('input:checked').count(),11);
  assert.match(await panel.locator('label').first().textContent(),/velocity 99/);
  await button('Back to editor').click();
  await dynamics(100);await waitVelocity(100);
  await button('Review slap',p).click();
  assert.equal(await panel.locator('input:checked').count(),11);
  await button('Discard').click();
  await chooseAll();assert.equal(await checks.count(),0);
  await button('Discard').click();
  await button('Undo',p).click();await waitVelocity(99);
  await button('Undo',p).click();
  await p.waitForFunction(key=>JSON.parse(localStorage.getItem(key)).tracks[0].notes.every(n=>n.velocity===100&&!n.entryVelocity),key,{timeout:10000});
  assert.deepEqual(await savedNotes(),original);
  console.log('PASS parked checks at velocity 99, authored return to 100, fresh Follow abstains, undo restores legacy input');
  await chooseAll();await button('Thumb').click();await button('Play comparison').click();
  await button('Cancel audio').click();await button('Discard').click();
  assert.deepEqual(await savedNotes(),original);
  await chooseAll();await button('Keep checked').click();await changed(11);
  const after=await savedNotes();assert.equal(after.filter((n,i)=>n.duration!==original[i].duration).length,0);
  await p.reload({timeout:150000});await p.locator('[title="Ctrl+Right"]').click();
  assert.deepEqual(await savedNotes(),after);assert.deepEqual(faults,[]);
  console.log('PASS cancellation, discard without writes, all Follow approvals, reload, no page errors');
 }catch(e){
   await screen('failure');console.error((await p.locator('body').innerText()).slice(-800));throw e;
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
