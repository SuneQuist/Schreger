const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const load = name => require(path.join(process.env.STUDIO_TEST_BUILD || path.resolve('.test-build'), name));
const { jointProposals, JOINT_LIMIT } = load('audio/rc37-joint');

const id=k=>'contour.'+k;
const fields=[
  ['strike',-15,15,1,0],['fast',2,150,1,22],['ring',-18,18,1,0],['air',-20,20,1,0],
  ['transition',2,160,1,29],['slow',25,2400,1,480],
  ...['sampleAttack','sampleSustain','modelAttack','modelSustain'].map(k=>[k,-9,9,.1,0])
].map(([key,min,max,step,value])=>({id:id(key),min,max,step,value}));
const initial=Object.freeze(Object.fromEntries(fields.map(f=>[f.id,f.value])));
const early={attack:0,early:-3.5,sustain:0};

// Send a decaying test signal through the actual two shelves. The simulated
// shortfall is isolated to the second window to test a cold start at zero dB.
const { ContourVoice } = load('audio/contour-voice');
function error(row,rate,hz) {
  const settings=Object.fromEntries(Object.entries(row).map(([k,v])=>[k.slice(8),v]));
  const voice=new ContourVoice(rate,43,settings);
  const dry=[0,0,0],wet=[0,0,0];
  for(let i=0;i<.18*rate;i++) {
    const t=i/rate,k=t<.04?0:t<.08?1:2;
    const x=.1*Math.sin(2*Math.PI*hz*t)*Math.exp(-t*6),y=voice.process(x);
    dry[k]+=x*x;
    wet[k]+=y*y;
  }
  const scores=wet.map((e,i)=>10*Math.log10(e/dry[i])+(i===1?early.early:0));
  return {scores,sum:scores.reduce((a,x)=>a+x*x,0)};
}
test('activating a dormant ring jointly with timing reduces a localized early-only deficit',()=>{
  const timings=fields.filter(f=>['fast','transition','slow'].map(id).includes(f.id));
  assert.deepEqual(jointProposals([initial],timings,early),[]);
  const trials=jointProposals([initial],fields,early);
  for(const rate of [44100,48000]) for(const hz of [5700,8800,13700]) {
    const baseline=error(initial,rate,hz);
    const [winner]=trials.map(({values:[row]})=>({row,...error(row,rate,hz)})).sort((a,b)=>a.sum-b.sum);
    const {row}=winner;
    assert.ok(row[id('air')]+row[id('ring')]>0);
    assert.ok(row[id('transition')]!==29 && row[id('slow')]!==480);
    assert.ok(row[id('strike')]<0 && row[id('fast')]!==22);
    assert.ok(winner.sum<baseline.sum*.65);
    assert.ok(Math.abs(winner.scores[1])<Math.abs(early.early)*.6);
  }
});
test('field locks and absent per-note keys remain unchanged across every proposal',()=>{
  const selected=fields.filter(f=>!['slow','sampleAttack','ring'].map(id).includes(f.id));
  const local=Object.freeze({[id('strike')]:2,[id('fast')]:13,[id('air')]:3,hardness:29});
  const inputs=Object.freeze([initial,local,Object.freeze({pickup:80})]);
  const trials=jointProposals(inputs,selected,[early,{attack:2,early:3,sustain:1},early]);
  assert.ok(trials.length);
  for(const trial of trials){
    const [row,next,other]=trial.values;
    assert.equal(row[id('slow')],480);
    assert.equal(row[id('ring')],0);
    assert.equal(row[id('sampleAttack')],0);
    assert.equal(row[id('modelAttack')],0);
    assert.deepEqual(Object.keys(next),Object.keys(local));
    assert.equal(next.hardness,29);
    assert.equal(other,inputs[2]);
  }
  assert.deepEqual(jointProposals(inputs,[],early),[]);
});
test('opposite local residuals yield opposite edits, missing readings do not steer a neighbour',()=>{
  const inputs=[initial,initial,initial];
  const trials=jointProposals(inputs,fields,[early,{...early,early:3.5}]);
  assert.ok(trials.some(({values:[lo,hi]})=>lo[id('air')]>0&&hi[id('air')]<0));
  assert.ok(trials.every(({values})=>values[2]===initial));
  const shorter=jointProposals([initial],fields,{...early,durations:[20,20,50]});
  assert.ok(shorter.some(p=>p.values[0][id('transition')]===20));
});
test('hybrid exchange tests both directions and never changes an absent partner',()=>{
  const layers=fields.slice(6);
  const swaps=jointProposals([initial],layers,{attack:2,early:-2,sustain:-1});
  assert.equal(swaps.length,6);
  for(const endpoint of ['Attack','Sustain']){
    const sample=id('sample'+endpoint),model=id('model'+endpoint);
    assert.ok(swaps.some(({values:[v]})=>v[sample]>0));
    assert.ok(swaps.some(({values:[v]})=>v[sample]<0));
    assert.ok(swaps.every(({values:[v]})=>v[sample]+v[model]===0));
  }
  assert.deepEqual(jointProposals([initial],layers.slice(0,2),early),[]);
});
test('trials are bounded, distinct, deterministic and finite across extreme and missing inputs',()=>{
  for(const readings of [early,{attack:-1e4,early:2e3,sustain:-2e3},{early:1,durations:[0,Infinity,12]}]){
    const trials=jointProposals([initial],fields,readings);
    assert.deepEqual(trials,jointProposals([initial],fields,readings));
    assert.ok(trials.length<=JOINT_LIMIT);
    assert.equal(new Set(trials.map(t=>JSON.stringify(t.values))).size,trials.length);
    for(const {values:[v]} of trials){
      assert.notDeepEqual(v,initial);
      for(const field of fields){
        const x=v[field.id];
        assert.ok(x>=field.min && x<=field.max);
        assert.ok(Math.abs(x/field.step-Math.round(x/field.step))<1e-8);
      }
    }
  }
  for(const input of [{},{early:NaN,attack:Infinity,sustain:null},{attack:0,early:0,sustain:0}]){
    assert.deepEqual(jointProposals([initial],fields,input),[]);
  }
  assert.deepEqual(jointProposals([initial],fields,early,0),[]);
});
