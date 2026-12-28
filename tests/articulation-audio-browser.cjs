// Optional Vite integration test. Install Playwright Core and set CHROMIUM_PATH.
// SCHREGER_TEST_SF3 optionally supplies a second local bank for the same test.
const {chromium}=require('playwright-core');
const assert=require('node:assert/strict');

(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  try {
    const page=await browser.newPage();
    const errors=[];
    page.on('pageerror',e=>{errors.push(e.message); console.error(e.message)});
    page.on('console',m=>{if(m.type()==='log' && m.text().startsWith('Probe'))console.log(m.text())});
    await page.goto(process.argv[2]||'http://127.0.0.1:5173');
    const sf3=process.env.SCHREGER_TEST_SF3;
    if(sf3)await page.route('**/fixture.sf3',r=>r.fulfill({path:sf3}));
    const data=await page.evaluate(async useSF3=>{
      const { AudioEngine }=await import('/src/audio/engine.ts');
      const { createProject, makeNote, PPQ, MEDIA }=await import('/src/core/project.ts');
      const { DEFAULT_ARTICULATION }=await import('/src/core/articulation.ts');
      const { cleanMix }=await import('/src/core/mix.ts');
      const p=createProject(),t=p.tracks[0];
      p.bars=1;p.bpm=120;p.seed=61;
      t.id='test'; t.instrument.program=33;
      t.articulation={...DEFAULT_ARTICULATION,blend:100};
      t.sound.reverb=0;
      const strokes=['slap','hammer','pull','slide','finger','pick','tap','dead','pop','palmMute','dead','dead'];
      t.notes=strokes.map((articulation,i)=>({...makeNote([40,44,41,49,43,43,43,40,43,40,40,40][i],i*PPQ/6,PPQ/6,104),id:'note'+i,articulation}));
      const engine=await AudioEngine.create();
      const rms=s=>Math.sqrt(s.reduce((a,x)=>a+x*x,0)/s.length);
      const difference=(a,b)=>a.reduce((m,x,i)=>Math.max(m,Math.abs(x-b[i])),0);
      async function render(method='renderWav'){
        const blob=await engine[method](p,new AbortController().signal,()=>{});
        const data=await blob.arrayBuffer();
        const pcm=new Int16Array(data,44);
        const rate=new DataView(data).getUint32(24,true);
        if(pcm.length!==rate*8)throw Error('Incorrect stereo WAV length');
        const levels=strokes.map((_,i)=>Math.round(rms(pcm.slice(Math.round(i*rate/6),Math.round((i+1)*rate/6)))));
        console.log('Probe '+method+' '+levels.join(' '));
        return {pcm,levels,rate};
      }
      try {
        const {pcm:dry,levels}=await render();
        const repeat=difference(dry,(await render()).pcm);
        const normalPatch=t.instrument;
        t.instrument={...t.instrument,program:16};
        const independent=difference(dry,(await render()).pcm);
        let otherBank;
        if(useSF3){
          const {soundFontId}=await import('/src/core/soundfont.ts');
          const data=await (await fetch('/fixture.sf3')).blob();
          const id=await soundFontId(await data.arrayBuffer());
          await engine.importSoundFont({id,name:'Local SF3',data});
          t.instrument=engine.presets.find(x=>x.bankId===id&&!x.isDrum&&!x.bankMSB&&!x.bankLSB&&x.program===0);
          otherBank=difference(dry,(await render()).pcm);
        }
        t.instrument=normalPatch;
        t.mixEffects={...cleanMix,model:'amp',drive:38,blend:40,body:30,room:20,noise:30};
        const wet=await render();
        const live=await render('recordWav');
        const ratios=wet.levels.map((v,i)=>live.levels[i]/v);
        const wetChange=difference(dry,wet.pcm);
        t.mixEffects=undefined;
        t.articulation.blend=55;
        const hybrid=difference(dry,(await render()).pcm);
        t.articulation.enabled=false;
        const bypass=(await render()).pcm;
        const saved=t.notes;
        t.notes=t.notes.map(({articulation,...n})=>n);
        const normal=(await render()).pcm;
        const baseline=rms(normal);
        const bypassError=Math.abs(baseline-rms(bypass))/baseline;
        t.notes=saved;
        t.articulation={...DEFAULT_ARTICULATION,blend:100};
        t.sound.volume=0;
        const muted=rms((await render()).pcm);
        // Add a panned test impulse and verify that the offline graph includes
        // the independently scheduled, trimmed audio lane as well as MIDI.
        const buffer=new AudioBuffer({length:44100,sampleRate:44100,numberOfChannels:2});
        buffer.getChannelData(1).fill(.07,22050);
        p.audioTracks=[{id:'audio',volume:100,muted:false,solo:false,name:'Fixture',
          sourceSeconds:1,clips:[{id:'part',tick:PPQ,offset:.5,length:.2}],[MEDIA]:{buffer}}];
        const {pcm:clip,rate}=await render();
        const clipLevel=rms(clip.slice(rate,Math.floor(rate*1.35)));
        const lead=rms(clip.slice(0,rate));
        p.audioTracks=undefined;
        const cancel=new AbortController();
        const cancelled=await engine.renderWav(p,cancel.signal,()=>cancel.abort()).then(()=>false,e=>e.name==='AbortError');
        return {levels,repeat,independent,otherBank,wetChange,ratios,hybrid,baseline,bypassError,muted,clipLevel,lead,cancelled};
      } finally {engine.dispose()}
    },!!sf3);
    console.log('WAV results',data);
    assert.ok(data.levels.every(x=>x>20));
    assert.equal(data.repeat,0);
    assert.equal(data.independent,0);
    if(sf3)assert.equal(data.otherBank,0);
    assert.ok(data.wetChange>25&&data.hybrid>25&&data.baseline>20);
    assert.ok(data.ratios.every(x=>x>.78&&x<1.25));
    assert.ok(data.bypassError<.03);
    assert.equal(data.muted,0);
    assert.ok(data.clipLevel>100&&data.lead===0);
    assert.ok(data.cancelled);
    assert.deepEqual(errors,[]);
    console.log('Articulation WAV, deterministic render, bank switch, hybrid, inserts, gain, bypass, audio clips and cancellation passed');
  } finally {await browser.close()}
})().catch(error=>{console.error(error);process.exitCode=1});
