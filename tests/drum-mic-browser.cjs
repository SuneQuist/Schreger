// CHROMIUM_PATH=/path/to/chromium node tests/drum-mic-browser.cjs [Vite URL]
// Requires the prepared audio worklet and the default GeneralUser bank.
const {chromium}=require('playwright-core');
const assert=require('node:assert/strict');

(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  try {
    const page=await browser.newPage(), errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.goto(new URL('/package.json',process.argv[2]||'http://127.0.0.1:5173').href);
    const rows=await page.evaluate(async()=>{
      const {AudioEngine}=await import('/src/audio/engine.ts');
      const {createProject,gm,makeTrack,makeNote,PPQ}=await import('/src/core/project.ts');
      const {spacePreset,placementFor,acousticPaths}=await import('/src/core/space.ts');
      const score=createProject(), kit=makeTrack(gm(0,'Standard Kit',true)), piano=score.tracks[0];
      // One off-centre stage position shared by all independent test hits.
      const field=spacePreset('field');
      field.perspective='custom';
      field.listener={...field.listener,x:20,y:30,pattern:'omni',kind:'neutral'};
      const source={...placementFor(field,kit.id),x:80,y:18};
      field.sources={[kit.id]:source,[piano.id]:source};
      const expectedDelay=1000*acousticPaths(field,source)[0].delay;
      const engine=await AudioEngine.create(),signal=new AbortController().signal;
      const rate=engine.voiceContext.sampleRate, seconds=.32;
      const hit=(track,key)=>({...track,notes:[makeNote(key,0,PPQ,100)]});
      async function render(track,space) {
        const wav=await engine.renderWav({...score,space,tracks:[track]},signal,()=>{},undefined,undefined,seconds);
        const pcm=new Int16Array(await wav.arrayBuffer(),44,2*Math.round(seconds*rate));
        let l=0,r=0,peak=0;
        for(let i=0;i<pcm.length;i+=2) {
          l+=pcm[i]**2;
          r+=pcm[i+1]**2;
          peak=Math.max(peak,Math.abs(pcm[i]),Math.abs(pcm[i+1]));
        }
        if(peak<32) throw Error('Expected an audible test hit');
        const onsetMs=1000*Math.floor(pcm.findIndex(x=>Math.abs(x)>=peak*.1)/2)/rate;
        return {pcm,onsetMs,panDb:10*Math.log10((r+1)/(l+1)),power:l+r};
      }
      try {
        const rows=[];
        for(const [key,track] of [[36,kit],[38,kit],[43,piano]]) {
          const note=hit(track,key);
          const dry=await render(note);
          const room=await render(track===kit?{...note,drumInRoom:true}:note,field);
          const row={key,expectedDelay,delay:room.onsetMs-dry.onsetMs,roomPan:room.panDb,
            roomGain:10*Math.log10(room.power/dry.power)};
          if(track===kit) {
            const direct=await render(note,field);
            row.directPan=direct.panDb;
            row.delta=direct.pcm.reduce((max,x,i)=>Math.max(max,Math.abs(x-dry.pcm[i])),0);
          }
          rows.push(row);
        }
        // Direct bypasses the stage, but must keep mixer pan and CC10.
        const snare={...hit(kit,38),drumInRoom:false,sound:{...kit.sound,pan:-70}};
        const manual=await render(snare,field);
        const automated=await render({...snare,automation:[{tick:0,parameter:'pan',curve:'step',value:70}]},field);
        return {rows,manual:manual.panDb,automated:automated.panDb};
      } finally {engine.dispose();}
    });
    console.table(rows.rows);
    for(const {key,expectedDelay,delay,roomPan,roomGain,directPan,delta} of rows.rows) {
      if(key!==43) {
        assert.ok(Math.abs(directPan)<.5,'Default kit is off centre on '+key);
        assert.ok(delta<=1,'Default kit differs from the direct render on '+key);
      }
      assert.ok(Math.abs(delay-expectedDelay)<8,'Missing room propagation delay on '+key);
      assert.ok(roomPan>6,'Missing right-hand stage position on '+key);
      assert.ok(roomGain<-8,'Missing distance attenuation on '+key);
    }
    assert.ok(rows.manual<-6,'Manual pan lost on a direct kit');
    assert.ok(rows.automated>6,'CC10 did not override manual pan on a direct kit');
    assert.deepEqual(errors,[]);
  } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
