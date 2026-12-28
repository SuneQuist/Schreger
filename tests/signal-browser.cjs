// Run node tests/signal-browser.cjs [Vite URL]. Supply CHROMIUM_PATH.
// SCHREGER_TEST_SF3 exercises a second bank. SCHREGER_TRACE_CSV writes raw metrics.
const {chromium}=require('playwright-core');
const assert=require('node:assert/strict');
const fs=require('node:fs');
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  try {
    const page=await browser.newPage();
    const errors=[];
    page.on('pageerror',err=>errors.push(err.message));
    page.on('console',m=>{if(m.type()==='error')console.error(m.text());});
    await page.goto(process.argv[2]||'http://127.0.0.1:5173');
    if(process.env.SCHREGER_TEST_SF3){
      await page.evaluate(()=>{
        const el=document.createElement('input');el.type='file';el.id='bank-test';document.body.appendChild(el);
      });
      await page.locator('#bank-test').setInputFiles(process.env.SCHREGER_TEST_SF3);
    }
    const result=await page.evaluate(async full=>{
      const {AudioEngine}=await import('/src/audio/engine.ts');
      const {createProject,PPQ,gm,parseProject}=await import('/src/core/project.ts');
      const {DEFAULT_ARTICULATION}=await import('/src/core/articulation.ts');
      const {frettedPreset}=await import('/src/core/modelling.ts');
      const {defaultVibration,pickupPreset}=await import('/src/core/physical.ts');
      const {auditionProject,applyColour,analyse,cut}=await import('/src/audio/reference.ts');
      const {inspectStage,stageTiming}=await import('/src/audio/inspection-analysis.ts');
      const {clipAudio}=await import('/src/audio/inspect-render.ts');
      const {velocityProject}=await import('/src/audio/velocity-test.ts');
      const {stereoWav}=await import('/src/export/wav.ts');
      const {defaultProcessing,slapEq,slapCompressor}=await import('/src/core/processing.ts');
      const {readSoundFont}=await import('/src/core/soundfont.ts');
      const {spacePreset}=await import('/src/core/space.ts');
      const {cleanMix}=await import('/src/core/mix.ts');
      const engine=await AudioEngine.create(),rows=[];
      const fixtures={};
      let liveDeltaDb,labDelta;
      const p=createProject(),t=p.tracks[0]; p.bpm=120;p.seed=634;
      t.name='Slap Bass 1';t.id='bass';t.instrument=gm(36,t.name);t.modelling={override:'bass'};
      Object.assign(t.sound,{volume:80,pan:0,reverb:0,chorus:0,echo:0});
      const signal=new AbortController().signal;
      const check=(v,why)=>{if(!v)throw Error(why);};
      const delta=(a,b)=>a.reduce((m,x,i)=>Math.max(m,Math.abs(x-b[i])),0);
      async function run({path='model',harmonics=100,decay=0,pickup=10,velocity=98,key=43,
        gesture='pop',evolving=true,quality='standard',effects=false,compare=false,blend=50,circuit=false,room=false}={}){
        const physical={...frettedPreset('bass'),quality,vibration:evolving?defaultVibration():undefined,
          electronics:circuit?pickupPreset('single'):undefined};
        t.articulation={...DEFAULT_ARTICULATION,enabled:true,variation:0,blend,physical};
        t.notes=[{id:'pop',key,velocity,start:0,duration:Math.round(.448*PPQ),actions:{strike:gesture,mute:'none',transition:'normal',bend:2},
          articulation:gesture,fingering:{string:key<38?3:key<43?1:0}}];
        t.mixEffects=effects?{...cleanMix,model:'amp',cabinet:32,processing:{...defaultProcessing(),eq:slapEq(),compressor:slapCompressor()}}:undefined;
        p.space=room?spacePreset():undefined;
        const s=auditionProject(p,applyColour(t,{harmonics,decay,pickup,hardness:85}),{
          path,mode:'notes',selection:['pop'],seconds:.224,room,key:60,velocity:100,start:0
        });
        if(effects)s.mixEffects={...cleanMix,model:'tape',processing:{...defaultProcessing(true),eq:slapEq(),compressor:slapCompressor()}};
        let trace;
        const wav=await engine.renderWav(s,signal,()=>{},undefined,{seconds:.224,receive:q=>trace=q});
        const data=await wav.arrayBuffer(), pcm=new Int16Array(data,44);
        const first=trace.attacks[0], note=first?.gesture;
        if(path==='model'||path==='current'&&blend===100)check(!trace.sampleAttacks,'Sample present on isolated render');
        if(path==='sample')check(trace.sampleAttacks>0&&!first,'Model leaked into sample');
        else {
          check(note===gesture&&first.velocity===velocity&&first.open+first.fret===key,'Incorrect strike');
          if(key===43)check(first.open===43&&first.fret===0,'Open string changed');
          if(path==='current'&&blend<100)check(trace.sampleAttacks>0,'Missing sample in hybrid');
        }
        check(Math.abs(trace.releaseMs-224)<.6,'Wrong release time');
        if(compare){
          const plain=new Int16Array(await (await engine.renderWav(s,signal,()=>{})).arrayBuffer(),44);
          check(plain.length===pcm.length && delta(plain,pcm)<=1,'Inspection changed the render');
        }
        const decoded=await engine.voiceContext.decodeAudioData(data.slice(0));
        const a=analyse(cut(decoded,0,.224));
        const final=trace.stages.at(-1).audio;
        check(delta(final.getChannelData(0),decoded.getChannelData(0))<.00005,'WAV changes the measured signal');
        if(path==='model'&&compare){
          const project=parseProject(JSON.stringify({...s,name:'Open G2 · Pop test',timeSignature:[4,4]}));
          fixtures['G2-pop.music.json']=JSON.stringify(project,null,2);
          const lab=velocityProject(t,43,'pop','model',true,p.seed);
          lab.masterVolume=s.masterVolume;
          lab.tracks[0].articulation=project.tracks[0].articulation;
          lab.tracks[0].notes=[{...lab.tracks[0].notes[0],velocity:98,duration:t.notes[0].duration}];
          const velocityRender=await engine.renderWav(lab,signal,()=>{});
          const n=2*final.length;
          labDelta=delta(pcm.slice(0,n),new Int16Array(await velocityRender.arrayBuffer(),44));
          check(labDelta<=1,'Velocity test differs at the same velocity, gate and gain');
          const live=await engine.recordWav(project,signal,()=>{});
          const rms=x=>Math.sqrt(x.reduce((sum,v)=>sum+v*v,0)/x.length);
          liveDeltaDb=20*Math.log10(rms(new Int16Array(await live.arrayBuffer(),44,n))/rms(pcm.slice(0,n)));
          check(Math.abs(liveDeltaDb)<.5,'Live capture differs by '+liveDeltaDb+' dB');
        }
        const stages=trace.stages.map(s=>s.name);
        if(effects)for(const name of ['Instrument colour','Instrument studio','Instrument EQ','Instrument compressor','Master colour','Master EQ','Master compressor'])
          check(stages.includes(name),'Missing '+name);
        if(room)check(stages.includes('Recording Space'),'Missing room');
        trace.stages.push({audio:clipAudio([decoded.getChannelData(0),decoded.getChannelData(1)],decoded.sampleRate,0,final.length),
          name:'WAV',releaseMs:trace.releaseMs});
        if(!t.instrument.bankId&&key===43&&velocity===98&&gesture==='pop'&&quality==='standard'&&harmonics===100&&decay===0&&
          pickup===10&&!effects&&!circuit&&path==='model'){
          const name=evolving?'G2-pop-evolving.wav':'G2-pop-classic.wav';
          fixtures[name]=Array.from(new Uint8Array(await stereoWav(trace.stages.at(-1).audio,0).arrayBuffer()));
        }
        for(const stage of trace.stages){
          const onsetMs=stageTiming(stage).onsetMs;
          const options={pitchHz:440*2**((key-69)/12),lowHz:3000,highHz:3300};
          const read=(startMs,endMs,align=true)=>inspectStage(stage,{...options,startMs,endMs,align});
          const all=read(0,224,false), early=read(0,40),sustain=read(80,180);
          check(Number.isFinite(all.level),'Unexpected silence at '+stage.name);
          const upper=first?.partials.reduce((v,m)=>v+(m.hz>=1000?m.energy:0),0);
          const total=first?.partials.reduce((v,m)=>v+m.energy,0);
          const row={bank:t.instrument.bankId?'MuseScore General SF3':'GeneralUser GS SF2',path,
            modelPct:path==='sample'?0:path==='model'?100:blend,gesture:path==='sample'?'bank':gesture,key,velocity,evolving:first?.evolving,
            quality:first&&quality,harmonics:first&&harmonics,decay:first&&decay,pickup:first&&pickup,circuit:first&&circuit,effects,room,
            stage:stage.name,rate:stage.audio.sampleRate,gateMs:trace.releaseMs,sampleAttacks:trace.sampleAttacks,
            modes:first?.modes,highestHz:first?.highestHz,collisions:first?.impacts,initialUpperPct:total?100*upper/total:undefined,
            firstDisplacement:first?.displacement,firstVelocity:first?.speed,riseConstantMs:first?.riseMs,
            mode32Hz:first?.partials.find(m=>m.n===32)?.hz,mode48Hz:first?.partials.find(m=>m.n===48)?.hz,
            onsetMs,level:all.level,peak:20*Math.log10(all.peak),
            centroidHz:all.centroid,above1kPct:100*all.highShare,riseMs:all.riseMs,dropMs:all.dropMs,
            early3kDb:early.bandDb,sustain3kDb:sustain.bandDb,delta3kDb:sustain.bandDb-early.bandDb,edgeSensitive:early.edgeSensitive||sustain.edgeSensitive};
          rows.push(row);
        }
        check(Math.abs(rows.at(-1).centroidHz-a.frames[0].centroid)<5,'Inconsistent analysis');
        return pcm;
      }
      try {
        const a=await run({compare:true});
        const b=await run({path:'current',blend:100});
        check(delta(a,b)<=1,'Current 100% differs from model only with fixed settings');
        const c=await run({path:'sample'}),d=await run({path:'current'});
        check(delta(a,c)>100&&delta(a,d)>100&&delta(c,d)>100,'Routes do not differ');
        await run({path:'current',circuit:true,effects:true,room:true,compare:true});
        if(full){
          for(const evolving of [false,true])for(const path of ['model','current'])
            for(const harmonics of [0,25,50,75,100])if(harmonics!==100||!evolving)await run({path,harmonics,evolving});
          for(const decay of [25,50,75,100])await run({decay});
          for(const pickup of [0,39,70,100])await run({pickup});
          for(const gesture of ['finger','pick','slap'])await run({gesture});
          for(const velocity of [40,75,120])await run({velocity});
          for(const key of [28,38,50,55])await run({key});
          for(const quality of ['eco','high'])await run({quality});
          await run({circuit:true});
        }
        let bankDelta;
        const file=document.querySelector('#bank-test')?.files?.[0];
        if(file){
          const bank=await readSoundFont(file);await engine.importSoundFont(bank);
          t.instrument=engine.presets.find(x=>x.bankId===bank.id&&!x.isDrum&&!x.bankLSB&&!x.bankMSB&&x.program===36);
          check(t.instrument,'Missing second bass preset');
          bankDelta=delta(a,await run());
          check(bankDelta<=1,'Physical route depends on SoundFont');
          check(delta(c,await run({path:'sample'}))>100,'Expected distinct sample');
          check(delta(d,await run({path:'current'}))>100,'Expected distinct blend');
        }
        return {rows,bankDelta,fixtures,labDelta,liveDeltaDb};
      }finally{engine.dispose();}
    },!!process.env.SCHREGER_TRACE_CSV);
    assert.deepEqual(errors,[]);
    const rows=result.rows;
    console.log('Identical-settings velocity test PCM delta', result.labDelta, 'live vs offline RMS dB',result.liveDeltaDb);
    if(process.env.SCHREGER_TRACE_FIXTURES){
      for(const [name,data] of Object.entries(result.fixtures)){
        const path=require('node:path').join(process.env.SCHREGER_TRACE_FIXTURES,name);
        fs.writeFileSync(path,typeof data==='string'?data:Buffer.from(data),{flag:'wx'});
      }
    }
    if(process.env.SCHREGER_TRACE_CSV){
      fs.writeFileSync(process.env.SCHREGER_TRACE_CSV,[Object.keys(rows[0]),...rows.map(r=>Object.values(r)
        .map(n=>Number.isFinite(n)?Number(n.toFixed(5)):n))].map(r=>r.join(',')).join('\n')+'\n');
    }
    console.log(rows.length,'stage readings · maximum bank delta',result.bankDelta);
    console.table(rows.filter(r=>r.stage==='WAV').map(r=>[r.bank,r.path,r.evolving,r.harmonics,r.centroidHz.toFixed(1),r.above1kPct.toFixed(2),r.delta3kDb.toFixed(2)]));
  } finally {await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
