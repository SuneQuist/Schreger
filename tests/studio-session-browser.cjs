// End-to-end test. Optionally writes the A1 timing fixture and three lab renders.
// node tests/studio-session-browser.cjs [Vite URL] [existing empty output directory]
const {chromium}=require('playwright-core');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  try {
    const page=await browser.newPage();
    const errors=[];
    page.on('pageerror',err=>errors.push(err.message));
    await page.goto(new URL('/favicon.ico',process.argv[2]||'http://127.0.0.1:5173').href);
    const data=await page.evaluate(async save=>{
      const {AudioEngine}=await import('/src/audio/engine.ts');
      const {buildPlan,attackVelocity}=await import('/src/audio/plan.ts');
      const {createProject,PPQ,makeTrack,makeNote,gm,parseProject,MEDIA}=await import('/src/core/project.ts');
      const {spacePreset,withPerspective,spaceTail}=await import('/src/core/space.ts');
      const {defaultEnsemble,musicianPreset}=await import('/src/core/musicians.ts');
      const {frettedPreset}=await import('/src/core/modelling.ts');
      const {DEFAULT_ARTICULATION}=await import('/src/core/articulation.ts');
      const {defaultStruck}=await import('/src/core/struck.ts');
      const {stagePositions}=await import('/src/core/stage.ts');
      const {exportMidi}=await import('/src/export/midi.ts');
      const p=createProject(),bass=makeTrack(gm(33,'Electric Bass (finger)')),kit=makeTrack(gm(0,'Standard kit',true));
      p.name='A1 · Studio timing test';
      p.bars=2; p.bpm=120; p.seed=872; p.masterVolume=66; p.tracks=[bass,kit];
      bass.id='bass';kit.id='kit';
      bass.name='A1 · Bass';kit.name='Pulse · Drums';
      bass.articulation={...DEFAULT_ARTICULATION,blend:100,variation:0,physical:frettedPreset('bass')};
      kit.modelling={override:'drums',impacts:{drums:{...defaultStruck('drums'),blend:100,variation:0}}};
      p.ensemble={...defaultEnsemble(4823),amount:100,tightness:84,leader:'kit',kick:true};
      bass.musician={...musicianPreset('jazz'),preset:'custom',sync:87,independence:18,inherit:22,offset:8};
      kit.musician=musicianPreset('funk');
      for (const t of p.tracks) { t.sound.chorus=t.sound.reverb=0; t.sound.volume=94; }
      for(let i=0;i<16;i++){
        const at=i*PPQ/2;
        bass.notes.push({...makeNote(33,at,PPQ/3,i%4===0?105:82),id:'pulse'+i,articulation:'slap'});
        kit.notes.push({...makeNote(i%2?42:36,at,PPQ/4,i%2?72:102),id:'drum'+i});
      }
      bass.notes[0].protected=true;
      p.space=stagePositions(p,spacePreset('jazz'));
      p.space.compensate=true;
      Object.assign(p.space.sources.bass,{x:20,y:33});
      Object.assign(p.space.sources.kit,{x:80,y:26});
      p.space.micBlend=14;
      const json=JSON.stringify(p,null,2);
      const eventInfo=project=>buildPlan(project).events.filter(e=>e.on).map(e=>[e.time,e.key,attackVelocity(e)]);
      const engine=await AudioEngine.create();
      const rms=x=>Math.sqrt(x.reduce((sum,v)=>sum+v*v,0)/x.length);
      const delta=(a,b)=>a.reduce((d,x,i)=>Math.max(d,Math.abs(x-(b[i]??0))),0);
      const encode=blob=>new Promise((resolve,reject)=>{
        const r=new FileReader(); r.onload=()=>resolve(r.result.split(',')[1]); r.onerror=reject; r.readAsDataURL(blob);
      });
      async function render(project,method='renderWav'){
        const blob=await engine[method](project,new AbortController().signal,()=>{});
        const data=await blob.arrayBuffer();
        const pcm=new Int16Array(data,44);
        const rate=new DataView(data).getUint32(24,true);
        const peak=pcm.reduce((n,x)=>Math.max(n,Math.abs(x)),0);
        const level=rms(pcm);
        return {pcm,blob,rate,peak,level};
      }
      try {
        const s=parseProject(json),performed={...s,space:undefined}, original={...performed,ensemble:undefined};
        const dry=await render(original), human=await render(performed), space=await render(s);
        const repeat=await render(parseProject(json));
        const live=await render(s,'recordWav');
        const bypass=await render({...s,space:withPerspective(s.space,'direct')});
        const sample=structuredClone(s);
        delete sample.tracks[0].articulation;
        for(const n of sample.tracks[0].notes) delete n.articulation;
        sample.tracks[1].muted=true;
        const clean=await render({...sample,space:undefined}), processed=await render(sample);
        const muted=structuredClone(s);
        muted.tracks.forEach(t=>t.sound.volume=0);
        const silent=await render(muted);
        muted.space.ambience={kind:'rain',level:78};
        const rain=await render(muted);
        muted.masterVolume=0;
        const zero=await render(muted);
        // Use a single impulse as an audio clip. Both playback paths should
        // apply the same propagation time and pan as an instrument.
        const clip=new AudioBuffer({numberOfChannels:1,length:space.rate,sampleRate:space.rate});
        clip.getChannelData(0)[0]=.6;
        const audio={id:'a',name:'Impulse',volume:85,muted:false,solo:true,sourceSeconds:1,
          clips:[{id:'one',tick:PPQ,offset:0,length:1}],[MEDIA]:{buffer:clip,blob:new Blob()}};
        const place=spacePreset('studio');
        place.early=place.late=0;
        place.sources.a={...s.space.sources.bass,x:8};
        const left=await render({...s,space:place,audioTracks:[audio]});
        place.sources.a.x=92;
        const right=await render({...s,space:place,audioTracks:[audio]});
        const stats=v=>[rms(v.pcm.filter((_,i)=>!(i%2))),rms(v.pcm.filter((_,i)=>i%2))];
        const events=eventInfo(s), base=eventInfo(original);
        const drumNotes=events.filter(e=>e[1]===36);
        const payload=save ? {json, dry:await encode(dry.blob), human:await encode(human.blob),space:await encode(space.blob),
          midi:await encode(new Blob([exportMidi(s,false,true)]))} : undefined;
        return {payload, unchanged:JSON.stringify(p,null,2)===json,
          count:events.length, kicks:drumNotes.length, changed:JSON.stringify(base)!==JSON.stringify(events),
          timingIndependent:JSON.stringify(eventInfo(performed))===JSON.stringify(events),
          rate:space.rate, length:space.pcm.length, expected:2*Math.round((4+Math.max(2,spaceTail(s.space)))*space.rate),
          sameEvents:JSON.stringify(events)===JSON.stringify(eventInfo(parseProject(json))),
          changedSamples:space.pcm.reduce((n,x,i)=>n+Number(x!==repeat.pcm[i]),0),
          peak:space.peak, repeat:delta(space.pcm,repeat.pcm), live:live.level/space.level, bypass:delta(human.pcm,bypass.pcm),
          changes:[delta(human.pcm,dry.pcm),delta(space.pcm,human.pcm),delta(clean.pcm,processed.pcm)],
          muted:silent.peak, rain:rain.peak, masterZero:zero.peak, left:stats(left), right:stats(right),
          levels:[dry.level,human.level,space.level], onset:events.filter(e=>e[1]===33).slice(0,4)};
      } finally {engine.dispose()}
    }, !!process.argv[3]);
    const {payload,...result}=data;
    console.log('Combined session',result);
    assert.deepEqual(errors,[]);
    assert.ok(result.unchanged && result.timingIndependent && result.changed);
    assert.equal(result.count,32);
    assert.equal(result.kicks,8);
    assert.equal(result.length,result.expected);
    assert.equal(result.bypass,0);
    // The model/clock and isolated worklet tests are exact. Summing many
    // native Web Audio paths in different orders can round the last PCM bit.
    assert.equal(result.sameEvents,true);
    assert.ok(result.repeat<=1 && result.changedSamples/result.length<.001);
    assert.ok(result.peak>100 && result.peak<32767 && result.changes.every(n=>n>300));
    assert.ok(Math.abs(result.live-1)<.12);
    assert.ok(result.muted===0 && result.rain>100 && result.masterZero===0);
    assert.ok(result.left[0]>result.left[1] && result.right[0]<result.right[1]);
    if(payload){
      const base=path.join(process.argv[3],'schreger-rc.25-studio');
      fs.writeFileSync(base+'.music.json',payload.json,{flag:'wx'});
      fs.writeFileSync(base+'.mid',Buffer.from(payload.midi,'base64'),{flag:'wx'});
      for(const key of ['dry','human','space'])
        fs.writeFileSync(base+'-'+key+'.wav',Buffer.from(payload[key],'base64'),{flag:'wx'});
    }
  } finally {await browser.close()}
})().catch(err=>{console.error(err);process.exitCode=1});
