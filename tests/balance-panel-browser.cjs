// Run from Studio after preparing the audio worklet. Arguments are a saved
// RC64 study Natural fixture, then the path to record a measurement JSON.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {chromium}=require('playwright-core'),assert=require('node:assert/strict');
const [fixture,out]=process.argv.slice(2);
const root=process.cwd();
const cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'schreger-balance-'));
(async()=>{
  const {createServer}=await import('vite');
  const server=await createServer({root,cacheDir,logLevel:'error',server:{host:'127.0.0.1',port:0,hmr:false,watch:null,
    fs:{allow:[root,cacheDir]}},plugins:[{name:'balance-test',resolveId(id){if(id==='/balance-test.js')return id;},
      load(id){if(id==='/balance-test.js')return 'export {mount,unmount} from "svelte";';}}]});
  let browser;
  try {
    await server.listen();
    browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
    const p=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true});
    p.setDefaultTimeout(150000);
    const faults=[];
    p.on('pageerror',e=>{faults.push(e.message);console.error(e.message);});
    p.on('console',m=>{if(m.type()==='error')console.log(m.text().slice(0,200));});
    await p.route('**/__test__.html',route=>route.fulfill({contentType:'text/html',body:
      '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><body><button>Start</button></body>'}));
    await p.goto(server.resolvedUrls.local[0]+'__test__.html');
    await p.evaluate(async p=>{
      const Native=AudioContext;
      window.AudioContext=class extends Native {constructor(o){super({...o,sampleRate:48000});}};
      const {AudioEngine}=await import('/src/audio/engine.ts');
      const {downloadMuseScoreGeneral}=await import('/src/core/soundfont.ts');
      const {parseProject}=await import('/src/core/project.ts');
      const {mount,unmount}=await import('/balance-test.js');
      await import('/src/styles/index.css');
      const {default:Panel}=await import('/src/components/BalancePanel.svelte');
      window.score=parseProject(p);
      window.last=null;
      window.start=async()=>{
        const engine=window.engine=await AudioEngine.create(score);
        await engine.importSoundFont(await downloadMuseScoreGeneral('/'));
        document.body.innerHTML='';
        let component;
        window.show=(tab='mix',project=score)=>{
          component=mount(Panel,{target:document.body,props:{
            project,track:project.tracks[0],banks:engine.library,device:async()=>engine,tab,
            onApply:p=>window.last=parseProject(JSON.stringify(p)),onClose:()=>unmount(component)
          }});
        };
        show();
      };
      document.querySelector('button').onclick=()=>{window.running=start();};
    },fs.readFileSync(fixture,'utf8'));
    const button=name=>p.getByRole('button',{name,exact:true});
    await button('Start').click();
    await p.evaluate(()=>window.running);
    const report={browser:browser.version()};
    const bounds=()=>p.locator('dialog').evaluate(el=>({width:el.clientWidth,overflow:el.scrollWidth-el.clientWidth,
      contentOverflow:el.querySelector('.scroll').scrollWidth-el.querySelector('.scroll').clientWidth,
      footer:el.querySelector('footer').getBoundingClientRect().bottom,viewport:innerHeight}));
    async function results(){
      await button('Listen').or(p.getByRole('alert')).first().waitFor();
      if(await p.getByRole('alert').count())throw Error(await p.getByRole('alert').first().innerText());
    }
    if(!process.env.PRESET_ONLY){
    await button('Measure balance').click();
    await button('Cancel analysis').click();
    assert.equal(await p.evaluate(()=>window.last),null);
    console.log('Cancellation passed');
    await button('Measure balance').click();await results();
    report.mix=await p.locator('dialog').innerText();
    report.portrait=await bounds();
    await button('Listen').click();await button('Balanced').click();await button('Stop').click();
    await button('Apply balance').click();
    await p.waitForFunction(()=>window.last);
    const faders=await p.evaluate(()=>[score.tracks.map(t=>t.sound.volume),last.tracks.map(t=>t.sound.volume)]);
    assert.notDeepEqual(...faders);report.faders=faders;
    await p.evaluate(()=>show('mix',last));
    await button('Restore faders').click();
    assert.deepEqual(await p.evaluate(()=>last.tracks.map(t=>t.sound.volume)),faders[0]);
    console.log('Balance, listen and saved restoration passed');
    }else{report.portrait=await bounds();await button('Close').click();}
    await p.evaluate(()=>show('presets'));
    await button('Measure presets').click();await results();
    report.presets=await p.locator('dialog').innerText();
    await p.setViewportSize({width:568,height:320});
    await p.waitForTimeout(100);report.landscape=await bounds();
    const options=p.locator('button.pick');
    assert.ok(await options.count()>=2);
    await button('Listen').click();await options.nth(1).click();await button('Stop').click();
    await button('Use this preset').click();
    const changed=await p.evaluate(()=>[score.tracks[0].instrument,last.tracks[0].instrument]);
    assert.notDeepEqual(...changed);report.patches=changed;
    for(const b of [report.portrait,report.landscape]){
      assert.ok(b.overflow<=1&&b.contentOverflow<=1&&b.footer<=b.viewport,JSON.stringify(b));
    }
    assert.deepEqual(faults,[]);
    fs.writeFileSync(out,JSON.stringify(report,null,2));
    console.log('SoundFont rating, real-bank audition, approval and both layouts passed');
    await p.evaluate(()=>engine.dispose());
  }finally{await browser?.close();await server.close();fs.rmSync(cacheDir,{recursive:true,force:true});}
})().catch(err=>{console.error(err);process.exitCode=1;});
