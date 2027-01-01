// Run from Studio against the Vite dev server or a production preview.
// node tests/balance-app-browser.cjs <url> <GeneralUser-02-Natural.music.json>
const {openAdvanced}=require('./humanize-launcher.cjs');
const fs=require('node:fs'),assert=require('node:assert/strict');
const {chromium}=require('playwright-core');
(async()=>{
  const [url,file]=process.argv.slice(2);
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  const p=await browser.newPage({viewport:{width:1512,height:982},serviceWorkers:'block'});
  const faults=[];
  p.setDefaultTimeout(100000);
  p.on('pageerror',e=>{faults.push(e.message);console.error(e.message);});
  p.on('console',m=>{if(m.type()==='error')console.log(m.text().slice(0,200));});
  const dialog=p.locator('dialog[aria-labelledby=balance-title]');
  const by=(name,root=p)=>root.getByRole('button',{name,exact:true}).first();
  const wait=async()=>{
    await by('Listen',dialog).or(dialog.getByRole('alert')).first().waitFor();
    if(await dialog.getByRole('alert').count())throw Error(await dialog.getByRole('alert').first().innerText());
  };
  const key='music-studio-v1-project';
  const check=async props=>{
    await p.waitForFunction(([k,type])=>{
      const t=JSON.parse(localStorage.getItem(k)).tracks;
      if(type==='balanced')return t.some(x=>x.balance);
      if(type==='original')return t.every(x=>!x.balance&&x.sound.volume===80&&!x.instrument.bankId);
      return t.some(x=>x.instrument.bankId);
    },[key,props]);
  };
  try{
    await p.addInitScript(([k,project])=>{
      if(top!==self)return;
      localStorage.setItem(k,project);
      const Actual=AudioContext;
      window.AudioContext=class extends Actual{constructor(opts){super({...opts,sampleRate:48000});}};
      const Native=AudioWorkletNode;
      window.active=false;
      window.AudioWorkletNode=class extends Native{constructor(c,name,opt){
        super(c,name,opt);
        if(name==='schreger-processing')this.port.addEventListener('message',e=>{
          if(Number.isFinite(e.data.peak)&&e.data.peak>-85)window.active=true;
        });
      }};
    },[key,fs.readFileSync(file,'utf8')]);
    await p.goto(url);
    await by('Enable audio').click();
    await by('Play').waitFor();
    const library=p.locator('.library-panel').first();
    await library.locator('summary').first().click();
    await by('Add library').click();
    await library.locator('summary').first().filter({hasText:'(2)'}).waitFor();
    await library.locator('summary').first().click();
    console.log('Both banks installed');
    await openAdvanced(p,'Balance arrangement');
    await by('Measure balance',dialog).click();
    await wait();
    console.log(await dialog.innerText());
    await by('Listen',dialog).click();
    await by('Balanced',dialog).click();
    await by('Stop',dialog).click();
    await by('Apply balance',dialog).click();
    await check('balanced');
    await by('Play').click();await by('Pause').waitFor();
    await p.waitForFunction(()=>window.active);
    await by('Stop').click();
    await by('Undo').click();
    await check('original');
    console.log('Balance approval, playback meter, undo passed');
    await by('Instrument').click();
    await openAdvanced(p,'Compare SoundFonts');
    await by('Measure presets',dialog).click();
    await wait();
    console.log(await dialog.innerText());
    await p.setViewportSize({width:568,height:320});
    await p.waitForTimeout(300);
    const box=await dialog.evaluate(e=>({overflow:e.querySelector('.scroll').scrollWidth-e.querySelector('.scroll').clientWidth,
      footer:e.querySelector('footer').getBoundingClientRect().bottom}));
    assert.ok(box.overflow<=1&&box.footer<=320,JSON.stringify(box));
    await by('Listen',dialog).click();
    await dialog.locator('button.pick').nth(1).click();
    await by('Stop',dialog).click();
    await by('Use this preset',dialog).click();await check('new');
    await p.setViewportSize({width:1512,height:982});
    await p.waitForTimeout(400);
    await p.evaluate(()=>{window.active=false;});
    await by('Play').click();await by('Pause').waitFor();
    await p.waitForFunction(()=>window.active);
    await by('Stop').click();await by('Undo').click();await check('original');
    console.log('Preset audition, rotation, replacement, playback meter and undo passed',box);
    assert.deepEqual(faults,[]);
  }catch(err){
    console.error((await p.locator('body').innerText()).slice(0,750));throw err;
  }finally{await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
