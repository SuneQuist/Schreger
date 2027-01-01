'use strict';
// Exercise the real offline sender with the synth sender and port replaced
// by recorders. Clock/native.cjs in the study traces native delivery.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),ts=require('typescript');
const build=process.env.STUDIO_TEST_BUILD||path.resolve('.test-build');
const load=id=>require(path.join(build,'audio',id));
const {InstrumentRoutes}=load('instrument-routes');
function coordinator(){
  const source=fs.readFileSync(path.join(__dirname,'../src/audio/engine.ts'),'utf8').replaceAll('import.meta.env.BASE_URL',"'/'");
  const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}});
  const mod={exports:{}};
  new Function('require','exports','module',js.outputText)(id=>id==='spessasynth_lib'?{}:load(id),mod.exports,mod);
  return new mod.exports.AudioEngine({sampleRate:48000},{});
}
const engine=coordinator();
function record(){
  const events=[],messages=[];
  const routes=new InstrumentRoutes({port:{postMessage:msg=>messages.push(msg)}});
  const synth={};
  for(const name of ['noteOn','noteOff','controllerChange','pitchWheel','channelPressure'])
    synth[name]=(...args)=>events.push({name,time:args.at(-1).time});
  return {bank:{routes,synth},events,messages};
}
test('plain note-off, expression and re-attack share the same first due frame at every block position',()=>{
  for(const rate of [44100,48000,96000]){
    const lead=Math.round(.09*rate);
    for(let i=0;i<128;i++)for(const d of [0,1e-9,-1e-9,.001,-.001,.875]){
      const {bank,events,messages}=record();
      const f=rate*10+i;
      const time=(f+d)/rate;
      const expected=lead+f+(d>1e-7?1:0);
      for(const event of [{key:43,on:false},{control:{parameter:'expression',value:88}},{key:43,on:true,velocity:100}])
        engine.sendMatchedEvent(bank,0,{...event,time},lead,rate);
      assert.deepEqual(events.map(x=>x.name),['noteOff','controllerChange','noteOn']);
      assert.deepEqual(messages,events.map(({time})=>({type:'stringBoundary',time})));
      for(const e of events){
        // Accumulation on either side of the mathematically exact sample.
        assert.equal(Math.ceil(e.time*rate+1e-5),expected);
        assert.equal(Math.ceil(e.time*rate-1e-5),expected);
        assert.equal(e.time,events[0].time);
      }
    }
  }
});
test('matched event subdivision leaves attack shape ownership intact and ordinary delivery untouched',()=>{
  const {bank,events,messages}=record();
  const on={key:45,time:.25,on:true,velocity:81};
  engine.sendEvent(bank,1,on,.34);
  assert.equal(messages.length,0);
  assert.equal(events[0].time,.34);
  engine.sendMatchedEvent(bank,1,{...on,reserveShape:true},4320,48000);
  assert.deepEqual(messages.map(x=>x.type),['stringBoundary','attackShape']);
  assert.equal(messages[1].id,128+45);
  assert.equal(messages[0].time,events[1].time);
  assert.throws(()=>engine.sendMatchedEvent({},1,on,4320,48000),/instrument routes/);
});
test('comparison clock belongs to the individual render, including traces and normal probes',async()=>{
  const Proto=Object.getPrototypeOf(engine),old=Proto.renderOffline;
  const prior=global.OfflineAudioContext;
  global.OfflineAudioContext=class {};
  Proto.renderOffline=function(ctx,project,signal,progress,take,trace,seconds,seek,mode){
    return {normal:this.normalProbe,mode,trace,seconds,seek};
  };
  try{
    const signal=new AbortController().signal;
    for(const normal of [false,true])for(const mode of [undefined,'matched',undefined]){
      const result=await engine.renderProbe({},signal,1.3,.01,normal,mode);
      assert.deepEqual(result,{normal,mode,trace:undefined,seconds:1.3,seek:.01});
      assert.equal(engine.normalProbe,false);
      const trace={seconds:.92};
      const read=await engine.renderWav({},signal,()=>{},undefined,trace,undefined,0,mode);
      assert.deepEqual(read,{normal:false,mode,trace,seconds:undefined,seek:0});
      assert.equal((await engine.renderWav({},signal,()=>{})).mode,undefined);
    }
  }finally{
    Proto.renderOffline=old;
    if(prior===undefined)delete global.OfflineAudioContext;
    else global.OfflineAudioContext=prior;
  }
});
test('the worklet split and sender clocks agree at 64, 128 and 256 frames, including accumulated synth time',async()=>{
  // Run the actual StudioCore split loop. This test double replaces the DSP
  // with a due-message queue. Native callback coverage is separate.
  const source=fs.readFileSync(path.join(__dirname,'../src/audio/instrument-processor.ts'),'utf8');
  const body=source.slice(source.indexOf('class StudioCore extends'),source.indexOf('class StudioProcessor extends'));
  const js=ts.transpileModule(body,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  const make=new Function('BasicSynthesizerCore','BassModel','sampleRate','installSampleContours','currentFrame',js+'\nreturn StudioCore;');
  class Core{
    constructor(synth){this.synthesizer=synth}
    startBlock(){} finishBlock(){} postReady(){}
  }
  for(const rate of [44100,48000,96000])for(const block of [64,128,256])for(const accumulate of [true,false]){
    const lead=Math.round(.09*rate);
    const Worklet=make(Core,class{size=0},rate,()=>{},0);
    const queue=[],observed=[],expected=[];
    let frame=0,index=0;
    const native={ready:Promise.resolve(),currentTime:0,noteOn(){},noteOff(){},controllerChange(){},
      process(left,right,start,count){
        assert(count>0&&start+count<=block);
        while(index<queue.length&&queue[index].time<=this.currentTime){
          observed.push([queue[index++].name,frame]);
        }
        frame+=count;
        this.currentTime=accumulate?this.currentTime+count/rate:frame/rate;
      }};
    const port={postMessage(){}},worklet=new Worklet(native,port);
    await native.ready;
    const routes=new InstrumentRoutes({port:{postMessage:data=>port.onmessage({data})}});
    const synth={};
    for(const name of ['noteOn','noteOff','controllerChange'])synth[name]=(...args)=>queue.push({name,time:args.at(-1).time});
    for(let i=0;i<block;i++){
      const target=lead+2*rate+i,time=(target-lead-(i%2?.125:0))/rate;
      for(const event of [{key:43,on:false},{control:{parameter:'expression',value:88}},{key:43,on:true,velocity:100}])
        engine.sendMatchedEvent({synth,routes},0,{...event,time},lead,rate);
      expected.push(['noteOff',target],['controllerChange',target],['noteOn',target]);
    }
    const audio=[[new Float32Array(block),new Float32Array(block)]];
    while(frame<lead+2*rate+block*2)worklet.render(audio);
    assert.deepEqual(observed,expected);
  }
});
test('Only a denied trial frame gets a same-document retry, and the next probe remembers it',async()=>{
  const probe=coordinator(),origin=global.document,context=global.OfflineAudioContext;
  class Local{} class Frame{}
  const calls=[];let removed=0;
  global.OfflineAudioContext=Local;
  global.document={body:{append(){}},createElement:()=>({dataset:{},setAttribute(){},
    contentWindow:{OfflineAudioContext:Frame},remove(){removed++}})};
  try{
    const c=new AbortController();
    const trial=()=>probe.renderWav({},c.signal,()=>{},undefined,undefined,2);
    probe.renderOffline=async ctx=>{calls.push(ctx);throw Error('bank error');};
    await assert.rejects(trial(),/bank error/);
    probe.renderOffline=async ctx=>{calls.push(ctx);if(ctx===Frame)await probe.offlineModule({audioWorklet:{addModule:async()=>{throw Error('Importing a module script failed.');}}},true);
      return 42;};
    assert.equal(await trial(),42);assert.equal(await trial(),42);
    assert.deepEqual(calls,[Frame,Frame,Local,Local]);assert.equal(removed,2);
  }finally{
    if(origin===undefined)delete global.document;else global.document=origin;
    if(context===undefined)delete global.OfflineAudioContext;else global.OfflineAudioContext=context;
  }
});
