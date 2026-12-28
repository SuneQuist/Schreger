// Run node tests/velocity-response-browser.cjs [Vite URL] [optional output directory].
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
    const {DEFAULT_ARTICULATION}=await import('/src/core/articulation.ts');
    const {frettedPreset}=await import('/src/core/modelling.ts');
    const {inspectVelocity,velocityProject}=await import('/src/audio/velocity-test.ts');
    const engine=await AudioEngine.create();
    try {
      const t=createProject().tracks[0];
      t.instrument=gm(33,'Electric Bass (finger)');
      t.name='A1 · Slap';
      t.articulation={...DEFAULT_ARTICULATION,physical:frettedPreset('bass')};
      const project=velocityProject(t,33,'slap','model',true,12345);
      project.name='A1 velocity test';
      const json=JSON.stringify(project,null,2);
      const song=parseProject(json);
      const render=async p=>inspectVelocity(await engine.renderWav(p,new AbortController().signal,()=>{}));
      const {rows,raw,matched}=await render(song);
      const repeat=await render(parseProject(json));
      const live=await inspectVelocity(await engine.recordWav(parseProject(json),new AbortController().signal,()=>{}));
      delete song.tracks[0].articulation.physical.frets;
      const previous=await render(song);
      const encode=blob=>new Promise((resolve,reject)=>{
        const r=new FileReader();
        r.onload=()=>resolve(r.result.split(',')[1]);
        r.onerror=reject;
        r.readAsDataURL(blob);
      });
      const first=await encode(raw);
      return {json,rows,live:live.rows,previous:previous.rows,raw:first,matched:await encode(matched),
        identical:first===await encode(repeat.raw)};
    } finally {engine.dispose()}
  });
  assert.deepEqual(errors,[]);
  assert.ok(data.identical,'repeat raw render must be exact');
  console.table(data.rows.map(({velocity,level,delta,peak},i)=>({
    velocity,level:level.toFixed(2),peak,legacy:data.previous[i].delta.toFixed(2),dynamic:delta.toFixed(2)
  })));
  assert.ok(data.rows.every(row=>row.peak>0 && row.peak<32767));
  assert.ok(data.rows[2].delta<data.rows[5].delta && data.rows[5].delta<data.rows[6].delta);
  assert.ok(data.rows[5].delta-data.rows[2].delta > data.previous[5].delta-data.previous[2].delta);
  const levels=data.live.map((r,i)=>r.level-data.rows[i].level);
  console.log('Live minus offline RMS in dB',levels.map(v=>v.toFixed(3)));
  assert.ok(levels.every(v=>Number.isFinite(v) && Math.abs(v)<2));
  const matched=Buffer.from(data.matched,'base64');
  const rate=matched.readUInt32LE(24);
  const rms=data.rows.map((_,i)=>{
    let sum=0;
    for(let n=i*rate*2;n<(i+1)*rate*2;n++) sum+=matched.readInt16LE(44+2*n)**2;
    return 10*Math.log10(sum/(rate*2*32768**2));
  });
  console.log('Sample rate',rate,'Matched dBFS',rms.map(n=>n.toFixed(3)));
  assert.ok(Math.max(...rms)-Math.min(...rms)<.1);
  if (process.argv[3]) {
    const base=path.join(process.argv[3],'schreger-rc.24-a1');
    fs.writeFileSync(base+'.music.json',data.json,{flag:'wx'});
    fs.writeFileSync(base+'-raw.wav',Buffer.from(data.raw,'base64'),{flag:'wx'});
    fs.writeFileSync(base+'-matched.wav',matched,{flag:'wx'});
  }
 } finally {await browser.close()}
})().catch(err=>{console.error(err);process.exitCode=1});
