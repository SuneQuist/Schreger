// Run node tests/arrangement-mobile-browser.cjs dist [chromium,webkit].
// Chromium input uses CDP touch gestures. Playwright WebKit covers touch
// taps, rotation, viewport geometry, sticky labels and scroll extents.
const assert=require('node:assert/strict');
const path=require('node:path'),http=require('node:http'),pw=require('playwright-core');
const root=path.resolve(process.argv[2]||'dist');
const matrix=[[390,844],[844,390],[568,320],[320,568],[667,375],[740,360],[932,430],[768,1024],[1024,768],[390,844]];
const key='music-studio-v1-project';
const fixture={version:2,name:'Mobile test',bpm:120,bars:64,timeSignature:[4,4],seed:12345,masterVolume:45,
  tracks:Array.from({length:16},(_,i)=>({
    id:'part'+i,name:'Violin '+(i+1),instrument:{program:40,name:'Violin',bankMSB:0,bankLSB:0,isDrum:false},
    notes:[{id:'a'+i,key:69,start:0,duration:480,velocity:85}],
    sections:[{id:'s'+i,name:'Start '+(i+1),start:0,sourceStart:0,duration:5*1920}],
    sound:{volume:40,pan:0,reverb:10,echo:0,pitch:0,tone:50,repetition:{voices:1,offsetMs:0,random:false}},muted:false,solo:false
  }))};
async function run(kind,url){
 const b=await pw[kind].launch(kind==='chromium'?{executablePath:process.env.CHROMIUM_PATH}:{});
 const p=await b.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true,serviceWorkers:'block'});
 const errors=[];
 p.on('pageerror',e=>errors.push(e.message));
 p.setDefaultTimeout(30000);
 const cdp=kind==='chromium'?await p.context().newCDPSession(p):null;
 const view=p.locator('.arrangement-viewport'),section=view.locator('.arrangement-section').first();
 const button=name=>p.getByRole('button',{name,exact:true}).first();
 const geom=()=>view.evaluate(e=>{
   const rect=s=>s.getBoundingClientRect(),r=rect(e),section=rect(e.querySelector('.arrangement-section'));
   const marker=rect(e.querySelector('.playhead')).left-rect(e.querySelector('.arrangement-content')).left;
   return {w:e.clientWidth,h:e.clientHeight,x:r.x,y:r.y,top:e.scrollTop,left:e.scrollLeft,marker,
     sy:section.y+section.height/2,sx:section.x+section.width/2,
     loop:!!e.querySelector('.loop-region'),follow:document.querySelector('.compact-arrangement-navigation [title="Follow playback marker"]').ariaPressed,
     selected:!!e.querySelector('.chosen')};
 });
 async function swipe(x,y,dx,dy){
   const send=(type,t)=>cdp.send('Input.dispatchTouchEvent',{type:'touch'+type,touchPoints:type==='End'?[]:[{id:1,x:x+t*dx,y:y+t*dy}]});
   await send('Start',0);
   for(let i=1;i<=9;i++){await p.waitForTimeout(17);await send('Move',i/9);}
   await p.waitForTimeout(90);await send('End',1);await p.waitForTimeout(180);
 }
 const reset=async()=>{
  await view.evaluate(v=>v.scrollTo(0,0));await p.waitForTimeout(180);
  if((await geom()).follow==='false')await button('Follow').tap();
  await p.waitForTimeout(100);
 };
 try{
  await p.addInitScript(({key,fixture})=>localStorage.setItem(key,JSON.stringify(fixture)),{key,fixture});
  await p.goto(url);await section.waitFor();
  await p.waitForFunction(()=>!document.querySelector('.mobile-header [aria-label="Settings"]').disabled);
  const original=await p.evaluate(k=>localStorage.getItem(k),key);
  for(const [width,height] of matrix){
   await p.setViewportSize({width,height});
   await p.waitForFunction(([w,h])=>window.innerWidth===w && window.innerHeight===h &&
      document.querySelector('.studio').classList.contains('tablet-sidebar')===(w>=768&&h>=560),[width,height]);
   await p.waitForTimeout(100);
   const layout=await view.evaluate(e=>{
     const h=document.querySelector('.studio-toolbar'),nav=document.querySelector('.compact-arrangement-navigation');
     const overflow=[h,nav,...document.querySelectorAll('.mobile-header,.mobile-toolbar,.mobile-track-bar,.mobile-listening,.touch-edit-row,.studio')].filter(s=>s.scrollWidth>s.clientWidth+1).map(s=>s.className);
     const controls=Array.from(document.querySelectorAll('.studio-toolbar :is(select,button),.compact-arrangement-navigation button')).filter(b=>b.offsetWidth);
     const clipped=controls.filter(b=>{const r=b.getBoundingClientRect();return r.left<-.5||r.right>innerWidth+.5||r.bottom>innerHeight+.5;}).map(b=>b.outerHTML.slice(0,70));
     const css=[e,e.querySelector('.timeline-ruler'),e.querySelector('.arrangement-section'),e.querySelector('.lane-background')].map(n=>getComputedStyle(n).touchAction);
     return {height:e.clientHeight,width:e.clientWidth,overflow,clipped,css,top:Math.round(e.getBoundingClientRect().top),innerWidth};
   });
   assert.deepEqual(layout.overflow,[],JSON.stringify({width,height,layout}));
   assert.deepEqual(layout.clipped,[],JSON.stringify({width,height,layout}));
   assert.ok(layout.css.every(s=>s!=='none'),JSON.stringify(layout.css));
   assert.ok(layout.height>=140&&layout.width>260,JSON.stringify(layout));
   console.log(kind,width,height,layout.width,layout.height,'CSS',layout.css[0]);
   // Scroll to the bottom right and verify both sticky edges.
   await view.evaluate(v=>v.scrollTo(v.scrollWidth,v.scrollHeight));await p.waitForTimeout(140);
   const edge=await view.evaluate(v=>{
     const r=v.getBoundingClientRect(),names=v.querySelectorAll('.arrangement-track-name');
     return {x:v.scrollLeft,y:v.scrollTop,label:names[names.length-1].getBoundingClientRect().left-r.left,
        ruler:v.querySelector('.timeline-ruler').getBoundingClientRect().top-r.top};
   });
   assert.ok(edge.x>400&&edge.y>100&&Math.abs(edge.label)<2&&Math.abs(edge.ruler)<2,JSON.stringify(edge));
   await reset();
   if(cdp&&[390,844,568].includes(width)){
     const a=await geom();
     await swipe(a.sx+70,a.sy,-130,0);
     const x=await geom();
     assert.ok(x.left>50&&!x.selected&&!x.loop&&x.follow==='false'&&Math.abs(x.marker)<1,JSON.stringify(x));
     await reset();
     await swipe(a.sx,a.sy,0,-68);
     const y=await geom();
     assert.ok(y.top>20&&!y.selected&&!y.loop&&y.follow==='true',JSON.stringify(y));
     await reset();
     await swipe(a.x+Math.min(a.w-22,355),a.sy,-100,0);
     const gap=await geom();
     assert.ok(gap.left>30&&Math.abs(gap.marker)<1&&!gap.loop,JSON.stringify(gap));
     await reset();
     await swipe(a.x+246,a.y+13,-150,0);
     const ruler=await geom();
     assert.ok(ruler.left>40&&!ruler.loop&&Math.abs(ruler.marker)<1,JSON.stringify(ruler));
     await reset();
     console.log(kind,'PASS user swipes',width,'section X/Y',x.left,y.top,'empty lane',gap.left,'ruler',ruler.left);
   }
  }
  assert.equal(await p.evaluate(k=>localStorage.getItem(k),key),original);
  let a=await geom();
  await p.touchscreen.tap(a.sx,a.sy);await p.waitForTimeout(180);
  assert.ok((await geom()).selected,'Tap selects a section');
  await p.touchscreen.tap(a.x+135,a.y+14);await p.waitForTimeout(250);
  const sought=await geom();
  assert.ok(Math.abs(sought.marker-135)<3&&!sought.loop,JSON.stringify(sought));
  await p.setViewportSize({width:844,height:390});await p.waitForTimeout(300);
  const turned=await geom();assert.ok(turned.selected&&Math.abs(turned.marker-sought.marker)<1,JSON.stringify(turned));
  assert.equal(await p.locator('#seek-position').count(),0);
  await button('Actions').tap();
  await p.locator('.section-action-options').waitFor();
  await p.locator('#seek-position').waitFor();
  await button('Close actions').tap();
  await p.locator('#seek-position').waitFor({state:'detached'});
  if(cdp){
    await button('Drag sections and clips').tap();
    a=await geom();
    await swipe(a.sx,a.sy,72,0);
    const after=await geom();
    assert.ok(after.sx-a.sx>45&&after.left===a.left,JSON.stringify({after,a}));
    await button('Undo').tap();await p.waitForTimeout(250);
    assert.ok(Math.abs((await geom()).sx-a.sx)<1);
    await swipe(a.x+65,a.y+13,135,0);
    assert.ok((await geom()).loop,'Drag allows drawing a loop');
    await p.setViewportSize({width:390,height:844});await p.waitForTimeout(300);
    assert.ok((await geom()).loop,'Loop survives portrait return');
    console.log(kind,'PASS explicit Drag, Undo, loop, rotation');
  }
  if(cdp){
    await button('Drag sections and clips').tap();
    await button('Enable audio and play').tap();
    await button('Pause').waitFor();
    await p.setViewportSize({width:844,height:390});
    await p.waitForTimeout(330);
    assert.ok(await button('Pause').isVisible(),'Playback continues during rotation');
    assert.ok((await geom()).loop,'Loop survives playback and rotation');
    await view.evaluate(v=>v.scrollTo(0,0));await p.waitForTimeout(120);
    const start=await geom();
    await swipe(start.sx+70,start.sy,-130,0);
    const playing=await geom();
    assert.ok(playing.left>50 && playing.follow==='false' && playing.loop,JSON.stringify(playing));
    await p.waitForTimeout(240);
    assert.ok((await geom()).left>50,'Playback does not snap back after a swipe');
    await button('Pause').tap();
    console.log(kind,'PASS swipe and rotate during loop playback');
  }
  assert.deepEqual(errors,[]);
  console.log(kind,'PASS taps, selection, seek, actions, bounds, saved project unchanged after panning');
 }finally{await b.close();}
}
(async()=>{
 const {serveFile,testPolicy}=await import('../scripts/serve-local.mjs');
 const server=http.createServer((req,res)=>serveFile(req,res,root,testPolicy));
 await new Promise(done=>server.listen(0,'127.0.0.1',done));
 try{for(const kind of (process.argv[3]||'chromium,webkit').split(','))await run(kind,'http://127.0.0.1:'+server.address().port+'/');}
 finally{server.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
