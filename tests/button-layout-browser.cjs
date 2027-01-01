// node tests/button-layout-browser.cjs url bass.music.json [output.csv] [before]
// Pass "before" only to measure older builds without applying RC61 expectations.
const {advancedTools}=require('./humanize-launcher.cjs');
const {chromium}=require('playwright-core');
const fs=require('node:fs'),assert=require('node:assert/strict');
const [url,project,csv,mode]=process.argv.slice(2);
const before=mode==='before',failures=[],rows=[];
async function inspect(p,width,theme,group,selector){
  const found=await p.locator(selector).evaluateAll(els=>els.filter(b=>b.offsetWidth).map(b=>{
    const f=getComputedStyle(b),box=b.getBoundingClientRect();
    const icon=b.querySelector('svg'),r=icon?.getBoundingClientRect();
    const name=b.getAttribute('aria-label')||b.innerText.trim().replace(/\s+/g,' ');
    const round=n=>Math.round(n*100)/100;
    return {name,font:parseFloat(f.fontSize),weight:+f.fontWeight,line:f.lineHeight,
      height:round(box.height),width:round(box.width),overflow:b.scrollWidth-b.clientWidth,
      pastEdge:box.left<-.5||box.right>innerWidth+.5,
      iconOffset:r?round(Math.abs(r.y+r.height/2-box.y-box.height/2)):'',
      iconWidth:r?round(r.width):''};
  }));
  assert(found.length>0,group+' missing at '+width);
  for(const entry of found){
    rows.push({viewport:width,theme,group,...entry});
    if(before)continue;
    const {name,font,height,overflow,pastEdge,iconOffset}=entry;
    const test=(ok,what)=>{if(!ok)failures.push(width+' '+group+' '+name+' '+what)};
    test(!pastEdge&&overflow<=1,'horizontal clipping '+overflow);
    if(iconOffset!=='')test(iconOffset<=.51,'off-centre SVG '+iconOffset);
    if(group==='Toolbar'||group==='Enhance'||group==='Auto'||group==='Editor'||group==='Playback'||group==='Soundboard'||group==='Actions'){
      test(font>=13,'small label '+font);
      test(height>=30,'short button '+height);
      test(entry.weight===500,'weight '+entry.weight);
    }
    if(group==='Playback'&&['Play','Stop','Voice recorder','Import audio','Loop playback'].includes(name))
      test(iconOffset!=='','missing transport icon');
    if(group==='Mobile')test(height>=38,'touch size '+height);
  }
  if(!before&&width>1050){
    const ref=rows.find(e=>e.viewport===width&&e.theme===theme&&e.group==='Toolbar'&&e.name==='Save');
    assert(ref,'missing toolbar benchmark');
    for(const entry of found){
      if(entry.font!==ref.font||entry.weight!==ref.weight)
        failures.push(width+' '+entry.name+' differs from Save typography');
      if(['Toolbar','Editor','Playback'].includes(group)&&Math.abs(entry.height-ref.height)>.5)
        failures.push(width+' '+entry.name+' differs from Save height');
    }
  }
  if(group==='Enhance'){
    const footer=found.filter(e=>['Advanced settings','Audition note'].includes(e.name));
    assert.equal(footer.length,2);
    if(!before){
      for(const field of ['font','weight','height','width'])if(Math.abs(footer[0][field]-footer[1][field])>1)failures.push(width+' footer mismatched '+field);
      const ref=found.find(e=>['Compare strings','Recheck phrase','Audition phrase'].includes(e.name));
      assert(ref,'missing comparison button in '+found.map(e=>e.name).join(', '));
      for(const field of ['font','weight'])if(ref[field]!==footer[0][field])failures.push(width+' footer differs from phrase '+field);
      if(footer[0].height<ref.height)failures.push(width+' footer smaller than phrase button');
    }
  }
}
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,timeout:120000,args:['--disable-gpu','--autoplay-policy=no-user-gesture-required']});
  const errors=[];
  try{
    for(const compact of [false,true]){
      const p=await browser.newPage({viewport:compact?{width:390,height:780}:{width:1600,height:900},hasTouch:compact,serviceWorkers:'block'});
      p.setDefaultTimeout(60000);
      p.on('pageerror',e=>errors.push(String(e)));
      await p.addInitScript(project=>localStorage.setItem('music-studio-v1-project',project),fs.readFileSync(project,'utf8'));
      await p.goto(url);
      const click=name=>p.getByRole('button',{name,exact:true}).click();
      if(!compact){
        await click('Enable audio');
        await p.locator('.transport-play').waitFor({timeout:150000});
        await p.locator('[title="Ctrl+Right"]').click();
      }else await p.locator('.mobile-header').waitFor();
      for(const [width,height] of compact?[[320,530],[390,840],[710,340],[800,960]]:[[1060,768],[1600,930]]){
        await p.setViewportSize({width,height});
        await p.evaluate(async()=>{await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))});
        for(const theme of ['light','dark']){
          await p.evaluate(t=>document.documentElement.dataset.theme=t,theme);
          const scan=(g,s)=>inspect(p,width,theme,g,s);
          if(compact){
            await scan('Mobile','.mobile-header .mobile-icon,.mobile-track-bar .mini');
            const tops=await p.locator('.mobile-toolbar button').evaluateAll(bs=>bs.map(b=>b.getBoundingClientRect().top));
            if(!before){
              assert.equal(tops.length,8);
              assert.equal(new Set(tops).size,1,'wrapped mobile toolbar at '+width);
            }
            console.log(width,theme,'mobile toolbar rows',new Set(tops).size);
            await click('Settings');
            await p.locator('dialog.mobile-settings .settings-category').filter({hasText:'Instrument'}).first().click();
          }else{
            await scan('Toolbar','.toolbar-actions>button,.toolbar-actions details>summary,.history-controls button,.workspace-switch button,.command-reference-button');
            await scan('Playback','.transport>button');
            await scan('Editor','.instrument-soundboard,.desktop-note-actions,.editor-mode-switch button,.editor-tools button:not(.mini),.composition-trigger,button[aria-label="Humanize"],.enhance-trigger,.auto-trigger');
            await scan('Track icons','.track-reorder,.track-actions button');
          }
          if(!before){
            await advancedTools(p);
            await scan('Humanize','details.composition-tools .tools button');
          }else if(await p.locator('.composition-trigger').isVisible()){
            await click('Composition');
            await scan('Composition','dialog.composition-tools button');
          }
          await click('Automatic SoundFont Enhancement');
          await scan('Enhance','dialog.enhance .content button');
          if(!before){
            const aligned=await p.locator('dialog.enhance [aria-label="String model comparison"]').evaluate(el=>{
              const rects=Array.from(el.children,b=>b.getBoundingClientRect());
              const trigger=el.parentElement.querySelector('button').getBoundingClientRect();
              return rects.length===3&&rects[0].top>=trigger.bottom&&rects.every(r=>Math.abs(r.width-rects[0].width)<=1&&r.top===rects[0].top&&r.height===rects[0].height);
            });
            assert(aligned,'compare strings should have three equal-width options on a dedicated row at '+width);
          }
          await click('Close enhancement');
          if(compact&&!before){
            // Opening Humanize closes the phone's settings dialog.
            await click('Settings');
            await p.locator('dialog.mobile-settings .settings-category').filter({hasText:'Instrument'}).first().click();
          }
          await click('Auto Performance');
          await scan('Auto','dialog.bass-auto footer button,dialog.bass-auto .actions button');
          await click('Close Auto Performance');
          if(compact){
            await p.keyboard.press('Escape');
            if(await p.locator('dialog.mobile-settings[open]').count())await p.keyboard.press('Escape');
            await p.locator('dialog.mobile-settings[open]').waitFor({state:'hidden'});
            await p.locator('.mobile-soundboard').click();
          }else{
            await p.keyboard.press('Control+a');
            await p.locator('.desktop-note-actions').click();
            await scan('Actions','dialog.note-actions button');
            await p.locator('dialog.note-actions').getByRole('button',{name:'Close',exact:true}).click();
            await p.locator('.instrument-soundboard').click();
          }
          await p.locator('dialog.soundboard[open]').waitFor();
          await scan('Soundboard','.board-transport button,.board-history button');
          await click('Close Soundboard');
          await p.locator('dialog.soundboard[open]').waitFor({state:'hidden'});
        }
        console.log('Checked',width,'x',height,'both themes');
      }
      await p.close();
    }
    assert.deepEqual(errors,[]);
    if(csv)fs.writeFileSync(csv,[Object.keys(rows[0]),...rows.map(row=>Object.values(row))].map(row=>row.map(v=>typeof v==='string'?'"'+v.replaceAll('"','""')+'"':String(v)).join(',')).join('\n')+'\n');
    assert.deepEqual([...new Set(failures)],[]);
    console.log(before?'Baseline':'PASS',rows.length,'button measurements in six viewports and two themes.');
  }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
