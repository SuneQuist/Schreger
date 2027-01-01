// node tests/enhancement-visual-browser.cjs URL study/Enhance
// Uses the supplied GeneralUser exercise. Saves only measurements and raw WAVs.
const {openAdvanced}=require('./humanize-launcher.cjs');
const {chromium}=require('playwright-core');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const [url,folder]=process.argv.slice(2),key='music-studio-v1-project';
const project=fs.readFileSync(path.join(folder,'Example.music.json'),'utf8');
function writeWav(name,data){
  const pcm=Buffer.from(data,'base64'),header=Buffer.alloc(44);
  assert.equal(pcm.length,4*Math.round(48000*2.30));
  header.write('RIFF',0);header.writeUInt32LE(pcm.length+36,4);header.write('WAVEfmt ',8);
  header.writeUInt32LE(16,16);header.writeUInt16LE(1,20);header.writeUInt16LE(2,22);
  header.writeUInt32LE(48000,24);header.writeUInt32LE(48000*4,28);
  header.writeUInt16LE(4,32);header.writeUInt16LE(16,34);
  header.write('data',36);header.writeUInt32LE(pcm.length,40);
  const destination=path.join(folder,name+'.wav');
  const bytes=Buffer.concat([header,pcm]);
  if(fs.existsSync(destination))assert(fs.readFileSync(destination).equals(bytes),'Compare native export '+name);
  else fs.writeFileSync(destination,bytes);
}
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,timeout:120000,
    args:['--disable-gpu','--autoplay-policy=no-user-gesture-required']});
  const p=await browser.newPage({viewport:{width:1600,height:940},serviceWorkers:'block'}),faults=[];
  const dialog=p.locator('dialog.enhance'),button=name=>dialog.getByRole('button',{name,exact:true});
  p.on('pageerror',e=>{faults.push(e.message);console.log(String(e))});p.setDefaultTimeout(180000);
  const state=()=>p.evaluate(key=>JSON.parse(localStorage.getItem(key)),key);
  const wave=dialog.locator('figure[data-zoom]'),records=[];
  async function measure(k,a,b,side=1){
    await p.waitForFunction(k=>window.takes.length>=k+2,k);
    await wave.waitFor();
    assert.equal(await wave.locator('svg').count(),3);
    const result=await p.evaluate(({k,side})=>{
      const a=window.takes[k],b=window.takes[k+side],pcm=[],rms=[],data=[];
      for(const take of [a,b]){
        const left=take.buffer.getChannelData(0),right=take.buffer.getChannelData(1);
        const values=new Int16Array(left.length*2);
        let power=0;
        for(let i=0;i<left.length;i++){
          values[i*2]=left[i]*32768;values[i*2+1]=right[i]*32768;
          power+=left[i]*left[i]+right[i]*right[i];
        }
        let text='';
        const bytes=new Uint8Array(values.buffer);
        for(let i=0;i<bytes.length;i+=16384)text+=String.fromCharCode(...bytes.subarray(i,i+16384));
        pcm.push(btoa(text));rms.push(Math.sqrt(power/values.length));data.push(values);
      }
      const gains=rms.map(x=>Math.min(...rms)/x);
      let residual=0,base=0,loudest=0,when=0;
      for(let from=0;from<data[0].length;from+=9600){
        let diff=0;
        for(let i=from;i<Math.min(from+9600,data[0].length);i++){
          const x=data[0][i]*gains[0],y=data[1][i]*gains[1];
          diff+=(x-y)**2;base+=x*x;
        }
        residual+=diff;
        if(diff>loudest){loudest=diff;when=from/96000;}
      }
      return {together:a.at===b.at,pcm,rms,gains,db:residual?10*Math.log10(residual/base):null,when};
    },{k,side});
    assert(result.together);
    const {pcm,...stats}=result;
    const displayed=await wave.getAttribute('data-db');
    const caption=await wave.locator('figcaption').innerText();
    if(a){
      assert(result.db!==null&&displayed!==null&&Math.abs(Number(displayed)-result.db)<1e-8);
      assert(caption.includes(result.when.toFixed(2)+'–'));
      writeWav(a,pcm[0]);writeWav(b,pcm[1]);
    }else{
      assert.equal(pcm[0]===pcm[1],true);assert.equal(displayed,null);
      assert.match(caption,/Both takes are identical/);
    }
    const row={first:a??'Bypassed',second:b??'Bypassed',...stats,zoom:+await wave.getAttribute('data-zoom'),caption};
    records.push(row);
    console.log('PASS',row.first,row.second,'frames and residual',JSON.stringify(row));
  }
  async function layout(widths=[1600]){
    for(const theme of ['light','dark'])for(const width of widths){
      await p.setViewportSize({width,height:width<450?550:840});
      const result=await dialog.evaluate((root,theme)=>{
        document.documentElement.dataset.theme=theme;
        const body=root.querySelector('.content'),expected=document.createElement('span');
        expected.style.backgroundColor='var(--panel)';body.append(expected);
        const correct=getComputedStyle(root).backgroundColor===getComputedStyle(expected).backgroundColor;
        expected.remove();body.scrollTop=body.scrollHeight;
        const box=root.querySelector('header button').getBoundingClientRect();
        const clipped=Array.from(body.querySelectorAll('button,select,svg')).some(x=>x.scrollWidth>x.clientWidth+1);
        return {correct,close:box.top>0&&box.bottom<innerHeight,overflow:body.scrollWidth>body.clientWidth+1,clipped};
      },theme);
      assert.deepEqual(result,{correct:true,close:true,overflow:false,clipped:false},theme+' '+width+' '+JSON.stringify(result));
    }
    console.log('PASS sizes',widths,'and both themes');
  }
  try{
    await p.addInitScript(({key,project})=>{
      if(!localStorage.getItem(key))localStorage.setItem(key,project);
      window.AudioContext=class extends window.AudioContext{constructor(o){super({...o,sampleRate:48000})}};
      window.takes=[];
      const start=AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start=function(at,...args){
        if(this.context instanceof AudioContext&&this.buffer?.duration>2.2&&this.buffer.duration<2.4)window.takes.push({at,buffer:this.buffer,loop:this.loop});
        return start.call(this,at,...args);
      };
    },{key,project});
    const resp=await p.goto(url);console.log('Production preview ready',resp.status());assert.equal(resp.status(),200);
    await p.locator('[title="Ctrl+Right"]').click();
    await openAdvanced(p,'Automatic SoundFont Enhancement');
    const before=await state();
    console.log('Testing saved profile from cold engine');
    await button('Audition phrase').click();
    await measure(0,'Original','Enhanced');
    await button('Audition phrase').waitFor();
    await layout();
    await button('Compare strings').click();
    await p.waitForFunction(()=>takes.length===5);
    await measure(2,'Strings-original','Strings-preset',2);
    await button('Existing model').click();
    await measure(2,'Strings-original','Strings-existing',1);
    await button('Preset first').click();
    assert((await dialog.innerText()).includes('Above 1 kHz'));
    await button('Compare strings').waitFor();
    await layout();
    assert.deepEqual(await state(),before);
    await dialog.getByRole('checkbox',{name:'Loop string comparison'}).check();
    await button('Compare strings').click();
    await button('Stop phrase').waitFor();
    await button('Original').click();
    assert.equal(await button('Original').getAttribute('aria-pressed'),'true');
    assert(await p.evaluate(()=>takes.length===8&&takes.slice(5).every(t=>t.loop)));
    await button('Stop phrase').click();
    assert.deepEqual(await state(),before);
    const slider=dialog.getByRole('slider',{name:'Enhancement amount'});
    await slider.press('Home');
    await wave.waitFor({state:'hidden'});
    await button('Audition phrase').click();
    await measure(8);
    await button('Audition phrase').waitFor();
    await layout();
    await button('Close enhancement').click();
    // On compact layouts the editor control is remounted in the Settings dialog.
    await p.setViewportSize({width:320,height:550});
    await p.getByRole('button',{name:'Settings',exact:true}).click();
    await p.locator('dialog.mobile-settings .settings-category').filter({hasText:'Instrument'}).first().click();
    await openAdvanced(p,'Automatic SoundFont Enhancement');
    for(const action of ['bypass','model','normal']){
      if(action==='normal')await slider.press('End');
      const control=button(action==='model'?'Compare strings':'Audition phrase');
      await control.click();
      await wave.waitFor();
      await control.waitFor();
      await layout([320,390,800]);
    }
    await button('Compare strings').click();
    await button('Preset first').click();
    await button('Use Preset first on track').click();
    await p.waitForFunction(k=>JSON.parse(localStorage.getItem(k)).tracks[0].articulation?.physical?.presetFirst===true,key);
    assert.deepEqual((await state()).tracks[0].notes,before.tracks[0].notes);
    await button('Close enhancement').click();
    await p.reload();
    await p.getByRole('button',{name:'Settings',exact:true}).waitFor();
    assert.equal((await state()).tracks[0].articulation.physical.presetFirst,true);
    console.log('PASS three synchronized alternatives, explicit preset-first approval and reload.');
    assert.deepEqual(faults,[]);
    fs.writeFileSync(path.join(folder,'Measured.json'),JSON.stringify(records,null,2)+'\n');
    console.log('PASS 24 layouts, light and dark. Loop, A/B, natural end, zero-amount bypass, UI changes clear chart, no preview writes.');
  }catch(e){console.error(await dialog.innerText({timeout:2000}).catch(()=>''));throw e}
  finally{await browser.close()}
})().catch(err=>{console.error(err);process.exitCode=1});
