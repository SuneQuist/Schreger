// Run node tests/string-evolution-browser.cjs [Vite URL] [existing empty output directory].
// Requires the prepared worklet, Playwright Core and CHROMIUM_PATH.
const {chromium}=require('playwright-core');
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');

(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  try {
    const page=await browser.newPage();
    const errors=[];
    page.on('pageerror',err=>errors.push(err.message));
    await page.goto(process.argv[2]||'http://127.0.0.1:5173');
    const data=await page.evaluate(async()=>{
      const {AudioEngine}=await import('/src/audio/engine.ts');
      const {createProject,gm,parseProject}=await import('/src/core/project.ts');
      const {DEFAULT_ARTICULATION,fallbackTechnique}=await import('/src/core/articulation.ts');
      const {frettedPreset}=await import('/src/core/modelling.ts');
      const {defaultVibration,pickupPreset}=await import('/src/core/physical.ts');
      const {inspectVelocity,velocityProject}=await import('/src/audio/velocity-test.ts');
      const engine=await AudioEngine.create();
      try {
        const t=createProject().tracks[0];
        t.instrument=gm(33,'Electric Bass (finger)');
        t.name='G2 · Bass';
        t.articulation={...DEFAULT_ARTICULATION,
          physical:{...frettedPreset('bass'),vibration:defaultVibration()}};
        const project=velocityProject(t,43,'finger','model',true,634);
        project.name='G2 · String techniques';
        project.bpm=120;
        project.bars=4;
        const part=project.tracks[0];
        const gestures=[
          ['finger'],['slap'],['pop'],['pick'],
          ['slap','dead'],['slap','dead',{delay:80}],['slap','dead',{delay:300}],
          ['pick','none',{vibrato:38,onset:90,span:395,rate:6},'bend']
        ];
        part.notes=part.notes.map((note,i)=>{
          const [strike,mute='none',expression,transition='normal']=gestures[i];
          const actions={strike,mute,transition,bend:2,...(expression && {expression})};
          return {...note,id:'gesture-'+i,velocity:100,fingering:{string:0},actions,articulation:fallbackTechnique(actions)};
        });
        const json=JSON.stringify(project,null,2);
        const render=async (p,method='renderWav')=>inspectVelocity(await engine[method](p,new AbortController().signal,()=>{}));
        const encode=file=>new Promise((resolve,reject)=>{
          const r=new FileReader();
          r.onload=()=>resolve(r.result.split(',')[1]);
          r.onerror=reject;
          r.readAsDataURL(file);
        });
        const {raw,matched,rows}=await render(parseProject(json));
        const a=await encode(raw);
        const repeat=await render(parseProject(json));
        const live=await render(parseProject(json),'recordWav');
        const other=parseProject(json);
        other.tracks[0].instrument=gm(34,'Electric Bass (pick)');
        const differentProgram=await render(other);
        const original=parseProject(json);
        delete original.tracks[0].articulation.physical.vibration;
        const old=await render(original);
        const electric=parseProject(json);
        electric.tracks[0].articulation.physical.electronics=pickupPreset('double');
        const humbucker=await render(electric);
        return {json,raw:a,matched:await encode(matched),rows,live:live.rows,old:old.rows,
          pickupChange:a!==await encode(humbucker.raw),
          programIndependent:a===await encode(differentProgram.raw),repeat:a===await encode(repeat.raw)};
      } finally {engine.dispose()}
    });
    assert.deepEqual(errors,[]);
    const a=Buffer.from(data.raw,'base64'), b=Buffer.from(data.matched,'base64');
    const rate=a.readUInt32LE(24);
    const names=['Finger','Slap','Pop','Pick','Dead slap','Mute 80 ms','Mute 300 ms','Bend + vibrato'];
    const rms=(buf,i,start=0,end=1)=>{
      const from=Math.round((i+start)*rate)*2, stop=Math.round((i+end)*rate)*2;
      let energy=0;
      for(let j=from; j<stop; j++) energy+=buf.readInt16LE(44+2*j)**2;
      return Math.sqrt(energy/(stop-from));
    };
    const matched=names.map((_,i)=>20*Math.log10(rms(b,i)/32768));
    console.table(data.rows.map((row,i)=>({
      technique:names[i],peak:row.peak,dBFS:row.level.toFixed(2),matched:matched[i].toFixed(2),
      originalHF:data.old[i].high.toFixed(2),evolvingHF:row.high.toFixed(2),
      liveDelta:(data.live[i].level-row.level).toFixed(3)
    })));
    console.log({rate,repeat:data.repeat,programIndependent:data.programIndependent,pickupChange:data.pickupChange});
    assert.ok(data.repeat && data.programIndependent && data.pickupChange);
    assert.ok(data.rows.every((row,i)=>row.peak>0 && row.peak<32767 && Math.abs(data.live[i].level-row.level)<2));
    assert.ok(data.rows[1].high>data.rows[0].high && data.rows[2].high>data.old[2].high);
    assert.ok(rms(a,4,.045,.075)<rms(a,5,.045,.075)*.25);
    assert.ok(rms(a,5,.14,.24)<rms(a,6,.14,.24)*.05);
    assert.ok(rms(a,6,.4,.55)<rms(a,1,.4,.55)*.05);
    assert.ok(Math.max(...matched)-Math.min(...matched)<.1);
    if(process.argv[3]){
      const base=path.join(process.argv[3],'schreger-rc.26-strings');
      fs.writeFileSync(base+'.music.json',data.json,{flag:'wx'});
      fs.writeFileSync(base+'-raw.wav',a,{flag:'wx'});
      fs.writeFileSync(base+'-matched.wav',b,{flag:'wx'});
    }
  } finally {await browser.close()}
})().catch(err=>{console.error(err);process.exitCode=1});
