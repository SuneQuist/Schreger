// node tests/song-context-browser.cjs <URL> <study folder> [C-Funk.music.json]
// Requires playwright-core and CHROMIUM_PATH. Run against Vite or the preview.
const {chromium}=require('playwright-core');
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const [url,study,fixture]=process.argv.slice(2);
// GESTURE_ONLY=1 runs the selected-note, per-technique branch and its save/reopen check.
const gesture=process.env.GESTURE_ONLY==='1';
const project=fs.readFileSync(fixture??path.resolve(study,'Projects/C-Funk.music.json'),'utf8');
const clip=path.resolve(study,'Regression/01-Reference.wav');
const key='music-studio-v1-project';

(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,
    args:['--autoplay-policy=no-user-gesture-required']});
  const page=await browser.newPage({viewport:{width:1850,height:1060},serviceWorkers:'block'});
  const errors=[];
  page.on('pageerror',e=>errors.push(String(e)));
  const app=page.locator('dialog.soundboard');
  const ref=app.locator('[aria-label="Reference comparison"]');
  const button=name=>app.getByRole('button',{name,exact:true});
  const select=name=>ref.getByRole('combobox',{name,exact:true});
  const checkbox=name=>ref.getByRole('checkbox',{name,exact:true});
  const track=()=>page.evaluate(k=>JSON.parse(localStorage.getItem(k)).tracks[0],key);
  try{
    page.setDefaultTimeout(90000);
    page.setDefaultNavigationTimeout(180000);
    await page.addInitScript(({key,project})=>{
      if(!localStorage.getItem(key))localStorage.setItem(key,project);
      window.AudioContext=class extends window.AudioContext {
        constructor(opts){super({...opts,sampleRate:48000});}
      };
    },{key,project});
    await page.goto(url);
    await page.locator('[title="Ctrl+Right"]').waitFor();
    if(!await page.locator('.instrument-soundboard').isVisible())await page.keyboard.press('Control+ArrowRight');
    const original=await track();
    assert.equal(original.notes.find(n=>n.key===43).start,8645);
    const note=page.locator('.grid-notes rect').filter({hasText:/G2 · Auto/}).first();
    await note.click();
    await page.locator('.instrument-soundboard').click();
    if(await button('Advanced').getAttribute('aria-expanded')==='false')await button('Advanced').click();
    await button('Reference').click();
    if(await button('Enable audio').isVisible())await button('Enable audio').click();
    await button('Audition note').waitFor();
    await ref.locator('[aria-label="Reference recording"]').setInputFiles(clip);
    await button('Play A').waitFor();
    assert.equal(await select('Compare with').inputValue(),'notes');
    const timing=checkbox('Use source ticks for variation');
    assert(await timing.isChecked());
    await timing.uncheck();
    assert(!await timing.isChecked());
    await timing.check();
    if(!gesture){
      await select('Compare with').selectOption('pitch');
      await select('Pitch').selectOption('43');
      const velocity=ref.getByRole('spinbutton',{name:'Velocity',exact:true});
      await velocity.fill('98');
      await velocity.press('Tab');
    }
    await select('Matching depth').selectOption('deep');
    if(gesture){
      const scope=select('Apply changes to');
      assert.equal(await scope.inputValue(),'notes','A single Pop must be note-local by default');
      await scope.selectOption('instrument');
      await scope.selectOption('notes');
      assert.equal(await scope.inputValue(),'notes');
      await scope.selectOption('gesture');
    }
    const locks=ref.locator('[data-match-locks]');
    await locks.locator('summary').click();
    await button('Lock all knobs').click();
    await checkbox('Lock Shaping Ring air').uncheck();
    // Ring air alone may already be optimal on a different bank edition.
    if(gesture && !process.env.RING_AIR_ONLY){
      await checkbox('Lock Shaping Ring treble').uncheck();
      await checkbox('Lock Shaping Attack treble').uncheck();
    }
    await locks.locator('summary').click();
    if(!gesture){
      // Playback of an interim result must leave the offline search alive.
      // Cancel should retain a proposal without committing it, even if a
      // pending trial finishes decoding immediately after cancellation.
      await button('Match reference').click();
      await button('Preview best so far').click({timeout:180000});
      await button('Stop and review heard preview').waitFor();
      await button('Cancel').click();
      await button('Keep changes').waitFor();
      assert.deepEqual(await track(),original);
      await button('Discard changes').click();
      assert(!await button('Keep changes').isVisible());
      console.log('PASS  Listen during search, stop with preview intact, discard without committing.');
    }
    await button('Match reference').click();
    const card=ref.locator('[data-song-check]');
    await card.locator('[data-song-ready]').waitFor({timeout:600000});
    const text=await card.innerText();
    assert.match(text,/Tick 8645/);
    if(!gesture)assert.match(text,/176\.85 ms/);
    assert.match(text,/222\.22 ms/);
    assert.match(text,/65% model/);
    assert.match(text,/G2 · Pop · Open/);
    if(!gesture)assert.match(text,/Preview and song differ/);
    assert.equal(await card.locator('tbody tr').count(),6);
    // A selected note lasts only 224 ms. Observe both edges in the page
    // so a busy CI worker cannot miss the short playback between polls.
    async function play(name){
      const control=button(name);
      await control.click({trial:true,timeout:180000});
      await control.evaluate(node=>new Promise((resolve,reject)=>{
        let started=false;
        const observer=new MutationObserver(()=>{
          if(node.getAttribute('aria-pressed')==='true')started=true;
          else if(started){
            observer.disconnect();
            clearTimeout(timer);
            resolve();
          }
        });
        const timer=setTimeout(()=>{
          observer.disconnect();
          reject(new Error('Missing playback transition for '+node.textContent));
        },15000);
        observer.observe(node,{attributeFilter:['aria-pressed']});
        node.click();
      }));
    }
    if(gesture){
      const reach=ref.locator('[aria-label="Apply and compare"]');
      const pop=reach.getByRole('button',{name:'Pop only',exact:true});
      const all=reach.getByRole('button',{name:'Whole instrument',exact:true});
      assert.equal(await pop.getAttribute('aria-pressed'),'true');
      assert(await button('Keep Pop only').isDisabled());
      await button('Compare phrase').click();
      await button('Cancel').click();
      assert(await button('Keep Pop only').isDisabled());
      await button('Compare phrase').click();
      const review=ref.locator('[data-phrase-review]');
      await review.getByText(/Phrase reviewed/).first().waitFor({timeout:240000});
      if(await review.getByRole('alert').isVisible()){
        // Some fits invert two neighbouring levels. Check the actual measured
        // change and the escape to note-only matching before dismissing it.
        assert(await button('Keep Pop only').isDisabled());
        assert.match(await review.innerText(),/Level order reversed/);
        const [file]=await Promise.all([page.waitForEvent('download'),button('Save report').click()]);
        const summary=JSON.parse(fs.readFileSync(await file.path(),'utf8')).render.sharedPhrase;
        const large=summary.reversals.filter(item=>item.large);
        assert(large.length && large.every(r=>r.before*r.after<0 && Math.abs(r.after-r.before)>=3));
        console.log('Protected pairs',JSON.stringify(large));
        await play('In song');
        await play('C · Selected notes');
        await button('Use selected notes only').click();
        assert.equal(await select('Apply changes to').inputValue(),'notes');
        assert(!await button('Keep Pop only').isVisible());
        await button('Match reference').click({trial:true});
        assert.deepEqual(await track(),original);
        assert.deepEqual(errors,[]);
        console.log('PASS  Cancel stays locked. Completed phrase flags measured reversal, prevents shared Keep and offers a local re-match. No write.');
        return;
      }
      await button('Keep Pop only').click({trial:true,timeout:240000});
      console.log('PASS  Note-local default, explicit Pop, cancelled phrase still locked and full phrase completed.');
      assert.deepEqual(await track(),original);
      await play('In song');
      await play('C · Selected notes');
      await all.click();
      assert.equal(await all.getAttribute('aria-pressed'),'true');
      assert(await button('Keep whole instrument').isDisabled(),'A different reach needs its own phrase.');
      await play('In song');
      assert.equal(await card.locator('tbody tr').count(),8);
      await pop.click();
      assert.deepEqual(await track(),original);
    }
    await play('In song');
    await play('Original in song');
    await play('B · Selected notes');
    await play('C · Selected notes');
    const [download]=await Promise.all([page.waitForEvent('download'),button('Save report').click()]);
    const report=JSON.parse(fs.readFileSync(await download.path(),'utf8'));
    const check=report.render.performanceCheck;
    assert.equal(check.tick,8645);
    assert.equal(check.inferred,false);
    assert.equal(check.details.selected.technique,'Pop');
    assert.equal(check.details.scheduled.blend,65);
    assert.ok(Number.isFinite(check.song.after.correlation));
    assert(!JSON.stringify(check).includes('"left"'));
    assert.deepEqual(await track(),original);
    if(gesture){
      assert.equal(check.reach,'Pop only');
      const shared=report.render.sharedPhrase;
      assert.deepEqual(shared.rows.map(row=>row.key),[41,42,43,44,45]);
      assert.equal(shared.velocity,98);
      assert.equal(shared.kind,'pop');
      assert.equal(Math.max(...shared.gains),1);
      console.log('Phrase',JSON.stringify(shared));
      assert.ok(Number.isFinite(check.wholeInstrument.song.correlation));
      assert.ok(Number.isFinite(check.gestureOnly.selected.correlation));
      assert.deepEqual(check.song.after,check.gestureOnly.song);
      if(process.env.SONG_SCREEN)await card.screenshot({path:process.env.SONG_SCREEN});
      await button('Keep Pop only').click();
      await page.waitForFunction(k=>JSON.parse(localStorage.getItem(k)).tracks[0].gestureTones?.pop,key);
      const {gestureTones,...rest}=await track();
      assert.deepEqual(rest,original);
      assert.deepEqual(gestureTones.pop,check.gestureSettings);
      const knobs=Object.keys(gestureTones.pop.contour);
      assert.ok(knobs.length && knobs.every(id=>['air','ring','strike'].includes(id)));
      assert.equal(gestureTones.pop.tone,undefined);
      await button('Shaping').click();
      const shaping=app.locator('details.contours');
      if(!await shaping.evaluate(el=>el.open))await shaping.locator(':scope > summary').click();
      await shaping.getByText('Reuse tone',{exact:true}).click();
      await button('Save correction').click();
      await button('Clear correction').click();
      await page.waitForFunction(k=>!JSON.parse(localStorage.getItem(k)).tracks[0].gestureTones,key);
      assert.deepEqual(await track(),original);
      await button('Use saved correction').click();
      await page.waitForFunction(k=>JSON.parse(localStorage.getItem(k)).tracks[0].gestureTones?.pop,key);
      await page.reload();
      await page.locator('[title="Ctrl+Right"]').waitFor();
      assert.deepEqual(await track(),{...original,gestureTones});
      assert.deepEqual(errors,[]);
      console.log('PASS  Selected Pop and whole-instrument checks, switch, listen, metrics, keep, save, clear, reuse and reopen.');
      return;
    }
    if(process.env.SONG_SCREEN)await card.screenshot({path:process.env.SONG_SCREEN});
    console.log('PASS  G2 test vs selected note and song, immediate B/C playback, settings disclosure, metrics-only export and unchanged project.');
    console.log(JSON.stringify(check));
    await page.setViewportSize({width:390,height:844});
    assert(await card.evaluate(node=>node.scrollWidth<=node.clientWidth+1));
    await button('Discard changes').click();
    assert(!await card.isVisible());
    assert.deepEqual(await track(),original);
    assert.deepEqual(errors,[]);
    console.log('PASS  Narrow layout and discard.');
  }catch(error){
    console.error((await ref.innerText({timeout:2000}).catch(()=>'' )).slice(-1800),errors);
    if(process.env.SONG_SCREEN)await page.screenshot({path:process.env.SONG_SCREEN+'.failure.png'}).catch(()=>{});
    throw error;
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
