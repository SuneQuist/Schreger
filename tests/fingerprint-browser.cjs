// Run node tests/fingerprint-browser.cjs [Vite URL] with CHROMIUM_PATH and the prepared default bank.
const {chromium}=require('playwright-core');
const assert=require('node:assert/strict');

(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  try {
    const page=await browser.newPage(), errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto(process.argv[2] || 'http://127.0.0.1:5173',{waitUntil:'domcontentloaded',timeout:90000});
    const results=await page.evaluate(async()=>{
      const {AudioEngine}=await import('/src/audio/engine.ts');
      const {buildPlan}=await import('/src/audio/plan.ts');
      const {createProject,PPQ,gm,makeNote}=await import('/src/core/project.ts');
      const {neutralExcitation}=await import('/src/core/fingerprint.ts');
      const {DEFAULT_ARTICULATION}=await import('/src/core/articulation.ts');
      const {newStringModel,withImpact}=await import('/src/core/modelling.ts');
      const {defaultStruck}=await import('/src/core/struck.ts');
      const {defaultSustained,withSustained}=await import('/src/core/sustained.ts');
      const score=createProject(), piano=score.tracks[0];
      // Two attacks on the same channel and key. The second arrives after
      // 125 ms and is soft enough to reveal velocity sensitivity.
      piano.notes=[0,PPQ/4].map((at,i)=>({...makeNote(60,at,PPQ/5),id:'note'+i,velocity:i?61:92}));
      const tracks={
        sample:piano,
        hybrid:{...piano,instrument:gm(36,'Slap Bass 1'),
          articulation:{...DEFAULT_ARTICULATION,blend:57,physical:newStringModel('bass')},
          notes:piano.notes.map(n=>({...n,key:43,articulation:'pop'}))},
        struck:withImpact(piano,{...defaultStruck('piano'),blend:100}),
        sustained:withSustained({...piano,instrument:gm(56,'Trumpet')},{...defaultSustained('brass'),blend:100})
      };
      const excitation={blend:86,grip:69,width:25,angle:71,pull:83,speed:82,friction:73,residual:39,stiffness:87};
      // Excitation is stored as offsets on notes, while a note fingerprint
      // replaces the instrument profile outright.
      const offsets=Object.fromEntries(Object.entries(excitation).map(([k,v])=>[k,v-neutralExcitation[k]]));
      const engine=await AudioEngine.create(), signal=new AbortController().signal;
      try {
        const rate=engine.voiceContext.sampleRate, seconds=.255, rows=[], variation={};
        const delta=(a,b,end=a.length)=>a.subarray(0,end).reduce((max,x,i)=>Math.max(max,Math.abs(x-b[i])),0);
        for(const [family,track] of Object.entries(tracks)) {
          // A body mode learned one octave below this note. With full
          // tracking it lands directly on the played fundamental.
          const key=track.notes[0].key-12;
          const mode={key,hz:440*2**((key-69)/12),db:10,q:5,decay:42,follow:100,sensitivity:95};
          const fingerprint={blend:83,count:1,keys:[key],modes:[mode]};
          const shared={excitation,fingerprint}, isolated={excitation:offsets,fingerprint};
          const bypass={excitation:{...excitation,blend:0},fingerprint:{...fingerprint,blend:0}};
          const cancel={excitation:{blend:-excitation.blend},fingerprint:bypass.fingerprint};
          async function render(second={},whole={},first={}) {
            const notes=track.notes.map((n,i)=>({...n,...(i?second:first)}));
            const session={...score,tracks:[{...track,...whole,notes}]};
            const ons=buildPlan(session,true).events.filter(e=>e.on);
            if(ons.length!==2 || ons[0].touch?.excitation || ons[0].touch?.fingerprint)
              throw Error(family+' first note should be neutral in the live plan');
            const file=await engine.renderWav(session,signal,()=>{},undefined,undefined,seconds);
            return new Int16Array(await file.arrayBuffer(),44,2*Math.round(seconds*rate));
          }
          const dry=await render();
          const neutral=await render({},bypass);
          const contact=await render({excitation:offsets});
          const local=await render(isolated);
          const repeat=await render({},shared,cancel);
          rows.push({family,neutral:delta(dry,neutral),leak:delta(dry,local,2*Math.round(.1*rate)),
            excitation:delta(dry,contact),resonance:delta(contact,local),scope:delta(local,repeat)});
          if(family==='sample') {
            for(const [name,value] of [['follow',0],['sensitivity',0],['decay',730]]) {
              const next={...fingerprint,modes:[{...mode,[name]:value}]};
              variation[name]=delta(local,await render({excitation:offsets,fingerprint:next}));
            }
            variation.repeat=delta(local,await render(isolated));
            // The EQ and compressor run in a second worklet. Their first
            // settings message must arrive before even the shortest trial.
            const {slapEq,slapCompressor}=await import('/src/core/processing.ts');
            const fx={mixEffects:{model:'clean',drive:0,blend:0,body:0,room:7,
              processing:{eq:slapEq(),compressor:slapCompressor()}}};
            const wet=await render(isolated,fx);
            variation.effects=delta(local,wet);
            variation.wetRepeat=delta(wet,await render(isolated,fx));
          }
        }
        return {rows,variation};
      } finally {engine.dispose();}
    });
    console.table(results.rows);
    console.log('Sampled resonance peak differences',results.variation);
    for(const row of results.rows) {
      assert.ok(row.neutral<=1,row.family+' bypass changed the dry signal');
      assert.ok(row.leak<=1,row.family+' leaked into the previous attack');
      assert.ok(row.excitation>4,row.family+' excitation did not affect the WAV');
      assert.ok(row.resonance>4,row.family+' fingerprint did not affect the WAV');
      assert.ok(row.scope<=1,row.family+' equivalent instrument and note settings diverged');
    }
    for(const key of ['follow','sensitivity','decay']) assert.ok(results.variation[key]>1,key+' had no effect');
    assert.ok(results.variation.effects>5,'instrument effects missing from the offline render');
    assert.ok(results.variation.wetRepeat<=1,'repeated processed WAV changed');
    assert.equal(results.variation.repeat,0,'repeated sampled WAV changed');
    assert.deepEqual(errors,[]);
  } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
