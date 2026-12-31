// Run against a Vite dev server. The instrumentation observes the actual
// preview and transport calls and passes them through to the real engine.
const {chromium}=require('playwright-core');
const assert=require('node:assert/strict');
const storage='music-studio-v1-project';
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,args:['--autoplay-policy=no-user-gesture-required']});
  try {
    const p=await browser.newPage({viewport:{width:1366,height:935},serviceWorkers:'block'});
    const errors=[];
    p.on('pageerror',e=>errors.push(e.message));
    p.setDefaultTimeout(45000);
    const url=process.argv[2]||'http://127.0.0.1:5173/';
    await p.goto(new URL('/package.json',url).href,{timeout:150000});
    await p.evaluate(async storage=>{
      const {createProject,makeNote,gm}=await import('/src/core/project.ts');
      const song=createProject(),t=song.tracks[0];
      song.bpm=120;
      t.instrument=gm(33,'Finger Bass');
      t.autoPerformance={enabled:true,style:'funk',variation:20,rhythm:true};
      t.notes=[0,120,240].map(tick=>makeNote(31,tick,120,100));
      t.notes.push(makeNote(36,7680,480,100));
      localStorage.setItem(storage,JSON.stringify(song));
    },storage);
    let engineUrl;
    p.on('request',req=>{
      if (new URL(req.url()).pathname==='/src/audio/engine.ts') engineUrl=req.url();
    });
    await p.goto(url,{timeout:240000});
    await p.locator('[title="Ctrl+Right"]').waitFor();
    await p.keyboard.press('Control+ArrowRight');
    const grid=p.locator('.grid-notes');
    await grid.waitFor();
    const row=p.locator('.grid-label-row[title="G2"]');
    await p.locator('.snap-control select').selectOption({label:'1/32'});
    await p.locator('.note-length select').selectOption({label:'1/8'});
    assert.ok(engineUrl,'Expected the Vite audio engine module');
    await p.evaluate(async url=>{
      const {AudioEngine}=await import(url);
      const {preview,play}=AudioEngine.prototype;
      window.calls=[];
      AudioEngine.prototype.preview=function(...args){
        window.calls.push(['preview',args[1],args[3]]);
        return preview.apply(this,args);
      };
      AudioEngine.prototype.play=function(...args){
        window.calls.push(['replay',...args[0].tracks[0].notes.map(n=>n.articulation)]);
        return play.apply(this,args);
      };
    },engineUrl);
    const trigger=p.getByRole('button',{name:'Auto Performance',exact:true});
    const box=p.getByRole('dialog',{name:'Auto Performance'});
    const button=name=>box.getByRole('button',{name});
    // The trigger stays disabled during the first SoundFont catalog load.
    await trigger.click({timeout:180000});
    await button('Enable audio and hear note').click();
    await box.getByRole('button',{name:'Hear note',exact:true}).waitFor({timeout:90000});
    await button('Done').click();
    const setup=await p.evaluate(()=>window.calls);
    assert.ok(setup.some(c=>c[0]==='preview'),'The enabled audio engine should preview the selected note');
    await p.evaluate(()=>{window.calls=[]});
    await row.evaluate(el=>el.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'}));
    await p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
    const calls=()=>p.evaluate(()=>window.calls);
    const read=()=>p.evaluate(storage=>JSON.parse(localStorage.getItem(storage)).tracks[0],storage);
    const assertWritten=async(gesture,kept)=>{
      await p.waitForFunction(({storage,gesture,kept})=>{
        const n=JSON.parse(localStorage.getItem(storage)).tracks[0].notes.find(n=>n.key===43);
        return n && n.articulation===gesture && !!n.autoKept===kept;
      },{storage,gesture,kept});
    };
    const bounds=await grid.boundingBox(),line=await row.boundingBox();
    // At 100 percent zoom the editor uses 60 px per quarter.
    const hit=await p.evaluate(([x,y])=>!!document.elementFromPoint(x,y)?.closest('.grid-notes'),
      [bounds.x+23,line.y+line.height/2]);
    assert.ok(hit,JSON.stringify({bounds,line}));
    await p.mouse.move(bounds.x+23,line.y+line.height/2);
    await p.mouse.down();
    assert.deepEqual(await calls(),[['preview',43,'pop']]);
    await p.mouse.up();
    const replay=p.getByRole('button',{name:'3 gestures changed · Replay 4 notes'});
    await replay.waitFor();
    assert.deepEqual(await calls(),[['preview',43,'pop']]);
    await assertWritten(undefined,false);
    const written=await read();
    await replay.click();
    await replay.waitFor();
    assert.deepEqual(await calls(),[['preview',43,'pop'],['replay','dead','dead','dead','pop']]);
    assert.deepEqual(await read(),written);
    console.log('PASS  immediate Pop, no automatic repeat, manual replay contains only the three ghosts and Pop');
    await trigger.click();
    await button(/Inspect G2 /).click();
    await button('Keep this gesture').click();
    await button('Done').click();
    await assertWritten('pop',true);
    await replay.waitFor({state:'hidden'});
    const initial=await grid.locator('rect title').allTextContents();
    assert.equal(initial.filter(x=>x.includes('Auto')&&x.includes('muted touch')).length,3,initial.join('/'));
    await p.keyboard.press('Control+z');
    await assertWritten(undefined,false);
    await p.keyboard.press('Control+Shift+z');
    await assertWritten('pop',true);
    const technique=p.getByRole('combobox',{name:'Selected notes articulation',exact:true});
    const selectReply=async()=>{
      if(await technique.isDisabled())await p.mouse.click(bounds.x+28,line.y+line.height/2);
    };
    await selectReply();
    await technique.selectOption('auto');
    await assertWritten(undefined,false);
    assert.equal((await read()).notes.find(n=>n.key===43).fingering,undefined);
    await technique.blur();
    await p.keyboard.press('Control+z');
    await assertWritten('pop',true);
    await selectReply();
    await technique.selectOption('pick');
    await assertWritten('pick',false);
    await technique.selectOption('auto');
    await assertWritten(undefined,false);
    assert.deepEqual(errors,[]);
    console.log('PASS  Keep, undo, redo, explicit override and return to Automatic');
  } finally {await browser.close()}
})().catch(err=>{console.error(err);process.exitCode=1});
