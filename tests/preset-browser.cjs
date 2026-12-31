// Pass the app preview URL and the extracted RC45 study folder. Each run
// uses a clean Chromium context, including its own empty local database.
const {chromium}=require('playwright-core');
const fs=require('node:fs'),path=require('node:path');
const assert=require('node:assert/strict');
const [url,study]=process.argv.slice(2);
const project=fs.readFileSync(path.resolve(study,'Presets/Plain.music.json'),'utf8');
const clip=path.resolve(study,'Regression/01-Reference.wav');
const key='music-studio-v1-project';
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,args:['--autoplay-policy=no-user-gesture-required']});
 const page=await browser.newPage({viewport:{width:1450,height:960},serviceWorkers:'block'});
 try{
  page.setDefaultTimeout(90000);
  const errors=[];
  page.on('pageerror',e=>{errors.push(e.message);console.log(String(e))});
  await page.addInitScript(({key,project})=>{if(!localStorage.getItem(key))localStorage.setItem(key,project);},{key,project});
  await page.goto(url);
  const app=page.locator('dialog.soundboard');
  const button=name=>app.getByRole('button',{name,exact:true});
  const search=app.locator('details.finder');
  const results=app.locator('[aria-label="Preset matches"]');
  const track=()=>page.evaluate(k=>JSON.parse(localStorage.getItem(k)).tracks[0],key);
  const original=await track();
  const open=async()=>{
    await page.locator('[title="Ctrl+Right"]').waitFor();
    if(!await page.locator('.instrument-soundboard').isVisible())await page.keyboard.press('Control+ArrowRight');
    await page.locator('.instrument-soundboard').click();
    if(await button('Advanced').getAttribute('aria-expanded')==='false')await button('Advanced').click();
    await button('Reference').click();
    if(await button('Enable audio').isVisible())await button('Enable audio').click();
    await button('Audition note').waitFor();
    await app.locator('[aria-label="Reference recording"]').setInputFiles(clip);
    await search.locator('summary').first().click();
  };
  const ranking=async()=>{
    await button('Find best preset').click();
    await results.or(search.locator('[role="alert"]')).first().waitFor();
    if(!await results.isVisible())throw Error(await search.innerText());
    return results.locator('.choices button').allInnerTexts();
  };
  await open();
  await button('Find best preset').click();
  await button('Cancel search').click();
  assert.ok(!await results.isVisible());
  assert.deepEqual(await track(),original);
  const cold=await ranking();
  assert.ok(cold.length>1);
  console.log('Cold search',cold.join(' ').replaceAll('\n',' '));
  assert.match(await results.innerText(),/G2 · velocity 100/);
  if(process.env.PRESET_SCREEN)await search.screenshot({path:process.env.PRESET_SCREEN});
  await button('Hear preset').click();
  await button('Hear reference').click();
  assert.deepEqual(await track(),original);
  await page.reload();
  await open();
  const warm=await ranking();
  assert.deepEqual(cold,warm);
  assert.match(await results.innerText(),/cached probes · 0 new/);
  console.log('PASS  Cancel, detected pitch, audition without edits, reload, identical ranking and no new dry renders.');
  const candidate=warm.findIndex(text=>!text.includes('current'));
  await results.locator('.choices button').nth(candidate).click();
  const address=warm[candidate].match(/(\d+):(\d+):(\d+)/).slice(1).map(Number);
  await button('Use this sound').click();
  const waitPatch=(value)=>page.waitForFunction(({k,v})=>{
    const i=JSON.parse(localStorage.getItem(k)).tracks[0].instrument;
    return [i.bankMSB,i.bankLSB,i.program].join(':')===v.join(':');
  },{k:key,v:value});
  await waitPatch(address);
  assert.deepEqual((await track()).notes,original.notes);
  await button('Undo').click();
  await waitPatch([0,0,36]);
  await button('Redo').click();
  await waitPatch(address);
  await button('Close Soundboard').click();
  const lib=page.locator('details.library-panel:visible').first();
  await lib.locator('summary').first().click();
  const panel=lib.locator('details.profiles');
  await panel.locator('summary').click();
  const act=name=>panel.getByRole('button',{name,exact:true});
  await act('Analyze presets').click();
  await act('Cancel analysis').click();
  await act('Clear profiles').click();
  await panel.getByText(/measurements cleared/).waitFor();
  assert.equal(await page.evaluate(()=>new Promise((resolve,reject)=>{
    const req=indexedDB.open('schreger-preset-profiles');
    req.onsuccess=()=>{const c=req.result.transaction('profiles').objectStore('profiles').count();
      c.onsuccess=()=>{resolve(c.result);req.result.close()};c.onerror=()=>reject(c.error)};
  })),0);
  assert.deepEqual(errors,[]);
  console.log('PASS  Apply, notes retained, undo, redo, background job cancellation and cache clear.');
 }catch(error){
  if(process.env.PRESET_SCREEN)await page.screenshot({path:process.env.PRESET_SCREEN+'.failure.png'}).catch(()=>{});
  throw error;
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
