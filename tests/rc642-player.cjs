// Verify the self-contained comparison player after extracting its folder.
const {chromium,webkit}=require('playwright-core');
const {pathToFileURL}=require('node:url');
const assert=require('node:assert/strict');
(async()=>{
 for(const type of [chromium,webkit]){
  const browser=await type.launch(type===chromium?{executablePath:process.env.CHROMIUM_PATH}:{});
  try{
   const p=await browser.newPage({viewport:{width:320,height:568}});
   p.setDefaultTimeout(7500);
   const errors=[];p.on('pageerror',err=>errors.push(err.message));
   await p.goto(pathToFileURL(process.argv[2]).href);
   for(const width of [320,568,1366]){
    await p.setViewportSize({width,height:width===568?320:640});
    assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'layout overflow '+width);
   }
   for(const [part,n] of Object.entries({Violin:11,Flute:8,Brass:11,Bass:16,Guitar:19,Piano:21})){
    await p.selectOption('#part',part);
    assert.equal(await p.locator('#roll span').count(),n);
    await p.click('#play');
    await p.waitForFunction(()=>Number(document.querySelector('#seek').value)>.1);
    for(let i=0;i<5;i++){
      await p.evaluate(()=>{const seek=document.querySelector('#seek');seek.value='2.07';seek.dispatchEvent(new Event('input'))});
      await p.waitForFunction(()=>document.querySelector('#notes b')!==null);
      await p.locator('#takes button').nth(i).click();
      await p.waitForFunction(()=>document.querySelector('#play').textContent==='Pause'&&Number(document.querySelector('#seek').value)>2.01);
      assert((await p.locator('#project').getAttribute('href')).includes(part+'-0'+(i+1)));
      assert.equal(await p.locator('#error').textContent(),'');
      const position=Number(await p.locator('#seek').inputValue());
      assert(position>2&&position<4.2,part+' lost playhead at '+position);
    }
    await p.click('#play');await p.waitForFunction(()=>document.querySelector('#play').textContent==='Play');
    console.log('PASS',type.name(),part,'offline WAVs, switch, seek, pause and note display');
   }
   assert.deepEqual(errors,[]);
  }finally{await browser.close();}
 }
})().catch(err=>{console.error(err);process.exitCode=1;});
