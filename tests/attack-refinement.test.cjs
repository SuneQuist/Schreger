const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),id));
const {keepAttack,sameAttack,attackReading,sharePhase,stageLimits}=load('audio/refinement');
const measure=(fixed=.76,main=.74,confidence=.93,polarity=1)=>attackReading({
  onsets:[{percent:10,correlation:main}],polarity,a:{strike:{confidence}},b:{strike:{confidence}},
  fixed:{full:fixed,frames:{aFrame:50,bFrame:72,count:480}}
});
test('attack seed uses both clocks, polarity and measured support',()=>{
  const base=measure();
  assert.ok(keepAttack(base,measure(.755,.74)));
  assert.ok(!keepAttack(base,measure(.7549,.85)));
  assert.ok(!keepAttack(base,measure(.86,.7399)));
  assert.ok(!keepAttack(base,measure(.76,.78,.3)));
  assert.ok(!keepAttack(base,measure(-.76,-.78,.93,-1)));
  assert.ok(!keepAttack(base,{...measure(),bFrame:73}));
  assert.ok(!keepAttack(measure(.45),measure()));
  assert.ok(!keepAttack(base,undefined));
  assert.ok(sameAttack(base,measure(.76,.7400005)));
  assert.ok(!sameAttack(base,measure(.762,.7400005)));
  assert.ok(!sameAttack(base,measure(.76,.741)));
});
test('a joint root move preserves relative corrections without touching locked or uncertain partials',()=>{
  const windows=[4,5,6].map(h=>({h,endMs:80,degrees:h*8,phaseConfidence:h===6?0:1}));
  const r={partialScore:{windows}};
  const open=new Set(['turnStart1','turnStart4','turnStart6']);
  const [mix,root]=sharePhase(r,open);
  assert.ok(Math.abs((mix.turnStart4-4*mix.turnStart1)+32)<1e-8);
  assert.deepEqual(Object.keys(root),['turnStart1']);
  assert.ok(Math.abs(mix.turnStart4)<8&&!('turnStart5'in mix)&&!('turnStart6'in mix));
  open.delete('turnStart1');
  assert.deepEqual(sharePhase(r,open),[]);
  assert.deepEqual(sharePhase({},open),[]);
});
test('reserve path and coherent peak probes before contact even in short branches',()=>{
  for(const cap of [1,9,17,50,73,Infinity]){
    const limits=stageLimits(cap);
    assert.equal(limits.at(-1).limit,cap);
    assert.ok(limits.every((x,j)=>x.limit>=0&&x.limit<=cap&&(!j||limits[j-1].limit<=x.limit)));
    assert.ok(limits.findIndex(x=>x.stage==='path')<limits.findIndex(x=>x.stage==='contact'));
    if(cap===50)assert.deepEqual(limits.map(x=>x.limit),[3,6,9,16,18,26,29,50]);
  }
});
const {betterFinalist}=load('audio/refinement');
function outcome({fixed=.75,first=.75,main=.75,whole=.74,error=.14,confidence=1,tradeOff=false}={}){
  const motion={polarity:1,a:{strike:{confidence}},b:{strike:{confidence}},
    sweep:[{percent:10,rawCorrelation:first}],onsets:[{percent:10,correlation:main}],fixed:{full:fixed,frames:{aFrame:50,bFrame:72,count:480}}};
  const after={scored:true,error,wave:{correlation:whole},motion};
  return {error:error+.003,diagnostics:{tradeOff,after:error,examples:[{label:'take',after}]}};
}
test('final review requires two strict improvements and reliable attack and wave comparisons',()=>{
  const base=outcome(),better={error:.13999,first:.77};
  assert.ok(betterFinalist(base,outcome(better)));
  for(const loss of [{fixed:.7499},{first:.7499},{main:.7499},{whole:.73},{error:.14},{tradeOff:true},{confidence:.3}]){
    assert.ok(!betterFinalist(base,outcome({...better,...loss})));
  }
  assert.ok(!betterFinalist(base,{...outcome(better),error:base.error}));
});
test('final review protects every training take and never learns from a check-only take',()=>{
  const x=outcome(),y=outcome({error:.13999});
  x.diagnostics.examples.push(outcome().diagnostics.examples[0]);
  y.diagnostics.examples.push(outcome({whole:.6}).diagnostics.examples[0]);
  assert.ok(!betterFinalist(x,y));
  for(const c of [x,y])c.diagnostics.examples[1].validation=true;
  assert.ok(betterFinalist(x,y));
});
