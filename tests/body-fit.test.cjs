const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),id));
const {gm,makeTrack}=load('core/project');
const {matchFields}=load('audio/match-fields');
const {bodyFit,safeBody}=load('audio/body-fit');
const fields=matchFields(makeTrack(gm(33,'Finger Bass')),'deep','instrument');
const signal=new AbortController().signal;
function pair(rate=48000,key=48,lo=2550,hi=4070){
  const root=440*2**((key-69)/12);
  const clip=(u,phase)=>{
    const left=Float32Array.from({length:Math.round(.22*rate)},(_,i)=>{
      const w=i*2*Math.PI/rate;
      return .18*Math.exp(-.6*w)*(Math.sin(root*w)+.6*Math.cos(2*root*w+phase)+
        .32*(u*Math.sin(lo*w)+(1-u)*Math.sin(hi*w))+.06*Math.sin(5800*w));
    });
    return {rate,left,right:left.slice()};
  };
  return {key,delay:0,played:clip(.2,0),target:clip(.8,.5)};
}
test('body fit follows measured peaks and pitch at both engine rates',()=>{
  for(const [rate,key,lo,hi] of [[44100,52,2920,4570],[48000,39,2310,3800]]){
    const p=pair(rate,key,lo,hi),m=bodyFit(p,fields,signal);
    for(const [k,hz] of [['ridgeRatio',lo],['peakRatio',hi]]){
      const f=fields.find(f=>f.id==='contour.'+k);
      assert(Math.abs((m[k]+f.value)*440*2**((key-69)/12)-hz)<8);
    }
    assert(m.ridgeGain>0&&m.peakGain<0&&m.sampleAttack<0);
    assert(Object.keys(m).some(k=>/^turnStart/.test(k)));
    assert(safeBody(p.target,p.played,p.target));
    assert(!safeBody(p.target,p.played,p.played));
  }
});
test('body fit leaves authored bells and locks alone and requires compatible, disjoint evidence',()=>{
  const p=pair();
  assert.deepEqual(bodyFit(p,fields,signal,{peakRatio:22}),{});
  assert.deepEqual(bodyFit(p,fields.filter(f=>f.id!=='contour.ridgeRatio'),signal),{});
  const m=bodyFit(p,fields.filter(f=>!/^contour\.(arcStart|sampleAttack)/.test(f.id)),signal);
  assert(m.ridgeGain>0&&!Object.keys(m).some(k=>/^(arcStart|sampleAttack)/.test(k)));
  assert.deepEqual(bodyFit({...p,target:{...p.target,rate:44100}},fields,signal),{});
  assert.deepEqual(bodyFit(pair(44100,45,3000,3040),fields,signal),{});
  assert.deepEqual(bodyFit({...p,target:p.played},fields,signal),{});
  assert.throws(()=>bodyFit(p,fields,AbortSignal.abort()),{name:'AbortError'});
});
test('better upper balance cannot excuse clipping, wider stereo or lost treble',()=>{
  const p=pair(),test=x=>safeBody(p.target,p.played,x);
  assert(!test({...p.target,right:p.target.right.map(v=>-v)}));
  const clipped={...p.target,left:p.target.left.slice()};
  clipped.left[0]=1;
  assert(!test(clipped));
  const dark=p.target.left.map((v,i)=>i>2600?v*.001:v);
  assert(!test({...p.target,left:dark,right:dark}));
});
