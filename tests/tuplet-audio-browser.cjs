// Measure impulse timing on the rendered PCM clock, including a tempo change.
// Requires Playwright Core, Chromium and the usual local Vite test server.
const {chromium}=require('playwright-core');
const assert=require('node:assert/strict');

(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  try {
    const page=await browser.newPage();
    await page.goto(process.argv[2]||'http://127.0.0.1:5173');
    const result=await page.evaluate(async()=>{
      const {AudioEngine}=await import('/src/audio/engine.ts');
      const {createProject,makeNote,PPQ}=await import('/src/core/project.ts');
      const {DEFAULT_ARTICULATION}=await import('/src/core/articulation.ts');
      const engine=await AudioEngine.create();
      const p=createProject(),t=p.tracks[0];
      p.bars=1; p.bpm=137; p.tempoChanges=[{tick:2*PPQ,bpm:109}];
      t.articulation={...DEFAULT_ARTICULATION,blend:100,damping:100,variation:0};
      t.notes=Array.from({length:22},(_,i)=>({...makeNote(40,
        i<12?i*PPQ/6:2*PPQ+(i-12)*PPQ/5,30,110),articulation:'dead'}));
      try {
        const wav=await engine.renderWav(p,new AbortController().signal,()=>{});
        const data=await wav.arrayBuffer();
        const pcm=new Int16Array(data,44);
        const rate=new DataView(data).getUint32(24,true);
        const offsets=t.notes.map((_,i)=>{
          const at=rate*(i<12?i*10/137:120/137+(i-12)*12/109);
          let frame=Math.floor(at);
          while(frame<at+.03*rate && Math.abs(pcm[frame*2])<180)frame++;
          if(frame>=at+.03*rate)throw Error('Missing strike '+i);
          return frame-at;
        });
        // The compressor has a constant lookahead. Measure relative timing
        // independently of this latency, without assuming a sample rate.
        return {rate,count:offsets.length,spreadFrames:Math.max(...offsets)-Math.min(...offsets)};
      } finally {engine.dispose()}
    });
    console.log('Sixteenth triplets and quintuplets across 137 to 109 BPM',result);
    assert.ok(result.spreadFrames<=2);
  } finally {await browser.close()}
})().catch(error=>{console.error(error);process.exitCode=1});
