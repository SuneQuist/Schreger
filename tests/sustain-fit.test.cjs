const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),id));
const {gm,makeTrack}=load('core/project');
const {matchFields}=load('audio/match-fields');
const {ContourVoice}=load('audio/contour-voice');
const {sustainFit}=load('audio/sustain-fit');
const {compareWave}=load('audio/match-wave');

const signal=new AbortController().signal;
const fields=contour=>matchFields({...makeTrack(gm(33,'Finger Bass')),contour},'deep','instrument');
const seed={turnStart1:-12,arcBody2:-.5,turnBody2:7,sampleRise:7,samplePress:2};
const goal={...seed,turnBody2:34,turnEnd2:-15,arcBody1:-4,arcEnd1:2.5,arcBody2:2};
function pair(key,rate,controls=goal){
  const hz=440*2**((key-69)/12),delay=Math.round(rate*.006);
  const generate=s=>{
    const v=new ContourVoice(rate,key,s,undefined,89,undefined,'sample');
    const left=Float32Array.from({length:Math.round(.225*rate)},(_,i)=>{
      if(i<delay)return 0;
      const t=(i-delay)/rate,w=2*Math.PI*hz*t;
      return v.process(Math.exp(-3*t)*(.32*Math.sin(w)+.17*Math.cos(2*w)+.06*Math.sin(3*w)));
    });
    return {rate,left,right:left.map(x=>-x)};
  };
  return {target:generate(controls),played:generate(seed),key,delay,generate};
}
const apply=d=>Object.fromEntries([...Object.entries(seed),...Object.entries(d).map(([k,v])=>[k,(seed[k]??0)+v])]);

test('one shared body and tail fit improves signed stereo agreement without changing the quiet attack',()=>{
  const pairs=[pair(40,16000),pair(54,44100),pair(63,48000)];
  const d=sustainFit(pairs,fields(seed),signal,seed);
  assert(Object.keys(d).some(k=>k.startsWith('turn')));
  assert(Object.keys(d).some(k=>k.startsWith('arc')));
  assert(Object.keys(d).every(k=>/^(turn|arc)(Body|End)[1-6]$/.test(k)));
  for(const p of pairs){
    const after=p.generate(apply(d));
    const end=p.delay+Math.floor(p.played.rate*.034)-16;
    assert.deepEqual(after.left.slice(0,end),p.played.left.slice(0,end));
    assert(compareWave(p.target,after).correlation>compareWave(p.target,p.played).correlation+.002);
  }
});

test('sustain suggestions preserve locks, respect nonzero controls, and snap to legal ranges',()=>{
  const open=fields(seed).filter(f=>['contour.turnBody2','contour.arcBody1'].includes(f.id));
  const d=sustainFit([pair(43,32000)],open,signal,seed);
  assert(d.turnBody2>0&&d.arcBody1<0);
  assert.deepEqual(Object.keys(d).sort(),['arcBody1','turnBody2']);
  const adjusted=apply(d);
  for(const f of open){
    const v=adjusted[f.id.slice(8)];
    assert(v>=f.min&&v<=f.max&&Math.abs(v/f.step-Math.round(v/f.step))<1e-6);
  }
  assert.deepEqual(sustainFit([pair(50,32000)],[],signal),{});
});

test('sustain fitting declines silent, short, identical or differently clocked pairs and respects cancellation',()=>{
  const p=pair(48,16000),open=fields(seed);
  const blank=new Float32Array(p.target.left.length);
  const clip=x=>({rate:16000,left:x,right:x});
  for(const target of [p.played,clip(blank),clip(p.target.left.slice(0,640)),{...p.target,rate:48000}]){
    assert.deepEqual(sustainFit([{...p,target}],open,signal,seed),{});
  }
  assert.throws(()=>sustainFit([p],open,AbortSignal.abort(),seed),{name:'AbortError'});
});
test('a late residual fit estimates the input to an active path without moving the attack or reopening locked axes',()=>{
  const path={turnBody1:56,turnEnd1:42,arcBody1:3.4,arcEnd1:3,turnStart2:-48,arcEnd2:-2};
  for(const [key,rate] of [[40,32000],[51,48000]]){
    const p=pair(key,rate);
    p.played=p.generate(path);
    p.target=p.generate({...path,turnBody1:33,turnEnd1:57,arcEnd2:.5});
    const ids=['turnBody1','turnEnd1','arcEnd2'];
    const editable=fields(path).filter(f=>ids.includes(f.id.slice(8)));
    const delta=sustainFit([p],editable,signal,path,true,true);
    const controls={...path};
    assert(Object.keys(delta).length>0);
    for(const [name,v] of Object.entries(delta)){
      assert(ids.includes(name));
      controls[name]+=v;
    }
    const after=p.generate(controls);
    assert.deepEqual(after.left.slice(0,p.delay+.01*rate),p.played.left.slice(0,p.delay+.01*rate));
    assert.deepEqual(after.right.slice(0,p.delay+.01*rate),p.played.right.slice(0,p.delay+.01*rate));
    assert(compareWave(p.target,after).correlation>compareWave(p.target,p.played).correlation);
  }
});
