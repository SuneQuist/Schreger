// CHROMIUM_PATH=/path/to/chrome node tests/gesture-routing-browser.cjs http://127.0.0.1:5811/ Pop.music.json second.sf2 out
// The imported GM bank needs programs 36 and 37. Only the test that explicitly
// rebinds the offset uses the stock correction on the imported bank.
const {chromium}=require('playwright-core');
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const [url,project,soundFont,out]=process.argv.slice(2);
fs.mkdirSync(out,{recursive:true});
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,args:['--autoplay-policy=no-user-gesture-required']});
  try{
    const page=await browser.newPage({serviceWorkers:'block'}), errors=[];
    page.on('pageerror',err=>errors.push(String(err)));
    page.on('console',m=>{if(m.type()==='error')console.error(m.text().slice(0,200));});
    await page.route('**/routing-test.sf2',req=>req.fulfill({path:soundFont,contentType:'application/octet-stream'}));
    await page.goto(new URL('/package.json',url).href);
    await page.evaluate(async raw=>{
      window.AudioContext=class extends window.AudioContext {constructor(o){super({...o,sampleRate:48000});}};
      const {AudioEngine}=await import('/src/audio/engine.ts');
      const {soundFontId}=await import('/src/core/soundfont.ts');
      const {parseProject,patchId}=await import('/src/core/project.ts');
      const {auditionProject}=await import('/src/audio/reference.ts');
      const engine=await AudioEngine.create();
      const blob=await (await fetch('/routing-test.sf2')).blob();
      const second=await soundFontId(await blob.arrayBuffer());
      await engine.importSoundFont({id:second,name:'Routing test',data:blob});
      const meter=engine.voiceContext.createAnalyser();
      meter.fftSize=8192;
      engine.limiter.connect(meter);
      const samples=new Float32Array(meter.fftSize);
      const levels=async(ticks=14)=>{
        let peak=0;
        for(let i=0;i<ticks;i++){
          await new Promise(resolve=>setTimeout(resolve,30));
          meter.getFloatTimeDomainData(samples);
          for(const s of samples)peak=Math.max(peak,Math.abs(s));
        }
        return peak;
      };
      // Observe real calls to InstrumentRoutes while preserving their return
      // values. Each offline renderer gets its own synth and channel map.
      const scopes=new WeakMap(), configure=AudioEngine.prototype.configure;
      let hits=[];
      AudioEngine.prototype.configure=function(bank,channel,track,...args){
        if(!scopes.has(bank)){
          const ids=new Map();
          scopes.set(bank,ids);
          const routes=bank.routes, shape=routes.shape;
          routes.shape=function(ch,key,voice,...args){
            if(voice.stroke?.kind==='pop')hits.push({id:ids.get(ch),key,strike:voice.touch?.contour?.strike??0,
              attenuation:voice.attenuation,sampleOnly:!!voice.stroke.sampleOnly});
            return shape.call(this,ch,key,voice,...args);
          };
        }
        scopes.get(bank).set(channel,patchId(track.instrument));
        return configure.call(this,bank,channel,track,...args);
      };
      const offset=parseProject(raw).tracks[0].gestureTones.pop;
      window.testCase=async({mode,threshold=100,fade=0,bank='stock',velocity=98})=>{
        const song=parseProject(raw), t=song.tracks[0];
        const id=bank==='stock'?'generaluser':second;
        const presets=engine.library.find(b=>b.id===id).presets;
        const gm=program=>presets.find(p=>p.program===program&&!p.isDrum&&!p.bankMSB&&!p.bankLSB);
        if(!gm(36)||!gm(37))throw Error('Missing GM bass presets');
        t.instrument=gm(36);
        if(bank==='rebound')t.gestureTones.pop.patch=patchId(t.instrument);
        if(mode)t.variation={mode,threshold,fade,alternate:{name:gm(37).name,program:37,bankMSB:0,bankLSB:0}};
        const written=t.notes.find(n=>n.key===43&&n.start===8645);
        written.velocity=velocity;
        const pair=mode==='roundRobin';
        const selection=[written.id];
        if(pair)selection.push(t.notes.find(n=>n.key===43&&n.start===9594).id);
        const seconds=pair?.665:.224;
        const crop=score=>auditionProject(score,score.tracks[0],{mode:'notes',selection,path:'current',
          key:written.key,velocity,seconds,room:false,master:false,projectTiming:true});
        const session=crop(song),track=session.tracks[0],note=track.notes[0];
        const correction=track.gestureTones.pop.patch;
        const expectedStrike=offset.contour.strike;
        const reload=crop(parseProject(JSON.stringify(song)));
        const dry=structuredClone(session);
        delete dry.tracks[0].gestureTones;
        const preview=[];
        for(let i=0;i<(mode==='roundRobin'?2:1);i++){
          hits=[];
          engine.preview(track,note.key,note.velocity,'pop',note.fingering?.string,false,note.actions,session,note);
          preview.push({peak:await levels(),hits});
          engine.stopPreview();
        }
        hits=[];
        if(!await engine.play(session,()=>{},{loop:false,metronome:false,editVelocities:true}))throw Error('Playback cancelled');
        const scheduled={hits,peak:await levels(pair?27:14)};
        engine.stop();
        const render=async project=>{
          hits=[];
          const wav=await engine.renderWav(project,new AbortController().signal,()=>{},undefined,undefined,seconds);
          const data=new Uint8Array(await wav.arrayBuffer()), signal=new Int16Array(data.buffer,44);
          let peak=0;
          for(const s of signal)peak=Math.max(peak,Math.abs(s)/32768);
          let bytes='';
          for(let i=0;i<data.length;i+=32768)bytes+=String.fromCharCode(...data.subarray(i,i+32768));
          return {hits,peak,bytes:btoa(bytes)};
        };
        const before=await render(dry),after=await render(session),reopened=await render(reload);
        return {correction,expectedStrike,primary:patchId(gm(36)),alternate:patchId(gm(37)),
          preview,scheduled,before,after,reopened};
      };
      window.finish=()=>engine.dispose();
    },fs.readFileSync(project,'utf8'));
    const rows=[];
    for(const settings of [
      {name:'primary'},
      {name:'threshold',mode:'velocity',threshold:95},
      {name:'fade-primary',mode:'velocity',fade:16},
      {name:'fade-alternate',mode:'velocity',fade:16,velocity:101},
      {name:'round-robin',mode:'roundRobin'},
      {name:'different-bank',bank:'foreign'},
      {name:'rebound-fade',bank:'rebound',mode:'velocity',fade:16}
    ]){
      const row=await page.evaluate(settings=>window.testCase(settings), settings);
      const {primary,alternate,correction,expectedStrike,preview,scheduled,before,after,reopened}=row;
      const dominant=settings.mode==='velocity'&&(settings.velocity??98)>=(settings.threshold??100)?alternate:primary;
      const branches=settings.fade||settings.mode==='roundRobin'?[primary,alternate]:[dominant];
      const check=(take,ids,enabled=true)=>{
        assert.ok(take.peak>0,settings.name+' silent');
        assert.deepEqual(take.hits.map(h=>h.id).sort(),[...ids].sort(),settings.name+' preset mismatch');
        for(const h of take.hits)assert.equal(h.strike,enabled&&h.id===correction?expectedStrike:0,settings.name+' wrong gesture');
      };
      preview.forEach((take,i)=>check(take,[i?alternate:dominant]));
      for(const take of [scheduled,before,after,reopened]){
        check(take,branches,take!==before);
        for(const h of take.hits)assert.equal(h.sampleOnly,!!settings.fade&&h.id!==dominant);
      }
      assert.equal(after.bytes===reopened.bytes,true,settings.name+' reload changed WAV');
      const a=Buffer.from(after.bytes,'base64'),b=Buffer.from(before.bytes,'base64');
      assert.equal(a.length,b.length);
      let count=0,total=0;
      for(let i=44;i<a.length;i+=2){
        const d=(a.readInt16LE(i)-b.readInt16LE(i))/32768;
        count+=Number(d!==0);
        total+=d*d;
      }
      assert.equal(count>0,branches.includes(correction),settings.name+' unexpected PCM result');
      fs.writeFileSync(path.join(out,settings.name+'-off.wav'),b);
      fs.writeFileSync(path.join(out,settings.name+'-on.wav'),a);
      delete before.bytes; delete after.bytes; delete reopened.bytes;
      const stats={changedSamples:count,pcmDifferenceRMS:Math.sqrt(total/((a.length-44)/2)),reloadIdentical:true};
      rows.push({settings,...stats,...row});
      console.log('PASS',settings.name,JSON.stringify(stats));
      fs.writeFileSync(path.join(out,'routing.json'),JSON.stringify(rows,null,2)+'\n');
    }
    await page.evaluate(()=>window.finish());
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
