// Optional second bank via SCHREGER_TEST_SF3. Uses the local file picker only.
const {chromium}=require('playwright-core');
const assert=require('node:assert/strict');
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  try {
    const page=await browser.newPage();
    const errors=[];
    page.on('pageerror',err=>errors.push(err.message));
    await page.goto(process.argv[2]||'http://127.0.0.1:5173');
    if(process.env.SCHREGER_TEST_SF3){
      await page.evaluate(()=>{
        const el=document.createElement('input');el.type='file';el.id='bank-test';document.body.appendChild(el);
      });
      await page.locator('#bank-test').setInputFiles(process.env.SCHREGER_TEST_SF3);
    }
    const result=await page.evaluate(async()=>{
      const {AudioEngine}=await import('/src/audio/engine.ts');
      const {createProject,makeTrack,makeNote,parseProject,PPQ}=await import('/src/core/project.ts');
      const {defaultSustained,SUSTAINED,withSustained}=await import('/src/core/sustained.ts');
      const {quickActions}=await import('/src/core/articulation.ts');
      const {attacks}=await import('/src/core/expression.ts');
      const {readSoundFont}=await import('/src/core/soundfont.ts');
      const engine=await AudioEngine.create();
      try{
        const p=createProject();
        p.name='Sustained voice test'; p.seed=813; p.bpm=120;p.bars=2;p.masterVolume=55;
        const patch=(bank,program)=>engine.presets.find(x=>x.bankId===bank && !x.isDrum && !x.bankLSB && !x.bankMSB && x.program===program);
        const programs=[40,56,71,73,21,52,81];
        p.tracks=SUSTAINED.map((family,i)=>{
          const t=withSustained(makeTrack(patch(undefined,programs[i])),{...defaultSustained(family),blend:100});
          t.id='voice-'+i;t.modelling.override=family;t.sound.chorus=t.sound.reverb=0;
          t.notes=[{...makeNote(57,i*PPQ,PPQ*.65,99),id:'attack'+i,
            actions:{...quickActions(),expression:{family,attack:attacks[family][1],vibrato:19,tremolo:17}}}];
          return t;
        });
        const rms=a=>Math.sqrt(a.reduce((sum,n)=>sum+n*n,0)/a.length);
        const difference=(a,b)=>a.reduce((m,x,i)=>Math.max(m,Math.abs(x-b[i])),0);
        async function render(method='renderWav'){
          const wav=await engine[method](parseProject(JSON.stringify(p)),new AbortController().signal,()=>{});
          const data=await wav.arrayBuffer();
          const rate=new DataView(data).getUint32(24,true),pcm=new Int16Array(data,44);
          return {pcm,levels:p.tracks.map((_,i)=>rms(pcm.slice(i*rate+800,i*rate+rate*.6)))};
        }
        const model=await render(),live=await render('recordWav');
        const repeat=difference(model.pcm,(await render()).pcm);
        const setBlend=n=>p.tracks.forEach((t,i)=>t.modelling.sustained[SUSTAINED[i]].blend=n);
        setBlend(0);const samples=await render();
        setBlend(45);const mixed=await render();
        let other,secondHybrid;
        const file=document.querySelector('#bank-test')?.files?.[0];
        if(file){
          const bank=await readSoundFont(file);await engine.importSoundFont(bank);
          p.tracks.forEach((t,i)=>{const a=patch(bank.id,programs[i]);if(!a)throw Error('Missing program '+programs[i]);t.instrument=a;});
          secondHybrid=difference(mixed.pcm,(await render()).pcm);
          setBlend(100);other=difference(model.pcm,(await render()).pcm);
        }
        p.tracks.forEach(t=>t.sound.volume=0);
        return {levels:model.levels.map(Math.round),live:live.levels.map((n,i)=>n/model.levels[i]),repeat,other,secondHybrid,
          sampleDelta:difference(samples.pcm,mixed.pcm),modelDelta:difference(model.pcm,mixed.pcm),silence:rms((await render()).pcm)};
      } finally{engine.dispose();}
    });
    console.log('Sustained voices',result);
    assert.deepEqual(errors,[]);
    assert.ok(result.levels.every(n=>n>10));
    assert.ok(result.live.every(r=>Math.abs(1-r)<.08));
    assert.ok(result.repeat<=1 && result.silence===0 && result.sampleDelta>100 && result.modelDelta>100);
    if(process.env.SCHREGER_TEST_SF3) assert.ok(result.other<=1 && result.secondHybrid>100);
  } finally{await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
