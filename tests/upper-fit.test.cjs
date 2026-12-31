const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),id));
const {upperPlans}=load('audio/upper-fit');
const {TrebleVoice}=load('audio/treble-voice');
const {BridgeVoice}=load('audio/bridge-voice');

const open=new Set(['presenceEarly','presenceBody','presenceLate']);
function clock(delay=0,polarity=1){
  const at=frame=>({quietMs:0,strike:{frame,fallback:false,confidence:1}});
  return {a:at(0),b:at(delay),lagFrames:delay,polarity};
}
function tone({rate=48000,angle=0,hz=3240,delay=0,scale=1,anti=false,settings={},key=45}={}){
  const treble=TrebleVoice.create(rate,settings,0);
  const root=440*2**((key-69)/12);
  const bridge=BridgeVoice.create(rate,root,settings);
  const left=Float32Array.from({length:Math.round(.225*rate)},(_,i)=>{
    if(i<delay)return 0;
    const t=(i-delay)/rate;
    const raw=scale*(.48*Math.cos(2*Math.PI*root*t)+.12*Math.cos(2*Math.PI*hz*t+angle));
    const input=treble?treble.process(raw,i-delay):raw;
    return bridge?bridge.process(input,i-delay):input;
  });
  return {left,right:anti?Float32Array.from(left,x=>-x):left,rate};
}

test('strong upper lines follow the sign of a phase mismatch, including opposite stereo channels',()=>{
  for(const [hz,key,rate] of [[3150,45,44100],[4670,59,48000],[3440,50,96000]]){
    const params={hz,key,rate,anti:true};
    const base=tone(params);
    for(const angle of [-.35,.35]){
      const moves=upperPlans(tone({...params,angle}),base,clock(),key,{},open);
      assert.ok(moves.length>0&&moves.length<=10);
      // The quadrature response of the 4 kHz filter changes sign at its centre.
      const wanted=Math.sign(angle*(4000-hz));
      assert.ok(moves.some(m=>Math.sign(m.presenceBody)===wanted));
      for(const row of moves)for(const [id,x] of Object.entries(row)){
        assert.ok(open.has(id)&&Number.isFinite(x)&&Math.abs(x)<=3.00001);
      }
    }
  }
});

test('native temporal gain lanes can reverse direction during a decaying note',()=>{
  const base=tone({hz:4000});
  const ref=tone({hz:4000,settings:{presenceEarly:2,presenceLate:-2}});
  const moves=upperPlans(ref,base,clock(),45,{},open);
  assert.ok(moves.some(m=>m.presenceEarly>0&&m.presenceLate<0));
  const error=x=>x.left.reduce((s,y,i)=>s+(y-ref.left[i])**2,0);
  assert.ok(moves.some(settings=>error(tone({hz:4000,settings}))<.5*error(base)));
  assert.deepEqual(upperPlans(ref,base,clock(),45,{},new Set()),[]);
});

test('a tuned driven valley can move only inside the available controls',()=>{
  const values={gapRatio:30,gapDepth:-10,gapWidth:.65};
  const move=new Set(['gapRatio','gapWidth']);
  const opts={key:57,hz:6540};
  const base=tone({...opts,settings:values});
  const ref=tone({...opts,settings:{...values,gapRatio:29.9}});
  const moves=upperPlans(ref,base,clock(),57,values,move);
  assert.ok(moves.some(m=>m.gapRatio<0));
  assert.ok(moves.every(m=>Object.keys(m).every(id=>move.has(id))));
  assert.deepEqual(upperPlans(ref,base,clock(),57,values,new Set(['gapWidth'])),[]);
});

test('the offline fit ignores pure gain, common delay and polarity, weak clocks and unrelated lines',()=>{
  const x=tone();
  const fit=(y,r=clock())=>upperPlans(x,y,r,45,{},open);
  assert.deepEqual(fit(tone({scale:-.5,delay:81}),clock(81,-1)),[]);
  assert.deepEqual(fit(tone({hz:5400})),[]);
  assert.deepEqual(fit(tone({anti:true})),[]);
  assert.deepEqual(fit(tone({scale:0})),[]);
  assert.deepEqual(fit(tone({rate:44100})),[]);
  const r=clock();r.b.strike.fallback=true;
  assert.deepEqual(fit(tone({angle:.7}),r),[]);
});
