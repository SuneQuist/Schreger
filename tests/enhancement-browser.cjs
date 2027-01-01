// CHROMIUM_PATH=/path/to/chrome node tests/enhancement-browser.cjs <Vite URL> C-Funk.music.json [output directory]
const {openAdvanced}=require('./humanize-launcher.cjs');
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {chromium}=require('playwright-core');
const [url,fixture,out]=process.argv.slice(2);
const project=fs.readFileSync(fixture,'utf8');
if(out)fs.mkdirSync(out,{recursive:true});
const key='music-studio-v1-project';
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,args:['--autoplay-policy=no-user-gesture-required']});
  const page=await browser.newPage({viewport:{width:1600,height:940},serviceWorkers:'block'});
  const faults=[];
  page.setDefaultTimeout(180000);
  page.on('pageerror',err=>faults.push(String(err)));
  await page.addInitScript(({key,project})=>{
    if(!localStorage.getItem(key))localStorage.setItem(key,project);
    window.AudioContext=class extends window.AudioContext {constructor(o){super({...o,sampleRate:48000});}};
  },{key,project});
  await page.addInitScript(()=>{
    // Observe the actual live nodes created by the level-matched comparison.
    window.takes=[];
    // Hold only delivery of the dry calibration job while the editor is
    // exercised. Audio still goes through the actual processor and bank.
    window.previews=[];
    const post=MessagePort.prototype.postMessage;
    MessagePort.prototype.postMessage=function(data,...options){
      if(data?.type==='attackShape'&&data.time===undefined)window.previews.push(data.shape);
      return post.call(this,data,...options);
    };
    const send=Worker.prototype.postMessage;
    Worker.prototype.postMessage=function(data,...options){
      if(window.holdDry&&data?.probes?.length===8&&data.bank?.presets?.length===1){
        window.releaseDry=()=>{window.holdDry=false;send.call(this,data,...options);};
        return;
      }
      return send.call(this,data,...options);
    };
    const connect=AudioNode.prototype.connect,start=AudioBufferSourceNode.prototype.start;
    const dest=new WeakMap();
    AudioNode.prototype.connect=function(node,...args){
      if(this instanceof AudioBufferSourceNode&&node instanceof GainNode)dest.set(this,node);
      return connect.call(this,node,...args);
    };
    AudioBufferSourceNode.prototype.start=function(at,...args){
      if(this.context instanceof AudioContext&&this.buffer?.duration>2.2&&this.buffer.duration<2.4&&dest.has(this)){
        const gain=dest.get(this);
        let sum=0;
        for(let i=0;i<2;i++)for(const x of this.buffer.getChannelData(i))sum+=x*x;
        window.takes.push({at,gain,buffer:this.buffer,rms:Math.sqrt(sum/(2*this.buffer.length)),stamp:performance.now()});
      }
      return start.call(this,at,...args);
    };
  });
  const open=async()=>{
    await openAdvanced(page,'Automatic SoundFont Enhancement');
  };
  const panel=page.locator('dialog.enhance');
  const box=panel.getByRole('checkbox',{name:'Enhance this preset'});
  const slider=panel.getByRole('slider',{name:'Enhancement amount'});
  const character=panel.getByRole('combobox',{name:'Character'});
  const controls=panel.getByRole('button',{name:'Analyse again'});
  const button=name=>panel.getByRole('button',{name,exact:true});
  const track=()=>page.evaluate(k=>JSON.parse(localStorage.getItem(k)).tracks[0],key);
  const waitSaved=(field,value)=>page.waitForFunction(({key,field,value})=>
    JSON.parse(localStorage.getItem(key)).tracks[0].enhancement?.[field]===value,{key,field,value});
  try{
    await page.goto(url);
    await page.locator('[title="Ctrl+Right"]').click();
    await open();
    assert.equal(await box.isChecked(),false);
    assert.equal(await slider.isEnabled(),false);
    const original=await track();
    assert.equal(original.enhancement,undefined);
    // Cancel the cold start and verify that a late callback cannot commit.
    await box.click();
    await button('Cancel analysis').click();
    await box.click({trial:true});
    assert.equal(await box.isChecked(),false);
    assert.deepEqual(await track(),original);
    console.log('PASS  Legacy project opens off. Cancel leaves it untouched.');
    await page.evaluate(()=>{window.holdDry=true;});
    await box.click();
    await page.waitForFunction(()=>!!window.releaseDry);
    await button('Continue in background').click();
    await panel.waitFor({state:'hidden'});
    assert.deepEqual(await track(),original);
    await open();
    await button('Audition note').click();
    const previews=await page.evaluate(()=>window.previews);
    assert.ok(previews.length>0);
    assert.ok(previews.every(p=>!p.touch?.contour?.autoMotion));
    assert.deepEqual(await track(),original);
    await page.evaluate(()=>window.releaseDry());
    console.log('PASS  Original note available during background analysis. No premature project change.');
    await Promise.race([controls.waitFor(),panel.locator('.warning').waitFor().then(async()=>{throw Error(await panel.innerText());})]);
    await waitSaved('enabled',true);
    const {enhancement,...rest}=await track();
    assert.deepEqual(rest,original);
    assert.equal(enhancement.amount,65);
    assert.equal(enhancement.character,'natural');
    assert.match(enhancement.digest,/^[0-9a-f]{64}$/);
    assert.equal(enhancement.patch,'generaluser:0:0:0:36');
    console.log('PASS  Fresh analysis',JSON.stringify(enhancement));
    if(out)await panel.screenshot({path:path.join(out,'Enhance.png')});
    assert.equal(enhancement.recovery.kind,'pop');
    await button('Audition note').click();
    const compare=button('Enhanced phrase');
    // Stop a pending comparison. A late render must never start by itself.
    await button('Audition phrase').click();
    await button('Cancel phrase').click();
    await button('Audition phrase').waitFor();
    assert.equal(await page.evaluate(()=>window.takes.length),0);
    const begin=await page.evaluate(()=>performance.now());
    await button('Audition phrase').click();
    await page.waitForFunction(()=>window.takes.length===2);
    const measured=()=>page.evaluate(()=>window.takes.map(({gain,at,rms,stamp})=>({at,level:rms*gain.gain.value,stamp})));
    const a=await measured();
    assert.equal(a[0].at,a[1].at);
    assert.equal(a[0].level,0);
    assert(a[1].level>0);
    await button('Original phrase').click();
    await page.waitForFunction(()=>window.takes[1].gain.gain.value===0);
    const b=await measured();
    assert(Math.abs(a[1].level-b[0].level)<1e-6);
    assert.equal(await compare.getAttribute('aria-pressed'),'false');
    assert.equal(await page.evaluate(()=>window.takes.length),2);
    // Read the original PCM before whole-phrase level matching. The opening
    // stroke bypasses all enhancement. Its held reply uses the measured fit.
    const delta=await page.evaluate(()=>{
      const [a,b]=window.takes.map(t=>t.buffer);
      let opener=0,held=0;
      for(let channel=0;channel<2;channel++){
        const x=a.getChannelData(channel),y=b.getChannelData(channel);
        for(let i=0;i<x.length;i++)if(x[i]!==y[i]){
          const time=i/a.sampleRate;
          if(time<.18)opener++;
          if(time>1.08&&time<1.24)held++;
        }
      }
      return {opener,held};
    });
    assert.equal(delta.opener,0);
    assert(delta.held>0);
    assert.match(await panel.innerText(),/first (\S+) plays without enhancement.*held \1 at the end/);
    console.log('PASS  Control and held response, different stereo values before level matching',delta);
    if(await button('Stop phrase').isVisible())await button('Stop phrase').click();
    await button('Audition phrase').waitFor();
    const second=await page.evaluate(()=>performance.now());
    await button('Audition phrase').click();
    await page.waitForFunction(()=>window.takes.length===4);
    const c=await measured();assert(c[2].level>0);assert.equal(c[3].level,0);
    await compare.click();
    assert.deepEqual((await track()).enhancement,enhancement);
    if(await button('Stop phrase').isVisible())await button('Stop phrase').click();
    console.log('PASS  Cancel, aligned clock, matched RMS, live A/B without reseeding, cached replay. Click automation to source start in ms',a[0].stamp-begin,c[2].stamp-second);
    // A real dialog reopen must play the exact pair without a private graph.
    await button('Close enhancement').click();
    await panel.waitFor({state:'hidden'});
    await open();
    await page.evaluate(()=>{
      window.newGraphs=0;
      window.watchGraphs=new MutationObserver(records=>{
        for(const record of records)for(const n of record.addedNodes)
          if(n instanceof HTMLIFrameElement&&n.hasAttribute('data-match-trial'))window.newGraphs++;
      });
      window.watchGraphs.observe(document,{subtree:true,childList:true});
    });
    const reopened=await page.evaluate(()=>performance.now());
    await button('Audition phrase').click();
    await page.waitForFunction(()=>window.takes.length===6);
    const replay=await page.evaluate(()=>{
      window.watchGraphs.disconnect();
      const same=[0,1].every(i=>[0,1].every(ch=>{
        const a=window.takes[i].buffer.getChannelData(ch);
        const b=window.takes[4+i].buffer.getChannelData(ch);
        return a.length===b.length&&a.every((x,k)=>x===b[k]);
      }));
      return {same,count:window.newGraphs,scheduled:window.takes[4].stamp};
    });
    assert.ok(replay.same);assert.equal(replay.count,0);
    if(await button('Stop phrase').isVisible())await button('Stop phrase').click();
    console.log('PASS  Reopened phrase, identical stereo, zero new private graphs. Click automation to source start in ms',replay.scheduled-reopened);
    await character.selectOption('faithful');
    await waitSaved('character','faithful');
    await character.selectOption('cinematic');
    await waitSaved('character','cinematic');
    await slider.press('Home');
    await waitSaved('amount',0);
    assert.match(await panel.innerText(),/Bypassed/);
    assert.match(await panel.innerText(),/Both takes use the original sound/);
    await slider.press('End');
    await waitSaved('amount',100);
    await box.click();
    await waitSaved('enabled',false);
    await box.click();
    await waitSaved('enabled',true);
    assert.match(await panel.innerText(),/Saved settings restored/);
    assert.deepEqual((await track()).enhancement,{...enhancement,amount:100,character:'cinematic'});
    console.log('PASS  Both range limits, three characters, audition and reversible bypass.');
    const saved=await track();
    await page.reload();
    await page.locator('[title="Ctrl+Right"]').click();
    await open();
    assert.equal(await box.isChecked(),true);
    assert.equal(await slider.inputValue(),'100');
    assert.equal(await character.inputValue(),'cinematic');
    assert.deepEqual(await track(),saved);
    // A previous release's profile has no model-only end decision. A
    // bypass round trip must not silently turn it into the new sound.
    const older=structuredClone(saved);
    delete older.enhancement.recovery.partials.neutralV1;
    older.enhancement.enabled=false;
    await page.evaluate(({key,older})=>{
      const data=JSON.parse(localStorage.getItem(key));
      data.tracks[0]=older;
      localStorage.setItem(key,JSON.stringify(data));
    },{key,older});
    await page.reload();
    await page.locator('[title="Ctrl+Right"]').click();
    await open();
    assert.equal(await box.isChecked(),false);
    await box.click();
    await waitSaved('enabled',true);
    older.enhancement.enabled=true;
    assert.deepEqual(await track(),older);
    assert.match(await panel.innerText(),/Saved settings restored/);
    console.log('PASS  Bypass restored an old profile without changing it or measuring the preset again.');
    const reloadStart=Date.now();
    await controls.click();
    await panel.getByText(/blend reused/).waitFor();
    assert.match(await panel.innerText(),/8 reused/);
    await page.waitForFunction(k=>!!JSON.parse(localStorage.getItem(k)).tracks[0].enhancement?.recovery?.partials?.neutralV1,key);
    assert.deepEqual(await track(),saved);
    console.log('PASS  Dry probes and the validated layer fit were reused after reload. Elapsed ms',Date.now()-reloadStart);
    // Read the same lock key used by ReferencePanel. Masking the entire
    // shaping panel must leave both the written track and the lock intact.
    await page.evaluate(id=>sessionStorage.setItem('schreger.reference.locks.1.'+id+'.bass:sound','["panel:Shaping"]'),original.id);
    await controls.click();
    await panel.getByText(/8 reused/).waitFor();
    const held=await page.waitForFunction(k=>{
      const e=JSON.parse(localStorage.getItem(k)).tracks[0].enhancement;
      return !e.variation && !Object.keys(e.contour).length;
    },key);
    await held.dispose();
    const {enhancement:masked,...unchanged}=await track();
    assert.deepEqual(unchanged,original);
    assert.equal(masked.recovery,undefined);
    assert.match(await panel.innerText(),/locks are active/);
    assert.equal(masked.amount,100);
    assert.equal(masked.character,'cinematic');
    await button('Audition phrase').click();
    await Promise.race([panel.getByText(/Both takes are identical/).waitFor(),
      panel.locator('.warning').waitFor().then(async()=>{throw Error(await panel.innerText());})]);
    // Let this one reach natural release. A late click can otherwise race
    // the change from Stop phrase back to Audition phrase.
    await button('Audition phrase').waitFor();
    assert.deepEqual((await track()).enhancement,masked);
    console.log('PASS  A locked profile reports identical PCM without changing the saved settings.');
    const auto=panel.getByRole('checkbox',{name:'Auto Performance',exact:true});
    const resonance=panel.getByRole('checkbox',{name:'Physical string model',exact:true});
    assert.equal(await auto.isChecked(),true);
    assert.equal(await resonance.isChecked(),false);
    await auto.click();
    await resonance.click();
    await page.waitForFunction(k=>{
      const t=JSON.parse(localStorage.getItem(k)).tracks[0];
      return !t.autoPerformance.enabled && t.articulation?.physical?.enabled;
    },key);
    assert.deepEqual((await track()).enhancement,masked);
    assert.deepEqual((await track()).notes,original.notes);
    console.log('PASS  Performance and physical resonance switches leave enhancement and notes intact.');
    await button('Advanced settings').click();
    await page.locator('dialog.soundboard').waitFor();
    console.log('PASS  Reload, worker cache, parameter locks and Soundboard link.');
    // Simulate loading a project created against a different edition.
    await page.evaluate(({key,saved})=>{
      const data=JSON.parse(localStorage.getItem(key));
      saved.enhancement.digest='0'.repeat(64);
      data.tracks[0]=saved;
      localStorage.setItem(key,JSON.stringify(data));
    },{key,saved});
    await page.reload();
    await page.locator('[title="Ctrl+Right"]').click();
    await open();
    await button('Audition note').click();
    await panel.getByText(/SoundFont changed/).waitFor();
    assert.equal(await box.isChecked(),false);
    await box.click();
    await waitSaved('digest',enhancement.digest);
    assert.equal(await box.isChecked(),true);
    assert.deepEqual(faults,[]);
    console.log('PASS  A different saved bank digest requires a fresh verified fit.');
  }catch(err){
    console.error(faults,await panel.innerText({timeout:1500}).catch(()=>'No enhancement panel'));
    if(out)await page.screenshot({path:path.join(out,'Failure.png')}).catch(()=>{});
    throw err;
  }finally{await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
