// Production UI + AudioWorklet. The WAV reference was rendered independently
// by the study using the same installed bank and the aligned comparison path.
const {openAdvanced}=require('./humanize-launcher.cjs');
const {chromium}=require('playwright-core');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const [url,folder]=process.argv.slice(2),key='music-studio-v1-project';
const read=n=>fs.readFileSync(path.join(folder,n));
const project=read('GU-V.music.json').toString();
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,timeout:140000,
   args:['--disable-gpu','--autoplay-policy=no-user-gesture-required']});
 const p=await browser.newPage({viewport:{width:1600,height:940},serviceWorkers:'block'}),faults=[];
 p.setDefaultTimeout(240000);
 p.on('pageerror',e=>faults.push(e.message));
 const dialog=p.locator('dialog.enhance'),button=name=>dialog.getByRole('button',{name,exact:true});
 const state=()=>p.evaluate(key=>JSON.parse(localStorage.getItem(key)),key);
 const changed=async yes=>p.waitForFunction(({key,yes})=>!!JSON.parse(localStorage.getItem(key)).tracks[0].stringTiming===yes,{key,yes});
 const open=async()=>{
    await p.locator('[title="Ctrl+Right"]').click();
    await openAdvanced(p,'Automatic SoundFont Enhancement');
 };
 try{
  await p.addInitScript(({key,project})=>{
    if(!localStorage.getItem(key))localStorage.setItem(key,project);
    window.AudioContext=class extends window.AudioContext{constructor(o){super({...o,sampleRate:48000})}};
    window.takes=[];window.renders=0;
    new MutationObserver(list=>{
      for(const row of list)for(const el of row.addedNodes)if(el.matches?.('iframe[data-match-trial]'))window.renders++;
    }).observe(document,{childList:true,subtree:true});
    const start=AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start=function(at,...args){
      if(this.context instanceof AudioContext&&this.buffer?.duration>5)window.takes.push({at,buffer:this.buffer,loop:this.loop});
      return start.call(this,at,...args);
    };
  },{key,project});
  await p.goto(url);await open();const before=await state();
  await dialog.getByRole('checkbox',{name:'Loop string comparison'}).check();
  await button('Compare strings').click();
  await button('Cancel phrase').click();
  await button('Compare strings').click();
  await button('Stop phrase').waitFor();
  console.log('Prepared',await p.evaluate(()=>[window.renders,window.takes.length]));
  const measured=await p.evaluate(()=>{
    const slices=window.takes.map(({buffer,at,loop})=>{
       const a=buffer.getChannelData(0),b=buffer.getChannelData(1);
       const pcm=new Int16Array(2*48000);
       for(let i=0;i<48000;i++){
         pcm[2*i]=Math.round(32768*a[i+12000]);pcm[2*i+1]=Math.round(32768*b[i+12000]);
       }
       let s='';const bytes=new Uint8Array(pcm.buffer);
       for(let i=0;i<bytes.length;i+=16000)s+=String.fromCharCode(...bytes.slice(i,i+16000));
       return {at,loop,data:btoa(s)};
    });return slices;
  });
  assert.equal(measured.length,3);assert.equal(new Set(measured.map(x=>x.at)).size,1);
  for(const [i,name] of ['Off','V','W'].entries()){
    assert(measured[i].loop);
    assert(Buffer.from(measured[i].data,'base64').equals(read('GU-'+name+'.wav').subarray(44+48000,44+48000+192000)),name);
  }
  for(const name of ['Preset first','Original','Adjusted']){
    await button(name).click();assert.equal(await button(name).getAttribute('aria-pressed'),'true');
  }
  assert.equal(await dialog.locator('figure svg').count(),3);
  assert.deepEqual(await state(),before);
  console.log('PASS cancellation, synchronized three-way loop, first full second matches each native WAV, no preview writes');
  await button('Stop phrase').click();
  const renders=await p.evaluate(()=>window.renders);
  await button('Compare strings').click();await button('Stop phrase').waitFor();
  assert(renders>=6);assert.equal(await p.evaluate(()=>window.renders),renders);
  await button('Adjusted').click();
  await button('Use Adjusted on track').click();await changed(true); console.log('Timing active');
  assert.deepEqual((await state()).tracks[0].notes,before.tracks[0].notes);
  assert.equal((await state()).tracks[0].stringTiming.frames48,JSON.parse(read('GU-W.music.json')).tracks[0].stringTiming.frames48);
  await button('Close enhancement').click();await p.reload();await open();
  await button('Clear timing').click();await changed(false);console.log('Timing cleared');
  assert.deepEqual((await state()).tracks[0].notes,before.tracks[0].notes);
  await button('Close enhancement').click();await p.keyboard.press('Control+z');await changed(true); console.log('Timing active');
  await p.keyboard.press('Control+Shift+z');await changed(false);console.log('Timing cleared');
  assert.deepEqual(faults,[]);
  console.log('PASS cached replay, explicit approval, project reload, clear, Undo and Redo.');
 }catch(e){console.error(await dialog.innerText({timeout:3000}).catch(()=>''),faults);throw e}
 finally{await browser.close()}
})().catch(err=>{console.error(err);process.exitCode=1});
