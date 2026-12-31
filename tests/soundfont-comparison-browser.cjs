// node tests/soundfont-comparison-browser.cjs <production URL> <Connect.music.json>
const {chromium}=require('playwright-core');
const fs=require('node:fs'),assert=require('node:assert/strict');
const [url,fixture]=process.argv.slice(2);
const project=fs.readFileSync(fixture,'utf8'),key='music-studio-v1-project';
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,timeout:120000,args:['--disable-gpu','--autoplay-policy=no-user-gesture-required']});
 const p=await browser.newPage({viewport:{width:1600,height:940},serviceWorkers:'block'}),faults=[];
 const board=p.locator('dialog.soundboard'),button=name=>board.getByRole('button',{name,exact:true});
 const source=board.getByRole('combobox',{name:'Listen to',exact:true});
 const status=board.locator('section.listen small');
 p.on('pageerror',e=>faults.push(String(e)));p.setDefaultTimeout(180000);
 try{
  await p.addInitScript(({key,project})=>{
   if(!localStorage.getItem(key))localStorage.setItem(key,project);
   window.AudioContext=class extends window.AudioContext{constructor(o){super({...o,sampleRate:48000})}};
   window.takes=[];window.renders=0;
   new MutationObserver(list=>{
    for(const ev of list)for(const n of ev.addedNodes)
     if(n instanceof HTMLIFrameElement&&n.hasAttribute('data-match-trial'))window.renders++;
   }).observe(document,{subtree:true,childList:true});
   const start=AudioBufferSourceNode.prototype.start,connect=AudioNode.prototype.connect,gains=new WeakMap();
   AudioNode.prototype.connect=function(node,...args){
    if(this instanceof AudioBufferSourceNode&&node instanceof GainNode)gains.set(this,node);
    return connect.call(this,node,...args);
   };
   AudioBufferSourceNode.prototype.start=function(at,...args){
    if(this.context instanceof AudioContext&&this.buffer?.duration>.5&&gains.has(this)){
     const gain=gains.get(this);let sum=0;
     for(let i=0;i<2;i++)for(const x of this.buffer.getChannelData(i))sum+=x*x;
     window.takes.push({at,gain,node:this,buffer:this.buffer,rms:Math.sqrt(sum/(2*this.buffer.length)),stamp:performance.now()});
    }
    return start.call(this,at,...args);
   };
  },{key,project});
  await p.goto(url);await p.locator('[title="Ctrl+Right"]').waitFor();
  if(!await p.locator('.instrument-soundboard').isVisible())await p.keyboard.press('Control+ArrowRight');
  await p.locator('.instrument-soundboard').click();
  if(await button('Enable audio').isVisible())await button('Enable audio').click();
  await button('Audition note').waitFor();
  await source.waitFor();
  const original=await p.evaluate(k=>localStorage.getItem(k),key);
  for(const width of [320,390,800,1600]){
    await p.setViewportSize({width,height:900});
    const layout=await p.evaluate(()=>{
      const s=document.querySelector('section.listen');
      return {scroll:s.scrollWidth,client:s.clientWidth,right:s.getBoundingClientRect().right,width:innerWidth};
    });
    assert(layout.scroll<=layout.client+1&&layout.right<=width,JSON.stringify(layout));
  }
  await source.selectOption('normal');
  await button('Compare sound').click();await button('Cancel comparison').click();
  assert.equal(await p.evaluate(()=>takes.length),0);
  const base=await p.evaluate(()=>renders);
  await button('Compare sound').click();
  await p.waitForFunction(()=>takes.length===3||document.querySelector('section.listen small').innerText.includes('silent'));
  const read=()=>p.evaluate(()=>takes.map(t=>({at:t.at,level:t.rms*t.gain.gain.value,gain:t.gain.gain.value,frames:t.buffer.length,loop:t.node.loop})));
  const a=await read();console.log('Normal',a);
  assert(a[0].at===a[1].at&&a[0].frames===a[1].frames&&a[0].level>0&&a[1].gain===0&&a[0].loop&&a[1].loop);
  await source.selectOption('tuned');
  await p.waitForFunction(()=>takes[0].gain.gain.value===0&&takes[1].gain.gain.value>0);
  const b=await read();console.log('Toned',b);assert.equal(b.length,3);
  assert(Math.abs(a[0].level-b[1].level)<1e-6);
  assert(await p.evaluate(()=>takes[0].buffer.getChannelData(0).some((n,i)=>n!==takes[1].buffer.getChannelData(0)[i])));
  assert.equal(await p.evaluate(()=>renders),base+3);
  await source.selectOption('bare');
  await p.waitForFunction(()=>takes.slice(0,2).every(t=>t.gain.gain.value===0)&&takes[2].gain.gain.value>0);
  const c=await read();
  assert.equal(c[0].at,c[2].at);assert.equal(c[0].frames,c[2].frames);
  assert(Math.abs(a[0].level-c[2].level)<1e-6);
  console.log('Bare',c);
  await button('Stop comparison').click();
  await button('Compare sound').click();
  await p.waitForFunction(()=>takes.length===6);
  assert.equal(await p.evaluate(()=>renders),base+3);
  await button('■ Stop').click();await button('Compare sound').waitFor();
  assert.equal(await p.evaluate(k=>localStorage.getItem(k),key),original);
  await button('Close Soundboard').click();
  assert.deepEqual(faults,[]);
  console.log('PASS four layouts, cancellation, synchronized loop, gain switch, different raw samples, no re-render on replay, global stop and no project writes.');
 }catch(e){console.error(faults);console.error(await status.innerText({timeout:1500}).catch(()=>''));throw e}
 finally{await browser.close()}
})().catch(err=>{console.error(err);process.exitCode=1});
