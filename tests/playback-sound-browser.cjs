// node tests/playback-sound-browser.cjs <production URL> <GU-Carry.music.json>
const {chromium}=require('playwright-core');
const fs=require('node:fs'),assert=require('node:assert/strict');
const [url,fixture]=process.argv.slice(2),key='music-studio-v1-project';
(async()=>{
 const b=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,timeout:120000,args:['--disable-gpu','--autoplay-policy=no-user-gesture-required']});
 try{
  const p=await b.newPage({viewport:{width:1600,height:940},serviceWorkers:'block'}),errors=[];
  p.setDefaultTimeout(75000);p.on('pageerror',e=>errors.push(String(e)));
  const project=JSON.parse(fs.readFileSync(fixture));
  project.bars=32;const bass=project.tracks[0],other=structuredClone(bass);
  other.id='other'; other.name='Second instrument';
  other.instrument={...bass.instrument,name:'Fingered Bass',program:33};
  other.notes=other.notes.map((n,i)=>({...n,id:'other-'+i})); project.tracks.push(other);
  await p.addInitScript(({key,project})=>{
    if(!localStorage.getItem(key))localStorage.setItem(key,JSON.stringify(project));
    window.AudioContext=class extends window.AudioContext{constructor(options){super({...options,sampleRate:48000})}};
  },{key,project});
  await p.goto(url);
  const menu=p.getByRole('combobox',{name:'Playback sound',exact:true});
  const button=name=>p.getByRole('button',{name,exact:true});
  const projectData=()=>p.evaluate(key=>JSON.parse(localStorage.getItem(key)),key);
  await menu.waitFor();const before=await projectData();
  assert.equal(await menu.inputValue(),'tuned');
  assert.deepEqual(await menu.locator('option').allTextContents(),['Toned','Normal','Bare']);
  await menu.selectOption('bare');
  for(const width of [320,390,800,1024,1600]){
    await p.setViewportSize({width,height:820});
    await p.waitForTimeout(260);
    await menu.waitFor();
    assert.equal(await menu.inputValue(),'bare');
    const box=await menu.boundingBox();
    assert(box && box.width>=107&&box.x>=0&&box.x+box.width<=width+1,JSON.stringify({width,box}));
    assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    console.log('PASS',width,'px · monitor control width',box.width);
  }
  await button('Enable audio').click();
  await button('Play').click();await button('Pause').waitFor();
  const clock=async()=>p.locator('.clock').evaluate(el=>{const [m,s]=el.textContent.trim().split(':');return +m*60+Number(s)});
  await p.waitForFunction(()=>Number(document.querySelector('.clock').textContent.split(':')[1])>1.3);
  const previous=await clock();
  await menu.selectOption('tuned');
  await button('Pause').waitFor();
  await p.waitForFunction(()=>!document.querySelector('[aria-label="Playback sound"]').disabled);
  assert((await clock())>=previous-.1);
  await menu.selectOption('normal');await button('Pause').waitFor();
  await p.waitForFunction(()=>!document.querySelector('[aria-label="Playback sound"]').disabled);
  await menu.selectOption('bare');await button('Pause').waitFor();
  await button('Pause').click();assert((await clock())>=previous-.1);
  assert.deepEqual(await projectData(),before);
  console.log('PASS toggling during song playback resumes at marker, pause and live transport preserve project.');
  if(!await p.locator('.instrument-soundboard').isVisible())await p.keyboard.press('Control+ArrowRight');
  await p.locator('.instrument-soundboard').click();
  const board=p.locator('dialog.soundboard');
  const global=board.getByRole('combobox',{name:'Song sound',exact:true});
  assert.equal(await global.inputValue(),'bare');
  const local=board.getByRole('combobox',{name:'Listen to',exact:true});
  assert.equal(await local.inputValue(),'tuned');
  const colors=await board.evaluate(b=>['.listen','.hardware-module'].map(s=>getComputedStyle(b.querySelector(s)).backgroundColor));
  assert.equal(colors[0],colors[1]);
  await local.selectOption('normal');await global.selectOption('tuned');
  assert.equal(await local.inputValue(),'normal');
  await board.getByRole('button',{name:'Close Soundboard'}).click();
  assert.equal(await menu.inputValue(),'tuned');
  await menu.selectOption('bare');assert.deepEqual(await projectData(),before);
  await p.reload();await menu.waitFor();assert.equal(await menu.inputValue(),'tuned');
  assert.deepEqual(await projectData(),before);assert.deepEqual(errors,[]);
  console.log('PASS synchronized song control, independent A/B, neutral matching backgrounds and non-persistent listening mode.');
 }finally{await b.close()}
})().catch(err=>{console.error(err);process.exitCode=1});
