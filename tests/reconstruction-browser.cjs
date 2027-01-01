// Run node tests/reconstruction-browser.cjs dist chromium,webkit
const {openAdvanced,humanizeDialog}=require('./humanize-launcher.cjs');
const assert=require('node:assert/strict'),http=require('node:http'),path=require('node:path');
const pw=require('playwright-core');
async function exercise(kind,url){
 const b=await pw[kind].launch(kind==='chromium'?{executablePath:process.env.CHROMIUM_PATH}:{});
 const p=await b.newPage({viewport:{width:1440,height:910},serviceWorkers:'block'});
 p.setDefaultTimeout(60000);
 const errors=[];
 p.on('pageerror',e=>{errors.push(e.message);console.error(e.message);});
 p.on('dialog',d=>d.accept());
 const click=(name,root=p)=>root.getByRole('button',{name,exact:true}).first().click();
 const saved=async active=>{await p.waitForFunction(a=>JSON.parse(localStorage.getItem('music-studio-v1-project'))?.tracks[0].notes.some(n=>!!n.rebuilt)===a,active);
   return p.evaluate(()=>JSON.parse(localStorage.getItem('music-studio-v1-project')).tracks[0]);};
 const dialog=p.locator('dialog[aria-labelledby="review-title"]'), review=async()=>dialog.locator('.totals strong').waitFor();
 const open=async()=>{await openAdvanced(p,'Reevaluate performance');await review();};
 try{
  await p.goto(url);await click('Import');
  await p.locator('dialog[open] input[type=file]').first().setInputFiles(path.join(__dirname,'fixtures/RC64-Seven.mid'));
  const opt=p.getByRole('checkbox',{name:'Humanize after import',exact:true});
  await opt.waitFor();assert.equal(await opt.isChecked(),false);await opt.check();
  await p.locator('input[name=import-mode][value=new]').check();
  await click('Open composition');
  const panel=humanizeDialog(p);
  await panel.waitFor();
  assert.equal(await panel.getByLabel('Scope',{exact:true}).inputValue(),'Imported notes');
  await panel.getByText('7 notes would change',{exact:true}).waitFor({timeout:120000});
  await open();
  const scope=dialog.locator('.tools select');
  assert.equal(await scope.inputValue(),'Imported notes');
  assert.equal(await dialog.locator('.pair').count(),7);
  console.log(kind,b.version(),await dialog.locator('.totals').innerText());
  await dialog.locator('summary').first().click();
  for(const name of ['Timing','Note length'])assert.equal(await dialog.getByLabel(name,{exact:true}).isChecked(),false);
  await click('Expressive',dialog);await review();await click('Natural',dialog);await review();
  if(process.env.MEASURE_PRESETS){
    if(await dialog.getByRole('button',{name:'Measure presets'}).isEnabled())await click('Measure presets',dialog);await dialog.locator('.measurement').getByText(/1 of 1 measured/).waitFor({timeout:90000});await review();
  }
  for(const [width,height] of [[320,568],[568,320],[390,844],[844,390],[1440,910]]){
   await p.setViewportSize({width,height});await p.waitForTimeout(140);
   const sizes=await dialog.evaluate(e=>{const s=e.querySelector('.scroll');return [s.scrollWidth-s.clientWidth,e.querySelector('footer').getBoundingClientRect().bottom,s.clientHeight,e.getBoundingClientRect().width];});
   console.log(width,height,sizes);assert(sizes[0]<=2&&sizes[1]<=height&&sizes[2]>50&&sizes[3]<=width);
   if(process.env.SHOTS)await p.screenshot({path:path.resolve(process.env.SHOTS,kind+'-'+width+'.png')});
  }
  await click('Preview',dialog);await dialog.getByRole('button',{name:/Stop preview|Replay/}).or(dialog.locator('[role=alert]')).first().waitFor({timeout:80000});
  assert.equal(await dialog.locator('[role=alert]').count(),0);await click('Original',dialog);await click('Reevaluated',dialog);await click('Apply',dialog);
  const a=await saved(true);assert.deepEqual(a.notes.map(n=>n.rebuilt.velocity),Array(7).fill(126));
  console.log('Applied directly',a.notes.map(d=>d.velocity));assert(!a.reconstruction&&a.notes.every(n=>n.velocity!==126));
  await click('Undo');const original=await saved(false);await click('Redo');await saved(true);
  await p.reload();await p.locator('[title="Ctrl+Right"]').click();await open();await scope.selectOption('Instrument');await review();
  await click('Discard',dialog);assert.deepEqual((await saved(true)).notes,a.notes);
  await open();await click('Expressive',dialog);await review();await click('Apply',dialog);
  await p.waitForFunction(old=>JSON.stringify(JSON.parse(localStorage.getItem('music-studio-v1-project')).tracks[0].notes)!==old,JSON.stringify(a.notes));
  const stronger=await saved(true);assert(stronger.notes.every(n=>!n.rebuilt.edited&&n.rebuilt.velocity===126));
  await open();await click('Restore original',dialog);assert.deepEqual((await saved(false)).notes,original.notes);
  await open();await click('Apply',dialog);assert.deepEqual((await saved(true)).notes,a.notes);
  await click('Undo');assert.deepEqual((await saved(false)).notes,original.notes);
  assert.deepEqual(errors,[]);console.log('PASS',kind,'import, worker, options, rotation, A/B, direct Apply, history, reload, discard, changed style, restore, reapply');
 }catch(e){console.error(errors,await p.locator('body').innerText().then(s=>s.slice(-860)));throw e;}
 finally{await b.close();}
}
(async()=>{
 const {serveFile,testPolicy}=await import('../scripts/serve-local.mjs');
 const server=http.createServer((req,res)=>serveFile(req,res,path.resolve(process.argv[2]||'dist'),testPolicy));
 await new Promise(done=>server.listen(0,'127.0.0.1',done));
 try{for(const kind of (process.argv[3]||'chromium,webkit').split(','))await exercise(kind,'http://127.0.0.1:'+server.address().port+'/');}
 finally{server.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
