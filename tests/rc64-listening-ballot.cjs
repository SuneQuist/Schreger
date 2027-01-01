const {chromium,webkit}=require('playwright-core');
const path=require('node:path');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const {pathToFileURL}=require('node:url');
(async()=>{
 const root=path.resolve(process.argv[2]||'Listening');
 for(const [name,driver] of [['chromium',chromium],['webkit',webkit]]){
  const browser=await driver.launch(name==='chromium'?{executablePath:process.env.CHROMIUM_PATH}:{});
  try{
   const p=await browser.newPage({viewport:{width:375,height:720},acceptDownloads:true});
   const errors=[];p.on('pageerror',e=>errors.push(e.message));
   await p.goto(pathToFileURL(path.join(root,'Compare.html')).href);
   p.setDefaultTimeout(7500);
   assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
   assert.ok(await p.locator('.vote').first().isDisabled());
   await p.locator('#a').click();
   await p.waitForFunction(()=>+document.getElementById('seek').value>.16);
   await p.locator('#band').click();
   await p.waitForFunction(()=>+document.getElementById('seek').value>=2);
   await p.locator('#b').click();
   await p.waitForFunction(()=>+document.getElementById('seek').value>2.05);
   await p.locator('#pause').click();
   const pos=await p.locator('#seek').inputValue();
   await p.waitForTimeout(100);
   assert.equal(await p.locator('#seek').inputValue(),pos);
   await p.locator('button[data-choice="2"]').click();
   assert.match(await p.locator('#reveal').textContent(),/Reconstructed/);
   await p.locator('#pairs').selectOption('1');await p.locator('#bank').selectOption('MuseScore');
   await p.locator('#restart').click();
   await p.waitForFunction(()=>+document.getElementById('seek').value>.1);
   await p.locator('#b').click();
   await p.locator('button[data-choice="3"]').click();
   assert.match(await p.locator('#reveal').textContent(),/Balanced/);
   const [result]=await Promise.all([p.waitForEvent('download'),p.locator('#save').click()]);
   const votes=await fs.readFile(await result.path(),'utf8');
   assert.match(votes,/GeneralUser,Phrase dynamics/);assert.match(votes,/MuseScore,Ensemble balance/);
   assert.equal(await p.locator('#err').textContent(),'');
   assert.deepEqual(errors,[]);
   console.log(name,browser.version(),'PASS 375px layout · local playback · seek · pause · switch · reveal after both · CSV of two simulated votes');
  }finally{await browser.close();}
 }
})().catch(err=>{console.error(err);process.exitCode=1;});
