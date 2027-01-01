// Run node tests/controller-player.cjs path/to/Controller-audio/Compare.html
const {chromium,webkit}=require('playwright-core');
const {pathToFileURL}=require('node:url');
const assert=require('node:assert/strict');
(async()=>{
 for(const type of [chromium,webkit]){
  const browser=await type.launch(type===chromium?{executablePath:process.env.CHROMIUM_PATH}:{});
  try{
   const p=await browser.newPage({viewport:{width:320,height:568}});
   const errors=[];p.on('pageerror',err=>errors.push(err.message));
   await p.goto(pathToFileURL(process.argv[2]).href);
   assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
   for(const bank of ['GeneralUser','MuseScore'])for(const kind of ['setup','moving']){
    await p.selectOption('#bank',bank);await p.selectOption('#fixture',kind);
    assert.equal(await p.locator('#bars rect').count(),126);
    for(const id of ['a','b']){
     await p.click('#'+id);await p.locator('#'+id+'[aria-pressed=true]').waitFor();
     await p.waitForFunction(()=>Number(document.querySelector('#seek').value)>.1);
     if(id==='a')await p.locator('#seek').fill('6');
     else assert(await p.locator('#seek').inputValue()>=5.9);
    }
    await p.click('#pause');await p.locator('#b[aria-pressed=false]').waitFor();
    console.log('PASS',type.name(),bank,kind,'file playback, switch, seek, pause, chart and mobile width');
   }
   assert.deepEqual(errors,[]);
  }finally{await browser.close();}
 }
})().catch(err=>{console.error(err);process.exitCode=1;});
