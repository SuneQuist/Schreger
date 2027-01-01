// Start with a genuine RC62 approval, then add a second eligible note.
// The stale approval must stay inert until the listener accepts one edit.
const {openAdvanced}=require('./humanize-launcher.cjs');
const { chromium }=require('playwright-core');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const [url,folder]=process.argv.slice(2),key='music-studio-v1-project';
const project=JSON.parse(fs.readFileSync(path.join(folder,'GU-W.music.json')));
const notes=project.tracks[0].notes;
delete notes[1].articulation;
notes[2].protected=true;
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,timeout:140000,
   args:['--disable-gpu','--autoplay-policy=no-user-gesture-required']});
 const p=await browser.newPage({viewport:{width:1440,height:840},serviceWorkers:'block'}),faults=[];
 p.setDefaultTimeout(240000);
 p.on('pageerror',e=>faults.push(e.message));
 const dialog=p.locator('dialog.enhance'),button=name=>dialog.getByRole('button',{name,exact:true});
 const state=()=>p.evaluate(key=>JSON.parse(localStorage.getItem(key)),key);
 const changed=async yes=>p.waitForFunction(({key,yes})=>!!JSON.parse(localStorage.getItem(key)).tracks[0].stringTimings===yes,{key,yes});
 try{
  await p.addInitScript(({key,project})=>{
    localStorage.setItem(key,JSON.stringify(project));
    window.AudioContext=class extends window.AudioContext{constructor(o){super({...o,sampleRate:48000})}};
    window.jobs=[];
    const send=Worker.prototype.postMessage;
    Worker.prototype.postMessage=function(data,...args){
      if(['zones','probes','phrase'].includes(data?.type))window.jobs.push([data.type,data.keys?.length??data.notes?.length??data.parts?.length]);
      return send.call(this,data,...args);
    };
  },{key,project});
  await p.goto(url);await p.locator('[title="Ctrl+Right"]').click();
  await openAdvanced(p,'Automatic SoundFont Enhancement');
  const before=await state();
  await dialog.getByRole('checkbox',{name:'Loop string comparison'}).check();
  await button('Recheck phrase').click();
  await dialog.getByText(/Saved timing is inactive/).waitFor();
  await button('Stop phrase').waitFor();
  assert.deepEqual(await state(),before);
  const jobs=await p.evaluate(()=>window.jobs);
  console.log('Worker batches',jobs);
  assert.deepEqual(jobs,[['zones',2],['probes',2],['phrase',2]]);
  await button('Adjusted').click();
  await button('Use Adjusted on track').click();await changed(true);
  const after=await state(),t=after.tracks[0];
  assert.deepEqual(t.notes,before.tracks[0].notes);
  assert.equal(t.stringTiming.note,notes[0].id);assert.equal(t.stringTimings[0].note,notes[1].id);
  await dialog.getByText('Timing active on 2 notes.').waitFor();
  await button('Close enhancement').click();await p.keyboard.press('Control+z');await changed(false);
  assert.deepEqual((await state()).tracks[0],before.tracks[0]);
  await p.keyboard.press('Control+Shift+z');await changed(true);
  assert.deepEqual((await state()).tracks[0],t);assert.deepEqual(faults,[]);
  console.log('PASS stale status, two decisions in one probe batch, protected notes, one undo and redo.',t.stringTiming.frames48,t.stringTimings[0].frames48);
 }catch(e){console.error(await dialog.innerText({timeout:3000}).catch(()=>''),faults);throw e}
 finally{await browser.close()}
})().catch(err=>{console.error(err);process.exitCode=1});
