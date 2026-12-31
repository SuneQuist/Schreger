// From the project root, node tests/reference-grid-browser.cjs <RC52 study folder>
// Requires playwright-core and CHROMIUM_PATH. Run against Vite with temporary
// measurement probes. Use the actual UI, renderer, profile worker and Deep.
// Limit the bank to the current patch and cap at one optimization trial.
// This is a target/mask audit, never evidence about winning parameters.
const fs=require('node:fs'),path=require('node:path');
const assert=require('node:assert/strict');
const {chromium}=require('playwright-core');
const study=path.resolve(process.argv[2]);
const key='music-studio-v1-project';
const project=fs.readFileSync(path.join(study,'Projects/C-Funk.music.json'),'utf8');
const note=JSON.parse(project).tracks[0].notes.find(n=>n.key===43&&n.start===8645);
assert(note);
const out=path.join(study,'Rates','browser.json');
const rows=process.argv.includes('--resume')?JSON.parse(fs.readFileSync(out,'utf8')):[];
const probe={name:'observe-reference-grid',enforce:'pre',transform(code,id){
  const at=(anchor,replacement)=>{
    assert(code.includes(anchor),anchor);
    code=code.replace(anchor,replacement);
  };
  if(id.endsWith('/components/ReferencePanel.svelte')){
    at('function report(e:unknown,job:AbortController){','function report(e:unknown,job:AbortController){window.gridError=String(e);');
    at('const result=jointSearch',`
      options.maxTrials=1;
      window.gridRefs=[target.clip,...examples.map(t=>t.reference)];
      window.grid={mode,joint:jointSearch,details,native:file.sampleRate,
        display:target.frames[0].centroid,rates:window.gridRefs.map(t=>t.rate),
        reused:target===readRef(),screen:[],scores:[]};
      const result=jointSearch`);
    // Stop after the result, before automatic song-context review.
    at('reviewMatch(result);',`
      window.grid.done=result.trials;
      stop();
      return;
      reviewMatch(result);`);
    at('node.buffer=buffer;\n    node.connect(ctx.destination);',`
      window.playRate=buffer.sampleRate;
      node.buffer=buffer;
      node.connect(ctx.destination);`);
  }else if(id.endsWith('/audio/preset-search.ts')){
    at('const primary=targets[0];',`
      window.grid.screen=targets.map(t=>window.gridRefs.indexOf(t.reference));
      const primary=targets[0];`);
    at('const bank=bankSubset(full,track,scope);',`
      const bank=bankSubset(full,track,scope);
      bank.presets=bank.presets.filter(p=>patchId(p)===patchId(track.instrument));`);
  }else if(id.endsWith('/audio/match-reference.ts')){
    at('const origin=measure(anchor);',`
      const origin=measure(anchor);
      if(window.grid && origin.target){
        const f=origin.target[0];
        window.grid.scores.push({ref:window.gridRefs.indexOf(reference),rate:reference.rate,
          engine:anchor.rate,centroid:f.centroidHz,above1:100*f.shares.slice(4).reduce((a,b)=>a+b),
          above5:100*f.shares.slice(6).reduce((a,b)=>a+b),onsetMs:f.onsetMs,
          active:Object.keys(origin.weights).filter(k=>origin.weights[k]),
          onsets:origin.motion?.onsets.length,check:!!example.validation});
      }`);
  }else return;
  return {code,map:null};
}};
(async()=>{
  const {createServer}=await import('vite');
  const vite=await createServer({plugins:[probe],server:{host:'127.0.0.1',port:5267,hmr:false,fs:{allow:[process.cwd(),fs.realpathSync('node_modules')]}}});
  await vite.listen();
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,
    args:['--autoplay-policy=no-user-gesture-required']});
  let page;
  const errors=[];
  try {
    for(const rate of [48000,44100])for(const input of [44100,48000]){
      page=await browser.newPage({viewport:{width:1850,height:1060},serviceWorkers:'block'});
      page.on('pageerror',e=>{errors.push(String(e));console.error(e.message.slice(0,200));});
      page.setDefaultTimeout(75000);
      page.setDefaultNavigationTimeout(180000);
      const app=page.locator('dialog.soundboard');
      const ref=app.locator('[aria-label="Reference comparison"]');
      const button=name=>app.getByRole('button',{name,exact:true});
      const select=name=>ref.getByRole('combobox',{name,exact:true});
      const checkbox=name=>ref.getByRole('checkbox',{name,exact:true});
      await page.addInitScript(({key,project,rate})=>{
        localStorage.setItem(key,project);
        window.AudioContext=class extends window.AudioContext{
          constructor(opts){super({...opts,sampleRate:rate});}
        };
      },{key,project,rate});
      await page.goto(vite.resolvedUrls.local[0]);
      await page.locator('[title="Ctrl+Right"]').waitFor();
      if(!await page.locator('.instrument-soundboard').isVisible())await page.keyboard.press('Control+ArrowRight');
      await page.locator('.grid-notes rect').filter({hasText:/G2 · Auto/}).first().click();
      await page.locator('.instrument-soundboard').click();
      if(await button('Advanced').getAttribute('aria-expanded')==='false')await button('Advanced').click();
      await button('Reference').click();
      if(await button('Enable audio').isVisible())await button('Enable audio').click();
      await button('Audition note').waitFor();
      const clip=path.join(study,input===48000?'Regression/01-Reference.wav':'Rates/Reference-44100.wav');
      await ref.locator('[aria-label="Reference recording"]').setInputFiles(clip);
      await button('Play A').click();
      await page.waitForFunction(()=>window.playRate);
      assert.equal(await page.evaluate(()=>window.playRate),input);
      await select('Matching depth').selectOption('deep');
      await select('Apply changes to').selectOption('instrument');
      const set=ref.locator('[data-match-set]');
      await set.locator('summary').click();
      await select('Source note').selectOption(note.id);
      for(const check of [false,true]){
        if(check)await select('Role').selectOption('check');
        await set.locator('input[type=file]').setInputFiles(clip);
        await set.locator('.take').nth(+check).waitFor();
      }
      await set.locator('summary').click();
      for(const mode of ['notes','pitch']){
        await select('Compare with').selectOption(mode);
        if(mode==='pitch'){
          await select('Pitch').selectOption('43');
          const velocity=ref.getByRole('spinbutton',{name:'Velocity',exact:true});
          await velocity.fill('98');await velocity.press('Tab');
        }
        for(const joint of [false,true]){
          if(rows.some(r=>r.mode===mode && r.joint===joint && r.native===input && r.rates[0]===rate))continue;
          const presets=checkbox('Search SoundFont presets with Deep');
          if(!await presets.isVisible())await ref.locator('[data-match-options] > summary').click();
          await presets.setChecked(joint);
          await page.evaluate(()=>{window.grid=null;window.gridError=null;});
          console.log('Start',input,rate,mode,joint);
          await button('Match reference').click();
          await page.waitForFunction(()=>window.grid?.done!==undefined||window.gridError,null,{timeout:300000});
          assert.equal(await page.evaluate(()=>window.gridError),null);
          const row=await page.evaluate(()=>window.grid);
          assert.equal(row.done,1);
          assert.equal(row.native,input);
          assert.equal(row.mode,mode);
          assert.equal(row.joint,joint);
          assert(row.reused);
          assert.deepEqual(row.rates,[rate,rate,rate]);
          assert.deepEqual(row.screen,joint?[0,1]:[]);
          assert.deepEqual([...new Set(row.scores.map(s=>s.ref))],[0,1,2]);
          assert(row.scores.at(-1).check);
          assert.equal(row.details.key,43);
          if(mode==='notes')assert.equal(row.details.technique,'Pop');
          for(const s of row.scores){
            assert.equal(s.rate,rate);
            assert.equal(s.engine,rate);
            assert(Math.abs(s.centroid-1118.21)<1,String(s.centroid));
            assert(Math.abs(s.above1-22.44)<.04);
            assert(Math.abs(s.above5-6.56)<.04);
            assert.equal(s.onsets,3);
            for(const k of ['contactWave','lowPhase','phaseEvolution'])assert(s.active.includes(k));
            assert(Math.abs(s.centroid-row.display)<.05);
          }
          rows.push(row);
          fs.writeFileSync(out,JSON.stringify(rows,null,2)+'\n');
          console.log('Pass',rows.length,row.scores[0].centroid);
        }
      }
      await page.close();
    }
    assert.deepEqual(errors,[]);
    assert.equal(rows.length,16);
    for(const row of rows)for(const s of row.scores){
      // A test note and a selected Pop can have different upper partial
      // evidence. Compare like gestures and the same take at each rate.
      const native=rows.find(r=>r.mode===row.mode && r.rates[0]===s.engine && r.native===s.engine);
      assert.deepEqual(s.active,native.scores.find(t=>t.ref===s.ref).active);
    }
    console.log('All 16 UI cases passed.');
  }catch(e){
    if(page&&!page.isClosed()){
      console.error(await page.evaluate(()=>[document.querySelector('[aria-label="Reference comparison"]')?.innerText.slice(-700),JSON.stringify(window.grid)?.slice(0,500)]).catch(()=>null));
    }
    throw e;
  }finally{await browser.close();await vite.close();}
})().catch(err=>{console.error(err);process.exit(1);});
