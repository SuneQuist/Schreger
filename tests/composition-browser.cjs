// Production app. Run node tests/composition-browser.cjs dist chromium,webkit
const {humanizeDialog,advancedTools}=require('./humanize-launcher.cjs');
const assert=require('node:assert/strict'),http=require('node:http'),path=require('node:path');
const pw=require('playwright-core');
const {controllerMidi}=require('./controller-fixture.cjs');
async function exercise(kind,url){
 const b=await pw[kind].launch(kind==='chromium'?{executablePath:process.env.CHROMIUM_PATH}:{});
 const p=await b.newPage({viewport:{width:1440,height:910},serviceWorkers:'block'});
 p.setDefaultTimeout(60000);
 const errors=[];
 p.on('pageerror',e=>{errors.push(e.message);console.error(e.message);});
 p.on('dialog',d=>d.accept());
 const click=(name,root=p)=>root.getByRole('button',{name,exact:true}).first().click();
 const saved=async active=>{
   await p.waitForFunction(a=>JSON.parse(localStorage.getItem('music-studio-v1-project'))?.tracks[0].notes.some(n=>!!n.rebuilt)===a,active);
   return p.evaluate(()=>JSON.parse(localStorage.getItem('music-studio-v1-project')).tracks[0]);
 };
 const panel=humanizeDialog(p),d=p.locator('dialog[aria-labelledby=review-title][open]');
 const ready=async n=>{await d.locator('.totals strong').waitFor();assert.equal(await d.locator('.totals strong').innerText(),n+' notes would change');};
 const open=async()=>{const tools=await advancedTools(p);
   for(const name of ['Reevaluate performance','Compare SoundFonts','Automatic SoundFont Enhancement','Balance arrangement'])
     assert.equal(await tools.getByRole('button',{name,exact:true}).count(),1);
   assert.equal(await tools.getByRole('button',{name:/^Interpretation · /}).count(),1);
 };
 const review=async()=>{await click('Reevaluate performance',panel);await d.waitFor();assert(!await panel.isVisible());};
 const shot=async label=>{if(process.env.SHOTS)await p.screenshot({path:path.resolve(process.env.SHOTS,kind+'-'+label+'.png')});};
 const check=async label=>{
   await p.waitForTimeout(200);
   await panel.locator('.composition-tools .tools button').first().scrollIntoViewIfNeeded();
   const fit=await panel.evaluate(e=>{
     const list=e.querySelector('.composition-tools .tools'),box=e.getBoundingClientRect();
     return [e.scrollWidth-e.clientWidth,list.scrollWidth-list.clientWidth,box.bottom-innerHeight,box.top,list.clientHeight];});
   assert(fit[0]<=1&&fit[1]<=1&&fit[2]<=1&&fit[3]>=0&&fit[4]>60);
   const distance=await panel.locator('.composition-tools .tool-status').evaluateAll(rows=>rows.map(r=>
     r.getBoundingClientRect().left-r.previousElementSibling.getBoundingClientRect().right));
   assert(distance.length===2&&distance.every(x=>x>=6&&x<=14));
   console.log(kind,label,'panel fit',fit,'label to status',distance);await shot(label);
 };
 async function importFixture(name){
   await click('Import');
   await p.locator('dialog[open] input[type=file]').first().setInputFiles({name:'Track1-'+name+'.mid',mimeType:'audio/midi',buffer:controllerMidi(name)});
   await p.getByRole('checkbox',{name:'Humanize after import',exact:true}).waitFor();
   await p.locator('input[name=import-mode][value=new]').check();
   await click('Open composition');
   await open();assert.equal(await panel.getByLabel('Scope',{exact:true}).inputValue(),'Selected notes');
   await panel.getByText('63 notes would change',{exact:true}).waitFor({timeout:120000});
 }
 try{
   console.log(kind,b.version());await p.goto(url);
   await importFixture('setup');await check('desktop');
   await p.keyboard.press('Escape');await panel.waitFor({state:'hidden'});
   await open();await click('Balance arrangement',panel);
   const balance=p.locator('dialog[aria-labelledby=balance-title][open]');
   await balance.waitFor();assert(!await panel.isVisible());await click('Close',balance);
   await open();await click('Compare SoundFonts',panel);
   const compare=p.locator('dialog[aria-labelledby=balance-title][open]');
   await compare.waitFor();assert(!await panel.isVisible());await click('Close',compare);
   await open();await click('Automatic SoundFont Enhancement',panel);
   await p.locator('dialog.enhance').waitFor();await click('Close enhancement');
   await open();await click('Interpretation · Natural',panel);
   await p.locator('dialog.interpret').waitFor();await click('Expressive');await click('Done');
   await open();await click('Interpretation · Expressive',panel);await click('Natural');await click('Done');
   await open();await review();await ready(63);
   const scope=d.locator('.tools select');
   assert.equal(await scope.inputValue(),'Selected notes');
   await d.locator('summary').first().click();
   await d.getByLabel('Strength').fill('82');
   await ready(63);
   if(process.env.MEASURE_PRESETS){
     if(await d.getByRole('button',{name:'Measure presets'}).isEnabled())await click('Measure presets',d);
     await d.locator('.measurement').getByText(/1 of 1 measured/).waitFor({timeout:120000});
     await ready(63);
   }
   assert(await d.getByLabel('Respect performance markings').isChecked());
   const heights=await d.locator('.pair i:nth-child(2)').evaluateAll(rows=>rows.map(i=>i.style.height));
   assert(heights.length===32&&new Set(heights).size>4);
   await shot('review');
   await click('Next',d);assert.equal(await d.locator('.pair').count(),31);
   await scope.selectOption('Instrument');await ready(63);
   await scope.selectOption('Selected notes');await ready(63);
   await click('Preview',d);await d.getByRole('button',{name:/Stop preview|Replay/}).or(d.locator('[role=alert]')).first().waitFor({timeout:120000});
   assert.equal(await d.locator('[role=alert]').count(),0);
   assert(!await d.getByText('The two excerpts sound identical.',{exact:false}).isVisible());
   await click('Original',d);await click('Reevaluated',d);await click('Apply',d);
   const a=await saved(true),vel=a.notes.map(row=>row.velocity);
   assert.equal(vel.length,63);assert(new Set(vel).size>4);assert(!a.reconstruction&&a.notes.every(n=>n.rebuilt.velocity===126));
   assert(a.automation.length>3);
   console.log('Setup',vel.length,'attacks',Math.min(...vel),Math.max(...vel),'distinct',new Set(vel).size,'automation',a.automation.length);
   await click('Undo');const original=await saved(false);assert.deepEqual(original.automation,a.automation);
   await click('Redo');await saved(true);
   await p.reload();await p.locator('[title="Ctrl+Right"]').click();await open();await review();await ready(63);
   await click('Restore original',d);assert.deepEqual((await saved(false)).notes,original.notes);
   await importFixture('moving');await review();await ready(63);
   const toggle=d.getByLabel('Shape velocities under controllers');
   assert(await toggle.isChecked());
   await toggle.uncheck();await ready(0);
   assert(await d.getByRole('button',{name:'Apply',exact:true}).isDisabled());
   await toggle.check();await ready(63);await shot('moving');
   await click('Apply',d);const moving=await saved(true);
   assert.equal(moving.automation.length,8);
   for(const row of moving.notes)assert(row.rebuilt.velocity===126&&row.velocity!==126&&!row.actions&&!row.contour&&!row.swell&&!row.noteColour);
   await p.setViewportSize({width:320,height:568});await p.waitForTimeout(350);
   await click('Settings');
   await p.locator('dialog.mobile-settings .settings-category').filter({hasText:'Instrument, notation'}).click();
   await open();await check('portrait');await p.setViewportSize({width:568,height:320});await check('landscape');
   await review();await ready(63);
   assert((await d.locator('footer').boundingBox()).y<320);
   await click('Discard',d);assert.deepEqual(errors,[]);
   console.log('PASS',kind,'five advanced tools, rotation, scoped review, profile',!!process.env.MEASURE_PRESETS,'A/B, apply, undo, redo, reload, restore, moving controllers');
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
