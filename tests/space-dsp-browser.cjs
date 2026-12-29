// Run node tests/space-dsp-browser.cjs [Vite URL] after npm run prepare:audio.
// Requires Playwright Core and CHROMIUM_PATH.
const {chromium}=require('playwright-core');
const assert=require('node:assert/strict');

(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  try {
    const page=await browser.newPage();
    const errors=[];
    page.on('pageerror',err=>errors.push(err.message));
    await page.goto(new URL('/favicon.ico',process.argv[2]||'http://127.0.0.1:5173').href);
    const data=await page.evaluate(async()=>{
      const {SpaceBus}=await import('/src/audio/space.ts');
      const {spacePreset,placementFor,acousticPaths}=await import('/src/core/space.ts');
      const rate=44100;
      async function impulse(room,extra=false,update,kitSwitch) {
        const ctx=new OfflineAudioContext(2,rate*2,rate);
        await ctx.audioWorklet.addModule('/audio/spessasynth_processor.min.js');
        const kit=enabled=>[{id:'one',instrument:{isDrum:true},drumInRoom:enabled}];
        const bus=new SpaceBus(ctx.destination,room,['one','two'],kitSwitch?kit(kitSwitch==='toDry'):[]);
        for(const id of extra?['one','two']:['one']) {
          const input=bus.input(id);
          if(input!==bus.input(id)) throw Error('Must share each instrument path across banks and channels');
          const source=ctx.createBufferSource();
          const clip=ctx.createBuffer(1,rate+1,rate);
          clip.getChannelData(0)[0]=1;
          if(update) clip.getChannelData(0)[rate]=1;
          source.buffer=clip;
          source.connect(input);
          source.start(0);
        }
        const mid=update?ctx.suspend(.4):undefined;
        const done=ctx.startRendering();
        if (mid) {
          await mid;
          bus.update(update,kitSwitch?kit(kitSwitch==='toRoom'):undefined);
          await ctx.resume();
        }
        const wave=await done;
        bus.close();
        return [wave.getChannelData(0),wave.getChannelData(1)];
      }
      const power=(x,from=0,to=x.length)=>x.subarray(from,to).reduce((s,n)=>s+n*n,0);
      const delta=(x,y)=>x.reduce((d,n,i)=>Math.max(d,Math.abs(n-y[i])),0);
      const studio=spacePreset('studio');
      studio.sources.one={...placementFor(studio,'one'),x:28,y:21};
      const model=acousticPaths(studio,studio.sources.one)[0];
      const single=await impulse(studio), duo=await impulse(studio,true);
      const dry=await impulse(spacePreset('dry'));
      const church=spacePreset('church');
      const [a,b]=await impulse(church),[c,d]=await impulse(church);
      const [booth]=await impulse(spacePreset('booth'));
      const test={...studio,early:0,late:0,air:0,compensate:true};
      const line=await impulse(test);
      const moved={...test,sources:{one:{...studio.sources.one,x:72}}};
      const mirror=await impulse(moved);
      const reposition=await impulse(test,false,moved);
      const mic=await impulse({...test,micBlend:40});
      const secondMic=Math.round(rate*acousticPaths(test,test.sources.one,test.mic)[0].delay);
      // Switching just one kit must not depend on the global space changing.
      // Compare a second impulse with the original stage response or dry signal.
      const kitDry=await impulse(studio,false,studio,'toDry');
      const kitRoom=await impulse(studio,false,studio,'toRoom');
      const switched=await impulse(test,false,spacePreset('dry'));
      const restored=await impulse(spacePreset('dry'),false,church);
      return {
        dry:[dry[0][0],dry[1][0],power(dry[1],1)],
        predicted:model.delay*rate,observed:single[0].findIndex(x=>Math.abs(x)>1e-8),
        added:delta(single[1],duo[1]),pan:power(line[0])/power(line[1]),
        mirror:delta(line[0],mirror[1]),drag:delta(line[0].subarray(0,rate),reposition[1].subarray(rate)),mic:power(mic[0],secondMic-1,secondMic+3),
        kitBypass:kitDry[0][rate],kitEcho:power(kitDry[0],rate+1),
        kitRestored:delta(single[1].subarray(0,rate),kitRoom[1].subarray(rate)),
        liveBypass:switched[0][rate],liveTail:power(restored[0],rate+22050),
        room:power(a,rate),booth:power(booth,rate),repeat:Math.max(delta(a,c),delta(b,d))
      };
    });
    console.log('Recording space impulse tests',data);
    assert.deepEqual(errors,[]);
    assert.deepEqual(data.dry,[1,1,0]);
    assert.ok(Math.abs(data.predicted-data.observed)<1.02);
    assert.ok(data.added>.03 && data.pan>1.3);
    assert.ok(data.mirror<.0001 && data.drag<.001 && data.mic>.00001);
    assert.ok(data.kitBypass>.999 && data.kitEcho<1e-8 && data.kitRestored<.0001);
    assert.ok(data.liveBypass>.999 && data.liveTail>1e-7);
    assert.ok(data.room>1e-7 && data.booth<1e-15);
    assert.ok(data.repeat<1e-6);
  } finally {await browser.close()}
})().catch(err=>{console.error(err);process.exitCode=1});
