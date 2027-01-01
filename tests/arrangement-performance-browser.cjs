// From Studio with Playwright browsers installed:
// node tests/arrangement-performance-browser.cjs dist output-folder webkit,chromium 2
// Append "solo" as a fifth argument for the one-track sustained control.
// Append "approved" for the RC64 dense fixture with real worker analysis,
// approval and autosave before playback. The default fixture is unchanged.
// Set SCHREGER_ASSERT_SEEK=1 to verify the RC63.3 slider after playback.
// A synthetic playback and repaint workload. The headless clock is not a
// loudspeaker deadline. Reserve the host for comparisons and repeat each run.
const {openAdvanced}=require('./humanize-launcher.cjs');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const pw=require('playwright-core');
const root=path.resolve(process.argv[2]||'dist'),out=path.resolve(process.argv[3]||'performance');
const engines=(process.argv[4]||'webkit,chromium').split(','),repeat=Number(process.argv[5]||1);
fs.mkdirSync(out,{recursive:true});
const first=Number(process.env.SCHREGER_TRIAL_START||1);
const solo=process.argv[6]==='solo';
// At 960 PPQ each 1,920-tick group covers half a bar. The first 48
// bars contain the workload. The last 48 bars are free for navigation.
const bars=96,parts=solo?1:12,section=4,perGroup=solo?1:8;
const fixture={version:2,name:'Timeline workload',bpm:120,bars,timeSignature:[4,4],seed:12345,masterVolume:45,
  tracks:Array.from({length:parts},(_,i)=>({
    id:'part'+i,name:'Diagnostic part '+(i+1),instrument:{program:[40,42,41,43][i%4],name:['Violin','Cello','Viola','Contrabass'][i%4],bankMSB:0,bankLSB:0,isDrum:false},
    // Identical separated test tones over four registers. Eight per group and track.
    notes:Array.from({length:bars*perGroup},(_,j)=>({id:i+'-'+j,key:[69,45,57,33][i%4],velocity:58+i,
      start:j*(1920/perGroup)+i*9,duration:solo?1730:198})),
    sections:Array.from({length:bars/section},(_,j)=>({id:'s'+i+'-'+j,name:'Part '+(j+1),start:j*section*1920,sourceStart:j*section*1920,duration:section*1920})),
    sound:{volume:40,pan:0,reverb:10,echo:0,pitch:0,tone:50,repetition:{voices:1,offsetMs:0,random:false}},muted:false,solo:false
  }))};
const r=x=>Math.round(x*1000)/1000;
function gaps(series){
  const ds=series.slice(1).map((x,i)=>x-series[i]).sort((a,b)=>a-b);
  const p=q=>r(ds[Math.max(0,Math.ceil(ds.length*q)-1)]||0);
  return {count:series.length,p50:p(.5),p95:p(.95),max:p(1),over60:ds.filter(x=>x>60).length,over100:ds.filter(x=>x>100).length};
}
async function run(kind,url,index){
 const b=await pw[kind].launch(kind==='chromium'?{executablePath:process.env.CHROMIUM_PATH,args:['--disable-gpu']}:{});
 const p=await b.newPage({viewport:{width:1366,height:800},serviceWorkers:'block'});
 const errors=[];
 p.on('pageerror',e=>errors.push(e.message));
 p.setDefaultTimeout(75000);
 const by=name=>p.getByRole('button',{name,exact:true}).first();
 try{
  await p.addInitScript(project=>{
    if(top!==self)return;
    localStorage.setItem('music-studio-v1-project',JSON.stringify(project));
    window.profile={ctx:[],synths:[],timers:[],meters:[],faults:[]};
    window.AudioContext=class extends window.AudioContext{
      constructor(...args){super(...args);profile.ctx.push(this);}
    };
    window.AudioWorkletNode=class extends window.AudioWorkletNode{
      constructor(ctx,name,options){
        super(ctx,name,options);
        this.addEventListener('processorerror',()=>profile.faults.push(name));
        if(name==='schreger-synth')profile.synths.push(this.numberOfOutputs);
        if(name==='schreger-processing')this.port.addEventListener('message',e=>{
          if(Number.isFinite(e.data.peak))profile.meters.push([performance.now(),e.data.peak,e.data.rms]);
        });
      }
    };
    const native=window.setInterval.bind(window);
    window.setInterval=(cb,ms,...a)=>native(ms===30&&typeof cb==='function'?function(...args){
      profile.timers.push(performance.now());
      return cb.apply(this,args);
    }:cb,ms,...a);
  },fixture);
  await p.goto(url);
  await p.locator('.arrangement-content').waitFor();
  console.log(kind,'ready');
  const data=await p.evaluate(()=>({
   build:document.querySelector('meta[name=schreger-build]')?.content,
   sourceNotes:JSON.parse(localStorage.getItem('music-studio-v1-project')).tracks.reduce((n,t)=>n+t.notes.length,0),
   previewNodes:document.querySelectorAll('.section-note, .section-preview path[data-notes]').length,
   drawnFragments:Array.from(document.querySelectorAll('.section-note, .section-preview path[data-notes]')).reduce((n,e)=>n+Number(e.dataset.notes||1),0),
   lanes:document.querySelectorAll('.section-lane').length,
   sections:document.querySelectorAll('.arrangement-section').length
  }));
  console.log(kind,data);
  assert.equal(data.sourceNotes,parts*bars*perGroup);
  assert.equal(data.drawnFragments,parts*bars*perGroup+(solo?0:7*(bars/section-1)));
  assert.equal(data.lanes,parts);
  assert.equal(data.sections,bars*parts/section);
  if(process.argv[6]==='approved'){
    const start=Date.now();
    await openAdvanced(p,'Reevaluate performance');
    const modal=p.locator('dialog[aria-labelledby=review-title]');
    await modal.locator('.totals strong').waitFor();
    data.reviewMs=Date.now()-start;
    const commit=Date.now();
    await modal.getByRole('button',{name:'Apply',exact:true}).click();
    await modal.waitFor({state:'detached'});
    await p.waitForFunction(()=>JSON.parse(localStorage.getItem('music-studio-v1-project')).tracks.some(t=>t.notes.some(n=>n.rebuilt)));
    data.approvalMs=Date.now()-commit;
    data.approvals=await p.evaluate(()=>JSON.parse(localStorage.getItem('music-studio-v1-project')).tracks.reduce((s,t)=>s+t.notes.filter(n=>n.rebuilt).length,0));
    console.log(kind,'review ms, approval ms, rows',data.reviewMs,data.approvalMs,data.approvals);
    assert.ok(data.approvals>0&&data.approvals<=data.sourceNotes);
  }
  if(await by('Enable audio').isVisible())await by('Enable audio').click();
  await by('Play').waitFor(); console.log(kind,'enabled');
  await by('Play').click();
  await by('Pause').waitFor(); console.log(kind,'playing');
  await p.waitForFunction(()=>profile.meters.some(m=>m[1]>-90));
  await p.waitForTimeout(600); console.log(kind,'non-zero meters');
  async function phase(scroll){
   const series=await p.evaluate(async scroll=>{
    const v=document.querySelector('.arrangement-viewport');
    const ctx=profile.ctx.at(-1),height=v.scrollHeight-v.clientHeight,width=v.scrollWidth-v.clientWidth;
    const frames=[],mutations=[],scrolls=[],audio=[],markers=[];
    const start=performance.now(),clock=ctx.currentTime;
    const marker=v.querySelector('.playhead');
    if(!marker)throw Error('Missing playback marker');
    const record=()=>scrolls.push([performance.now(),v.scrollLeft,v.scrollTop]);
    v.addEventListener('scroll',record,{passive:true});
    const observer=new MutationObserver(records=>{
     const now=performance.now();
     mutations.push([now,records.length]);
     if(records.some(r=>r.target===marker))markers.push([now,ctx.currentTime,marker.style.transform||marker.style.left]);
    });
    observer.observe(v,{subtree:true,attributes:true,attributeFilter:['style']});
    await new Promise(resolve=>{
     function draw(){
       const t=performance.now();
       frames.push(t);audio.push(ctx.currentTime);
       if(scroll){
         const pos=.5-.5*Math.cos((t-start)/4000*Math.PI*2);
         v.scrollLeft=pos*Math.min(1400,width);
         v.scrollTop=pos*height;
       }
       if(t-start>=4000)resolve();else requestAnimationFrame(draw);
     }
     requestAnimationFrame(draw);
    });
    observer.disconnect();v.removeEventListener('scroll',record);
    const end=performance.now();
    return {start,end,clock,clockEnd:ctx.currentTime,rate:ctx.sampleRate,frames,audio,markers,mutations,scrolls,
      timers:profile.timers.filter(t=>t>=start),meters:profile.meters.filter(x=>x[0]>=start)};
   },scroll);
   const name=scroll?'scroll':'steady';
   fs.writeFileSync(path.join(out,kind+'-'+index+'-'+name+'.json'),JSON.stringify(series));
   const ms=series.end-series.start;
   const metrics={wallMs:r(ms),audioMs:r((series.clockEnd-series.clock)*1000),rate:series.rate,
     fps:r(series.frames.length*1000/ms),rafMs:gaps(series.frames),schedulerMs:gaps(series.timers),
     playheadMs:gaps(series.markers.map(m=>m[0])),styleBatchMs:gaps(series.mutations.map(m=>m[0])),styles:series.mutations.reduce((s,m)=>s+m[1],0),
     maxLeft:Math.max(0,...series.scrolls.map(s=>s[1])),maxTop:Math.max(0,...series.scrolls.map(s=>s[2])),
     meterUpdates:series.meters.length,maxPeak:r(Math.max(...series.meters.map(m=>m[1])))};
   console.log(kind,index,name,JSON.stringify(metrics));
   assert.ok(metrics.audioMs>0&&metrics.maxPeak>-90&&metrics.rafMs.count>1&&metrics.schedulerMs.count>0);
   if(scroll)assert.ok((solo||metrics.maxTop>0)&&metrics.maxLeft>0);
   return metrics;
  }
  const steady=await phase(false);
  const follow=p.locator('[title="Follow playback marker"]').first();
  if(await follow.getAttribute('aria-pressed')==='true')await follow.click();
  await p.waitForTimeout(350);
  const scroll=await phase(true);
  await by('Pause').click();
  // Compare prior builds without gating their legacy always-mounted seek row.
  // On fixed builds we also verify the real position and seek after remount.
  const seek={hiddenWhileClosed:await p.locator('#seek-position').count()===0};
  if(process.env.SCHREGER_ASSERT_SEEK==='1'){
   assert.ok(seek.hiddenWhileClosed,'Closed Actions menu still mounts the seek slider');
   const summary=p.locator('details.section-action-menu > summary'),slider=p.locator('#seek-position');
   await by('Play').waitFor();
   await summary.click();
   seek.tickAtPause=Number(await slider.inputValue());
   assert.ok(seek.tickAtPause>0);
   await slider.press('Home');
   await p.waitForFunction(()=>document.querySelector('.clock')?.textContent?.trim()==='00:00.0');
   await slider.press('ArrowRight');
   await summary.click();await slider.waitFor({state:'detached'});
   await summary.click();
   seek.tickAfterReopen=Number(await slider.inputValue());
   assert.equal(seek.tickAfterReopen,1);
   await summary.click();await slider.waitFor({state:'detached'});
   console.log(kind,'PASS closed seek row, reopen at paused tick, Home, nudge and remount',seek);
  }
    const inspect=await p.evaluate(()=>({synths:profile.synths,faults:profile.faults}));
  assert.deepEqual(inspect.faults,[]);
  assert.deepEqual(errors,[]);
  const summary={...data,...inspect,errors,kind,index,version:b.version(),steady,scroll,seek};
  fs.writeFileSync(path.join(out,kind+'-'+index+'.json'),JSON.stringify(summary,null,2));
 }catch(e){console.error(errors,await p.evaluate(()=>({title:document.title,
   ctx:profile.ctx.map(c=>[c.state,c.currentTime]),meters:profile.meters.slice(-2),timers:profile.timers.length,
   body:document.body.innerText.slice(0,250)})).catch(()=>null));throw e;}
 finally{await b.close();}
}
(async()=>{
 const {serveFile,testPolicy}=await import('../scripts/serve-local.mjs');
 const server=http.createServer((req,res)=>serveFile(req,res,root,testPolicy));
 await new Promise(done=>server.listen(0,'127.0.0.1',done));
 try{
  for(const kind of engines)for(let i=first;i<first+repeat;i++)await run(kind,'http://127.0.0.1:'+server.address().port+'/',i);
 }finally{server.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
