// Standalone browser integration checks. Run after installing playwright-core
// and setting CHROMIUM_PATH. Uses only the bundled GeneralUser file.
const path=require('node:path');
const assert=require('node:assert/strict');
const {chromium}=require('playwright-core');
(async()=>{
  const root=path.resolve(__dirname,'..'),{createServer}=await import('vite');
  const server=await createServer({root,configFile:false,cacheDir:'.vite-cache-test',logLevel:'error',server:{host:'127.0.0.1',port:0,hmr:false}});
  let browser;
  try{
    await server.listen();
    browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
    const page=await browser.newPage({serviceWorkers:'block'});
    const url=server.resolvedUrls.local[0];
    await page.route('**/*',r=>r.request().url().startsWith(url)?r.continue():r.abort());
    await page.goto(url+'package.json');
    await page.evaluate(async()=>{
      const {analyzeBank}=await import('/src/audio/preset-search.ts');
      const {calibration,profileKey}=await import('/src/audio/preset-profile.ts');
      const {clearProfiles,readProfiles,storeProfiles}=await import('/src/storage/preset-cache.ts');
      const {gm}=await import('/src/core/project.ts');
      const bank={id:'generaluser',name:'Built in',presets:[gm(33,'Finger Bass'),gm(34,'Pick Bass')],
        data:await(await fetch('/soundfonts/generaluser.sf2')).blob()};
      const signal=new AbortController().signal;
      window.getProbes=(key=43,refresh=false,id=bank.id)=>analyzeBank({...bank,id},calibration(key,96),signal,()=>{},refresh);
      window.testCache=async()=>{
        const now=Date.now();
        const key=profileKey('abc',bank.presets[0],calibration(43,96)[0]);
        await storeProfiles([{id:key,bank:'abc',value:{frames:[{}]},created:now}]);
        const corrupted=await readProfiles([key]);
        await storeProfiles(Array.from({length:6002},(_,i)=>({id:'s'+i,created:now+i+1,bank:'def',value:null})));
        const entries=await readProfiles(['s0','s1','s2','s6001']);
        const db=await new Promise(r=>{const c=indexedDB.open('schreger-preset-profiles');c.onsuccess=()=>r(c.result)});
        const count=await new Promise(r=>{const c=db.transaction('profiles').objectStore('profiles').count();c.onsuccess=()=>r(c.result)});
        db.close();
        await clearProfiles('def');
        const cleared=await readProfiles(['s2','s6001']);
        return {corrupt:corrupted.size,kept:[...entries.keys()],count,cleared:cleared.size};
      };
      window.clearBank=clearProfiles;
    });
    const results=await page.evaluate(()=>window.testCache());
    assert.deepEqual(results,{corrupt:0,kept:['s2','s6001'],count:6000,cleared:0});
    console.log('PASS  Reject malformed features, cap at 6,000 entries, evict oldest first and clear one library.');
    const first=await page.evaluate(()=>window.getProbes());
    const warm=await page.evaluate(()=>window.getProbes());
    assert.ok(first.stored&&first.rendered===6&&warm.cached===6&&!warm.rendered);
    assert.deepEqual(first.rows,warm.rows);
    const refresh=await page.evaluate(()=>window.getProbes(43,true));
    assert.deepEqual(refresh.rows,first.rows);
    assert.equal(refresh.rendered,6);
    const changed=await page.evaluate(()=>window.getProbes(44));
    assert.equal(changed.rendered,6);
    await assert.rejects(page.evaluate(()=>window.getProbes(43,false,'0'.repeat(64))),/contents changed/);
    await page.evaluate(()=>window.clearBank('generaluser'));
    assert.equal((await page.evaluate(()=>window.getProbes())).rendered,6);
    console.log('PASS  Cold, warm, forced refresh, new pitch, wrong content identity and per-bank deletion.');
    // Simulate denied storage in an analysis worker, leaving the renderer intact.
    await page.route('**/preset-worker.ts*',async route=>{
      const response=await route.fetch();
      const body="Object.defineProperty(self,'indexedDB',{get(){throw new Error('test denial')}});\n"+await response.text();
      await route.fulfill({response,body});
    });
    const denied=await page.evaluate(()=>window.getProbes());
    assert.ok(!denied.stored&&denied.rendered===6);
    assert.deepEqual(first.rows,denied.rows);
    console.log('PASS  With storage disabled the worker still measures the same profiles.');
  }finally{await browser?.close();await server.close()}
})().catch(err=>{console.error(err);process.exitCode=1;});
