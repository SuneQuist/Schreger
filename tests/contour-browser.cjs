// Run node tests/contour-browser.cjs [Vite URL] with CHROMIUM_PATH and the prepared default bank.
const {chromium}=require('playwright-core');
const assert=require('node:assert/strict');

(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  try {
    const page=await browser.newPage(), errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto(process.argv[2] || 'http://127.0.0.1:5173');
    const rows=await page.evaluate(async()=>{
      const {AudioEngine}=await import('/src/audio/engine.ts');
      const {buildPlan}=await import('/src/audio/plan.ts');
      const {createProject,PPQ,gm,makeNote}=await import('/src/core/project.ts');
      const {DEFAULT_ARTICULATION}=await import('/src/core/articulation.ts');
      const {newStringModel,withImpact}=await import('/src/core/modelling.ts');
      const {defaultStruck}=await import('/src/core/struck.ts');
      const {defaultSustained,withSustained}=await import('/src/core/sustained.ts');
      const score=createProject(), piano=score.tracks[0], sound={strike:11,ring:9,gain2:6,sampleAttack:-2.1,sampleSustain:1,modelAttack:1.2,modelSustain:-2};
      const cancel=Object.fromEntries(Object.entries(sound).map(([id,value])=>[id,-value]));
      // Same pitch, same channel, two attacks 125 ms apart. Scheduler lookahead
      // must not give the second note's contour to the first note.
      piano.notes=[0,PPQ/4].map((at,i)=>({...makeNote(60,at,PPQ/8),id:'note'+i}));
      const tracks={
        sample:piano,
        hybrid:{...piano,instrument:gm(36,'Slap Bass 1'),
          articulation:{...DEFAULT_ARTICULATION,blend:57,physical:newStringModel('bass')},
          notes:piano.notes.map(n=>({...n,key:43,articulation:'pop'}))},
        struck:withImpact(piano,{...defaultStruck('piano'),blend:100}),
        sustained:withSustained({...piano,instrument:gm(56,'Trumpet')},{...defaultSustained('brass'),blend:100})
      };
      const engine=await AudioEngine.create(), signal=new AbortController().signal;
      try {
        const rate=engine.voiceContext.sampleRate, seconds=.28, rows=[];
        const delta=(a,b,end=a.length)=>a.subarray(0,end).reduce((max,x,i)=>Math.max(max,Math.abs(x-b[i])),0);
        for (const [family,t] of Object.entries(tracks)) {
          async function render(contour,first,second) {
            const notes=t.notes.map((n,i)=>({...n,contour:i ? second : first}));
            const session={...score,tracks:[{...t,notes,contour}]};
            const ons=buildPlan(session,true).events.filter(e=>e.on);
            if (ons.length!==2 || ons[0].touch?.contour || !!ons[1].touch?.contour!==(second===sound || (contour===sound && !second)))
              throw Error(family+' has incorrect note contours in the live plan.');
            const blob=await engine.renderWav(session,signal,()=>{},undefined,undefined,seconds);
            return new Int16Array(await blob.arrayBuffer(),44,2*Math.round(seconds*rate));
          }
          const dry=await render();
          const neutral=await render(sound,cancel,cancel);
          const local=await render(undefined,undefined,sound);
          const shared=await render(sound,cancel);
          rows.push({family,neutral:delta(dry,neutral),first:delta(dry,local,2*Math.round(.1*rate)),
            changed:delta(dry,local),scope:delta(local,shared)});
        }
        return rows;
      } finally {engine.dispose();}
    });
    console.table(rows);
    for(const {family,neutral,first,changed,scope} of rows) {
      assert.ok(neutral<=1,family+' neutral contour changed WAV audio');
      assert.ok(first<=1,family+' contour leaked into the first attack');
      assert.ok(changed>4,family+' contour had no audible effect on the second attack');
      assert.ok(scope<=1,family+' shared and local contours did not agree');
    }
    assert.deepEqual(errors,[]);
  } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
