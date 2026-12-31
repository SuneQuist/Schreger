// Run with the preview URL and path to the unpacked RC53 study.
// Requires Chromium via CHROMIUM_PATH and playwright-core. No optional bank.
const {chromium}=require('playwright-core');
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');

const [url,study]=process.argv.slice(2);
if(!url||!study)throw Error('Usage: node tests/preset-deep-browser.cjs <URL> <study folder>');
const fixture=JSON.parse(fs.readFileSync(path.resolve(study,'Presets/Plain.music.json'),'utf8'));
const clip=path.resolve(study,'Regression/01-Reference.wav');
const key='music-studio-v1-project';
// A deliberately mismatched starting sound exercises a real program change.
// Keep the original notes and automation, plus a nondefault locked knob.
const source=fixture.tracks[0];
source.instrument={name:'Acid Bass',bankMSB:8,bankLSB:0,program:38,isDrum:false};
source.name='Played bass';
source.contour={air:1,sampleAttack:-6};
const address=p=>[p.bankId??'generaluser',p.bankMSB,p.bankLSB,p.program,p.isDrum].join(':');

(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,
    args:['--autoplay-policy=no-user-gesture-required']});
  const page=await browser.newPage({viewport:{width:1450,height:960},serviceWorkers:'block'});
  const errors=[];
  page.on('pageerror',e=>errors.push(String(e)));
  const app=page.locator('dialog.soundboard');
  const ref=app.locator('[aria-label="Reference comparison"]');
  const button=name=>app.getByRole('button',{name,exact:true});
  const select=name=>ref.getByRole('combobox',{name,exact:true});
  const checkbox=name=>ref.getByRole('checkbox',{name,exact:true});
  const track=()=>page.evaluate(k=>JSON.parse(localStorage.getItem(k)).tracks[0],key);
  const waitPatch=p=>page.waitForFunction(({k,p})=>{
    const i=JSON.parse(localStorage.getItem(k)).tracks[0].instrument;
    return ['bankMSB','bankLSB','program','isDrum'].every(field=>i[field]===p[field]);
  },{k:key,p});
  try {
    page.setDefaultTimeout(75000);
    await page.addInitScript(({key,fixture})=>{
      if(!localStorage.getItem(key))localStorage.setItem(key,JSON.stringify(fixture));
      window.AudioContext=class extends window.AudioContext {
        constructor(opts){super({...opts,sampleRate:48000});}
      };
    },{key,fixture});
    await page.goto(url);
    await page.locator('[title="Ctrl+Right"]').waitFor();
    if(!await page.locator('.instrument-soundboard').isVisible())await page.keyboard.press('Control+ArrowRight');
    await page.locator('.instrument-soundboard').click();
    if(await button('Advanced').getAttribute('aria-expanded')==='false')await button('Advanced').click();
    await button('Reference').click();
    if(await button('Enable audio').isVisible())await button('Enable audio').click();
    await button('Audition note').waitFor();
    const original=await track();
    assert.deepEqual(original,source);
    await ref.locator('[aria-label="Reference recording"]').setInputFiles(clip);
    await button('Play A').waitFor();
    const velocity=ref.getByRole('spinbutton',{name:'Velocity',exact:true});
    await velocity.fill('98');
    await velocity.press('Tab');
    const joint=checkbox('Search SoundFont presets with Deep');
    assert(!await joint.isVisible());
    await select('Matching depth').selectOption('deep');
    const locks=ref.locator('[data-match-locks]');
    await locks.locator('summary').click();
    await button('Lock all knobs').click();
    await checkbox('Lock Shaping SoundFont attack trim').uncheck();
    await checkbox('Lock Shaping H2 phase').uncheck();
    assert(await checkbox('Lock Shaping Ring air').isChecked());
    await locks.locator('summary').click();

    // Reuse the same clip to exercise the check-only routing and the saved
    // report format. This duplicate does not provide independent validation.
    const extra=ref.locator('[data-match-set]');
    await extra.locator('summary').click();
    const note=source.notes.find(n=>n.key===43&&n.start===8645);
    assert(note);
    await select('Source note').selectOption(note.id);
    await select('Role').selectOption('check');
    await extra.locator('input[type=file]').setInputFiles(clip);
    await extra.locator('.take').waitFor();
    assert.match(await extra.locator('summary').innerText(),/1 to fit · 1 to check/);
    await extra.locator('summary').click();

    if(!await joint.isVisible())await ref.locator('[data-match-options] > summary').click();
    await joint.waitFor();
    assert(!await joint.isChecked());
    await joint.check();
    await select('Preset search budget').selectOption('24');
    const report=ref.locator('[data-deep-report]');
    await button('Match reference').click();
    await button('Cancel').click();
    assert(!await report.isVisible());
    assert.deepEqual(await track(),original);
    console.log('PASS  Opt-in Deep search cancels without changing the saved track.');

    await button('Match reference').click();
    await report.waitFor({timeout:300000});
    const table=report.locator('[data-deep-presets]');
    await table.waitFor();
    const saveReport=async()=>{
      const [download]=await Promise.all([page.waitForEvent('download'),button('Save report').click()]);
      return JSON.parse(fs.readFileSync(await download.path(),'utf8'));
    };
    const result=await saveReport();
    const search=result.presetSearch;
    assert.equal(address(search.original),address(source.instrument));
    assert.notEqual(address(search.selected),address(source.instrument));
    const current=search.runs.find(run=>address(run.patch)===address(search.original));
    const selected=search.runs.find(run=>address(run.patch)===address(search.selected));
    assert(current?.trials>0&&selected?.trials>0);
    assert(search.waveformProtection&&search.screened>=search.runs.length);
    assert.equal(search.budget,24);
    assert.equal(search.runs.reduce((n,r)=>n+r.limit,0),24);
    assert(search.runs.every(r=>r.trials<=r.limit));
    const trials=search.runs.reduce((n,r)=>n+r.trials,0);
    assert.equal(result.trials,trials);
    assert(trials>0&&trials<=24,'Preset branches share the 24-trial budget');
    assert.deepEqual(result.examples.map(e=>e.validation),[false,true]);
    assert(!result.checksPending);
    assert(!JSON.stringify(result).includes('"left"'));
    assert.equal(result.firstAttack.key,43);
    assert.equal(result.firstAttack.velocity,98);
    assert(result.locked.includes('contour.air')&&!result.locked.includes('contour.sampleAttack')&&!result.locked.includes('contour.phase2'));
    const {before,after}=result.examples[0];
    assert.equal(current.correlation,before.wave.correlation);
    assert.equal(selected.bestCorrelation,after.wave.correlation);
    assert.equal(current.raw,result.before);
    assert.equal(selected.best,result.after);
    assert(after.wave.correlation>before.wave.correlation);
    assert(result.after<result.before);
    // Check signed measurements against the native report. Check-only
    // readings must stay separate, including after switching candidates.
    const measurements=table.getByRole('table',{name:'Preset measurements'});
    const verifyReadings=async(report,index)=>{
      const {before,after,validation,label}=report.examples[index];
      for(const {motion} of [before,after]){
        assert(Number.isFinite(motion.fixed?.full));
        assert.deepEqual(motion.onsets.map(g=>g.percent),[1,5,10]);
        assert(motion.onsets.every(g=>Number.isFinite(g.correlation)));
      }
      assert.equal(await measurements.locator('caption').textContent(),(validation?'Check only':'Training')+' · '+label);
      const actual=await measurements.locator('tbody tr').evaluateAll(rows=>rows.map(tr=>({
        label:tr.cells[0].firstChild.textContent.trim(),target:tr.querySelector('small')?.textContent,
        before:tr.cells[1].textContent,after:tr.cells[2].textContent,warn:tr.cells[2].classList.contains('warn')
      })));
      const number=(x,n)=>x==null?'—':x.toFixed(n);
      const reading=(label,fn,places=3,limit=.02,ref)=>{
        const x=fn(before),y=fn(after);
        const warn=x!=null&&y!=null&&(ref==null?x-y:Math.abs(y-ref)-Math.abs(x-ref))>=limit;
        const row=actual.find(r=>r.label===label);
        assert(row,label);
        assert.equal(row.target,ref==null?undefined:'A · '+number(ref,places));
        assert.equal(row.before,number(x,places),label+' before');
        assert.equal(row.after,number(y,places),label+' after');
        assert.equal(row.warn,warn,label+' warning');
      };
      reading('Whole note',s=>s.wave.correlation);
      reading('Fixed attack',s=>s.motion?.fixed?.full);
      for(const p of [1,5,10])reading(p+'% onset',s=>s.motion?.onsets.find(g=>g.percent===p)?.correlation);
      const timing=[before.motion.a,before.motion.b,after.motion.b];
      const rise=(m,percent)=>{
        const markers=new Map(m.gates.map(g=>[g.percent,g.onsetMs]));
        return markers.get(percent)-markers.get(1);
      };
      for(const p of [5,10]){
        const ref=rise(timing[0],p);
        assert(Number.isFinite(ref)&&ref>=0);
        reading('Rise 1–'+p+'% · ms',s=>rise(s.motion.b,p),2,.5-1e-9,ref);
      }
      const sustained=['A','B','C'].filter((_,i)=>timing[i].strike?.fallback===false);
      const note=table.locator('[data-sustained-gates]');
      assert.equal(await note.count(),sustained.length?1:0);
      if(sustained.length)assert.equal(await note.textContent(),'10% uses a sustained crossing for '+sustained.join(', ')+'.');
      const target=before.target[0];
      const upper=s=>s.shares.reduce((total,x,i)=>total+(report.edges[i]>=1000?100*x:0),0);
      reading('Centroid · Hz',s=>s.spectrum[0].centroidHz,0,20,target.centroidHz);
      reading('Above 1 kHz · %',s=>upper(s.spectrum[0]),2,.5,upper(target));
      const warnings=actual.filter(r=>r.warn).map(r=>r.label);
      const caution=table.locator('[data-preset-caution]');
      assert.equal(await caution.count(),warnings.length?1:0);
      if(warnings.length)assert.equal(await caution.textContent(),'Farther from A · '+warnings.join(' · '));
    };
    await verifyReadings(result,0);
    await select('Measurements for').selectOption({index:1});
    await verifyReadings(result,1);
    await select('Measurements for').selectOption({index:0});
    console.log('PASS  '+search.original.name+' to '+search.selected.name+
      ' in '+trials+' trials, training correlation '+before.wave.correlation.toFixed(4)+' to '+after.wave.correlation.toFixed(4)+
      '. Check-only take evaluated and lock list retained.');
    // Switch to another surviving preset, then return to the actual winner.
    // The exported report must track the selection without changing history.
    const candidate=select('Match candidate');
    await candidate.selectOption({index:1});
    const alternative=await saveReport();
    assert.notEqual(address(alternative.presetSearch.selected),address(search.selected));
    assert.deepEqual(alternative.examples[0].before,before);
    assert.deepEqual(alternative.examples.map(e=>e.validation),[false,true]);
    await verifyReadings(alternative,0);
    await candidate.selectOption({index:0});
    assert.deepEqual((await saveReport()).presetSearch,search);
    await page.setViewportSize({width:320,height:740});
    assert(await table.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'Preset results fit 320px');
    assert(await measurements.evaluate(el=>[...el.querySelectorAll('td')].every(td=>td.scrollWidth<=td.clientWidth+1)),'Preset values fit 320px');
    assert(await measurements.evaluate(el=>[...el.querySelectorAll('th')].every(th=>th.scrollWidth<=th.clientWidth+1)),'Rise labels and A values fit 320px');
    console.log('PASS  Signed whole, fixed, 1%, 5% and 10% onset, both rise times, centroid, treble and warnings match the selected report at each take.');
    await page.setViewportSize({width:1450,height:960});
    await button('Play C').click();
    assert.deepEqual(await track(),original);
    assert(await button('Keep changes').isDisabled());
    await button('Compare phrase').click();
    await button('Keep changes').click({timeout:240000});
    await waitPatch(search.selected);
    const changed=await track();
    assert.equal(address(changed.instrument),address(search.selected));
    assert.notDeepEqual(changed.contour,source.contour,'Expected Deep to change an available shaping control');
    assert.deepEqual(changed,{...source,instrument:changed.instrument,contour:changed.contour});
    const {sampleAttack,phase2,...locked}=changed.contour;
    assert.deepEqual(locked,{air:source.contour.air});
    console.log('Unlocked controls after commit', {sampleAttack:sampleAttack??0,phase2:phase2??0});
    await button('Undo').click();
    await waitPatch(source.instrument);
    assert.deepEqual(await track(),original);
    await button('Redo').click();
    await waitPatch(changed.instrument);
    assert.deepEqual(await track(),changed);
    await page.reload();
    await page.locator('[title="Ctrl+Right"]').waitFor();
    assert.deepEqual(await track(),changed);
    assert.deepEqual(errors,[]);
    console.log('PASS  Preview leaves the track intact. Preset and shaping commit together, undo together and survive redo and reload.');
  } catch(error) {
    console.error(errors,(await ref.innerText({timeout:2000}).catch(()=>'' )).slice(-1800));
    throw error;
  } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
