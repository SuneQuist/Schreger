const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),id));
const {ContourBlock,ContourVoice}=load('audio/contour-voice');
const {BassModel}=load('audio/bass-model');
const {installSampleContours}=load('audio/sample-contour');
const {DEFAULT_ARTICULATION}=load('core/articulation');

const signal=i=>.1*Math.sin(i*.012)+.23*Math.cos(i*.0053)+((i*997)%107)/2000-.03;
const learned=Object.freeze({
  arcBody2:.13,arcEnd2:-.13,arcEnd3:-.195,arcEnd4:-.13,
  autoMotion:1,autoStart:24,autoBody:1.95,autoTail:1.54,autoTrim:.2925,
  autoH2:.715,autoEnd2:2.33,autoH3:2.75,autoEnd3:3.9,autoH4:.793,autoEnd4:3.07,
  autoMix:.793,autoSustainMix:.975
});

test('motion blocks preserve scalar phase and retirement across channels, partial spans and control boundaries',()=>{
  const scratch=new ContourBlock();
  assert.equal(scratch.phase.byteLength,1024);
  const chunks=[0,3,1,16,128,127,83,4,19,64,15,17,5,111];
  for(const [rate,key] of [[22050,31],[44100,59],[48000,43],[96000,103]]){
    const voices=[
      [learned,'sample',0],[learned,'model',0],
      [{...learned,autoStart:48,turnStart1:-21,arcStart2:1,turnBody5:14,turnEnd6:12},'model',175],
      [{arcBody2:1,turnEnd4:3,autoBody:1.6,autoTail:.7},'sample',31],
      [{autoMotion:1,autoMix:.75,autoSustainMix:.25},'model',5],
      [{autoMotion:1,autoEnd3:1.2,autoTail:2.8,autoStart:13},'sample',0],
      [{...learned,autoNeutral:3},'model',0],
      [{...learned,autoNeutral:2},'model',37],
    ].map(([controls,layer,offset])=>{
      const create=()=>new ContourVoice(rate,key,controls,undefined,98,undefined,layer,key,offset);
      return [create(),create()];
    });
    let cursor=0;
    for(let b=0;cursor<rate*.33;b++){
      const count=chunks[b%chunks.length];
      for(const [v,[scalar,blocked]] of voices.entries()){
        scratch.data.fill(-99);
        scratch.dry.fill(NaN);
        scratch.phase.fill(NaN);
        const expected=scratch.data.slice();
        for(let i=0;i<count;i++){
          scratch.data[i]=signal(cursor+i+v);
          expected[i]=scalar.process(scratch.data[i]);
        }
        if(b%5===3){
          for(let i=0;i<count;i++)scratch.data[i]=blocked.process(scratch.data[i]);
        }else blocked.processBlock(scratch,count);
        assert.deepEqual(scratch.data,expected);
        assert.ok(scratch.data.every(Number.isFinite));
      }
      cursor+=count;
    }
  }
});

test('pooled sample oscillators retain motion across short tails and reset it on a protected assignment',()=>{
  let frame=0,active={settings:learned,key:43,velocity:98,offsetFrames:19};
  const osc={process(count,ratio,x){
    for(let j=0;j<count;j++)x[j]=ratio*signal(frame+j);
    return count>8;
  }};
  const voice={oscillators:{linear:osc,cubic:osc}},pool={assignVoice:()=>voice};
  installSampleContours(pool,44100,()=>active);
  const selected=active;
  for(active of [selected,undefined,selected]){
    pool.assignVoice();
    const scalar=active&&new ContourVoice(44100,43,learned,undefined,98,undefined,'sample',43,19);
    for(const n of [1,0,9,15,16,123,128,129,257,15901]){
      const x=new Float32Array(n+7).fill(-11),expected=x.slice();
      for(let j=0;j<n;j++){
        const dry=Math.fround(.85*signal(frame+j));
        expected[j]=scalar?scalar.process(dry):dry;
      }
      assert.equal(osc.process(n,.85,x),n>8);
      assert.deepEqual(x,expected);
      frame+=n;
    }
  }
});

test('the physical voice keeps timing and PCM at attack, control, release and repeat boundaries',()=>{
  const cc=new Int16Array(128);
  cc[7]=12800;cc[10]=8192;cc[11]=16256;cc[74]=9600;
  const channels=[{midiControllers:cc,systemParameters:{gain:1,isMuted:false,fineTune:0},
    midiParameters:{pitchWheel:8192,pitchWheelRange:48,pressure:0}}];
  const render=quantum=>{
    const model=new BassModel(48000),slots=new Map(),length=39563;
    const output=[[new Float32Array(length),new Float32Array(length)]];
    let offset=0;
    function attack(seed){
      model.press(0,43,98,{kind:'pop',open:43,fret:0,stringId:'g/0/0',seed,duration:.19,
        settings:DEFAULT_ARTICULATION},{contour:learned,seed});
    }
    function until(end){
      while(offset<end){
        const n=Math.min(end-offset,quantum);
        model.render(channels,1,slots,output,offset,n);
        offset+=n;
      }
    }
    attack(991);until(9131);model.lift(0,43);
    until(10027);attack(992);until(21861);model.lift(0,43);until(length);
    return output[0];
  };
  // The simple physical voice checks final release at host span boundaries.
  // Keep the host cadence fixed and switch just the DSP kernel.
  const original=ContourVoice.prototype.processBlock;
  for(const span of [16,73,128,307]){
    let expected;
    try{
      ContourVoice.prototype.processBlock=function({data},count){
        for(let i=0;i<count;i++)data[i]=this.process(data[i]);
      };
      expected=render(span);
    }finally{
      ContourVoice.prototype.processBlock=original;
    }
    for(const channel of expected){
      assert.ok(channel.some(x=>x!==0));
      assert.ok(channel.every(Number.isFinite));
    }
    assert.deepEqual(render(span),expected);
  }
});
