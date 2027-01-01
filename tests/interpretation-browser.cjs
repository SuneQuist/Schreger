// Run from the built application root with the Study path and CHROMIUM_PATH.
const {openAdvanced}=require('./humanize-launcher.cjs');
const {chromium}=require('playwright-core');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const dir=path.resolve(process.argv[2]),key='music-studio-v1-project';
const seed=JSON.parse(fs.readFileSync(path.join(dir,'Lab/Projects/GU-bass-RC62.music.json')));
const server=spawn(process.execPath,['scripts/serve-local.mjs'],{env:{...process.env,PORT:'0'}});
server.stderr.pipe(process.stderr);
const base=new Promise((ok,fail)=>{server.stdout.once('data',s=>ok(s.toString().match(/http:\/\/[^ ]+/)[0]));server.on('error',fail);});
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,timeout:140000,args:['--disable-gpu','--autoplay-policy=no-user-gesture-required']});
 let p;try{
 const ctx=await browser.newContext({viewport:{width:1540,height:910}});
 p=await ctx.newPage();p.setDefaultTimeout(105000);
 const faults=[];p.on('pageerror',e=>{faults.push(e.message);console.error(e.message)});
 const url=await base;
 await p.addInitScript(()=>{window.AudioContext=class extends window.AudioContext{constructor(o){super({...o,sampleRate:48000})}};});
 const by=(name,root=p)=>root.getByRole('button',{name,exact:true});
 const state=()=>p.evaluate(key=>JSON.parse(localStorage.getItem(key)),key);
 const wait=async flag=>p.waitForFunction(({key,flag})=>{
  const t=JSON.parse(localStorage.getItem(key))?.tracks?.[0],i=t?.intelligence;
  return flag==='profile'?!!i?.profile:flag==='original'?i?.enabled===false:
   flag==='new'?i?.mode==='natural':flag==='auto'?!i?.decisions?.length:i?.decisions?.[0]?.choice===flag;
 },{key,flag});
 const open=()=>p.locator('[title="Ctrl+Right"]').click();
 const panel=p.locator('dialog.interpret');
 const interpret=async mode=>{
    await openAdvanced(p,'Interpretation · '+mode);
 };
 const click=name=>by(name,panel).click();
 const report=a=>console.log('PASS',a);
 await p.goto(url,{timeout:130000});await wait('new');await wait('profile');
 const fresh=(await state()).tracks[0];
 report('New composition selected Natural and profiled before Enable audio · '+fresh.intelligence.profile.summary);
 await p.evaluate(()=>navigator.serviceWorker.ready.then(r=>!!r.active));
 await p.evaluate(({key,seed})=>localStorage.setItem(key,JSON.stringify(seed)),{key,seed});
 await p.reload({timeout:130000});await open();await interpret('Original');
 assert.equal((await state()).tracks[0].intelligence,undefined);
 await click('Natural');await wait('profile');const a=(await state()).tracks[0];
 assert.equal(a.intelligence.profile.family,'bass');assert.deepEqual(a.notes,seed.tracks[0].notes);
 await click('Expressive');await click('Keep');await wait('keep');
 await click('As written');await wait('written');await click('Follow phrase');await wait('auto');
 await click('Keep');await wait('keep');await click('Original');await wait('original');
 assert.equal((await state()).tracks[0].intelligence.decisions[0].choice,'keep');
 await click('Natural');await wait('new');
 await click('Hear note');await p.locator('.transport-play').waitFor();
 const dims=await panel.evaluate(e=>[e.scrollWidth,e.clientWidth]);
 assert(dims[0]<=dims[1]+1);report('Legacy opt-in, preset, keep, reject, follow, bypass, restore, live audition');
 await p.screenshot({path:path.join(dir,'Verification/Interpretation.png')});
 await click('Done');await by('Play').click();await by('Pause').waitFor();await by('Pause').click();
 const t=(await state()).tracks[0];assert.deepEqual(t.notes,seed.tracks[0].notes);
 await ctx.setOffline(true);await p.reload({timeout:130000});await open();await interpret('Natural');
 await wait('keep');const restored=(await state()).tracks[0];
 assert.deepEqual(restored.notes,t.notes);assert.deepEqual(restored.intelligence,t.intelligence);
 await click('Hear note');await p.locator('.transport-play').waitFor();
 report('Playback, offline re-open, profile and accepted decisions, fresh AudioContext while offline');
 await p.setViewportSize({width:1065,height:562});
 await p.waitForTimeout(600);
 if(!await panel.isVisible())await interpret('Natural');
 for(const width of [1065,1440]){
   await p.setViewportSize({width,height:562});await p.waitForTimeout(250);
   const fit=await panel.evaluate(d=>{const box=d.getBoundingClientRect();return d.scrollWidth<=d.clientWidth+1&&box.top>=0&&box.bottom<=innerHeight+1;});
   assert(fit,'dialog overflow '+width);
 }
 await click('Done');await p.setViewportSize({width:1540,height:910});
 report('Compact-height header/footer accessible.');
 const modal=p.locator('dialog.score-import-dialog');
 p.on('dialog',d=>d.accept());
 for(const file of ['GlassHarbour.mid','GlassHarbour.musicxml']){
   await by('Import').click();
   await modal.locator('input[type=file]').setInputFiles(path.join(dir,'Performance',file));
   await by('Restore Schreger project',modal).waitFor();
   if(file.endsWith('mid')){
     await modal.locator('input[value=new]').check();
     await by('Open composition',modal).click();
   }else await by('Restore Schreger project',modal).click();
   await modal.waitFor({state:'hidden'});
   await p.waitForFunction(({key,xml})=>{
     const x=JSON.parse(localStorage.getItem(key));
     return x.tracks.length===9&&x.tracks.every(t=>t.intelligence?.mode==='natural')&&
       (!xml||x.tracks.every(t=>t.intelligence?.profile));
   },{key,xml:file.endsWith('musicxml')});
   const x=await state();
   assert.equal(x.tracks.reduce((c,t)=>c+t.notes.length,0),256);
   if(file.endsWith('musicxml')){
     const source=JSON.parse(fs.readFileSync(path.join(dir,'Performance/GlassHarbour-Natural.music.json')));
     assert.deepEqual(x.tracks.map(t=>t.notes),source.tracks.map(t=>t.notes));
   }
   report('Offline '+file+' · 9 Natural parts, 256 notes, '+(file.endsWith('mid')?'standard score':'restored embedded profiles and notes'));
 }
 assert.deepEqual(faults,[]);report('No browser exceptions.');
 }catch(e){if(p){console.error((await p.locator('body').innerText()).slice(0,1150));await p.screenshot({path:path.join(dir,'Verification/Failure.png')}).catch(()=>{});}throw e;}
 finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>server.kill());
