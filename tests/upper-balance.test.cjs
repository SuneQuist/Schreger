const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),id));
const {gm,makeTrack}=load('core/project');
const {matchFields}=load('audio/match-fields');
const {upperBalance,improvesUpper}=load('audio/upper-balance');
const fields=matchFields(makeTrack(gm(33,'Finger Bass')),'deep','instrument');
const signal=new AbortController().signal;
function pair(rate=48000,key=48,lo=2550,hi=4070){
  const root=440*2**((key-69)/12);
  const clip=(u)=>{
    const left=Float32Array.from({length:Math.round(.22*rate)},(_,i)=>{
      const w=i*2*Math.PI/rate;
      return .15*Math.exp(-.6*w)*(Math.sin(root*w)+.6*Math.cos(2*root*w)+
        .32*(u*Math.sin(lo*w)+(1-u)*Math.sin(hi*w))+.06*Math.sin(5800*w));
    });
    return {rate,left,right:left.slice()};
  };
  return {key,delay:0,played:clip(.2),target:clip(.8)};
}
test('ring and bridge move relative to measured pitch at different engine rates',()=>{
  for(const [rate,key,lo,hi] of [[44100,52,2920,4570],[48000,39,2310,3800]]){
    const p=pair(rate,key,lo,hi),m=upperBalance(p,fields,signal);
    const root=440*2**((key-69)/12);
    assert.ok(m.gapDepth<0&&m.gapDepth>=-6&&m.ringFocus>0&&m.ringFocus<=4);
    for(const [k,hz] of [['ringRatio',lo],['gapRatio',hi]]){
      const start=fields.find(f=>f.id==='contour.'+k).value;
      assert(Math.abs((m[k]+start)*root-hz)<20);
    }
    assert(improvesUpper(p.target,p.played,p.target));
    assert(!improvesUpper(p.target,p.played,p.played));
  }
});
test('authored centres, incomplete groups, mismatched clocks and silent releases are skipped',()=>{
  const p=pair();
  assert.deepEqual(upperBalance(p,fields,signal,{gapWidth:1,ringRatio:22}),{});
  assert.deepEqual(upperBalance(p,fields.filter(f=>!['contour.gapRatio','contour.ringFocus'].includes(f.id)),signal),{});
  assert.deepEqual(upperBalance({...p,target:p.played},fields,signal),{});
  assert.deepEqual(upperBalance({...p,target:{...p.target,rate:44100}},fields,signal),{});
  assert.throws(()=>upperBalance(p,fields,AbortSignal.abort()),/abort/i);
  const x=p.played;
  x.left.fill(0,6000);x.right.fill(0,6000);
  assert.deepEqual(upperBalance(p,fields,signal),{});
});
test('an isolated attack discrepancy does not create a persistent resonance',()=>{
  const p=pair();
  for(const c of ['left','right'])p.target[c].set(p.played[c].subarray(1800),1800);
  assert.deepEqual(upperBalance(p,fields,signal),{});
});
test('a narrower or clipped rendering fails despite improved peak alignment',()=>{
  const p=pair(),n=p.target.left;
  assert(!improvesUpper(p.target,p.played,{...p.target,right:n.map(x=>-x)}));
  const clipped=n.slice();clipped[100]=1;
  assert(!improvesUpper(p.target,p.played,{...p.target,left:clipped,right:clipped}));
});
test('the last fit can reinforce an actual neighbouring carrier when two later windows support it',()=>{
  const active=fields.map(f=>f.id==='contour.trebleQuick'?{...f,value:1}:f);
  for(const [rate,key,lo,hi] of [[44100,52,2920,4570],[48000,39,2310,3800]]){
    const p=pair(rate,key,lo,hi),root=440*2**((key-69)/12);
    const x=Float32Array.from(p.played.left,(_,i)=>{
      const w=i*2*Math.PI/rate;
      return .15*Math.exp(-.6*w)*(Math.sin(root*w)+.6*Math.cos(2*root*w)+
        .16*(Math.sin((lo+32)*w)+Math.sin(hi*w))+.06*Math.sin(5800*w));
    });
    p.played={rate,left:x,right:x.slice()};
    const delta=upperBalance(p,active,signal);
    const base=active.find(f=>f.id==='contour.ringRatio').value;
    assert(Math.abs((base+delta.ringRatio)*root-(lo+32))<5);
    assert(delta.ringFocus>0&&delta.ringFocus<=4.5);
    const locked=upperBalance(p,active.filter(f=>f.id!=='contour.ringRatio'),signal);
    assert.equal(locked.ringFocus,undefined);
    assert.equal(locked.ringRatio,undefined);
  }
});

test('late ring follows a second resolved carrier on this preset only and obeys locks',()=>{
  const active=fields.map(f=>f.id==='contour.trebleQuick'?{...f,value:1}:f);
  for(const [rate,key,first,last] of [[48000,39,2310,4400],[44100,52,2920,3900]]){
    const root=440*2**((key-69)/12);
    const clip=(goal,weak=true)=>{
      const left=Float32Array.from({length:Math.round(.22*rate)},(_,i)=>{
        const t=i/rate,w=t*2*Math.PI;
        return .15*Math.exp(-4*t)*(Math.sin(root*w)+.5*Math.cos(root*w*2)+
          (goal?(t<.14?.45:.11):.18)*Math.sin(first*w)+(goal?(t<.14?.15:.34):weak?.045:0)*Math.sin(last*w)+
          (goal?.035:.34)*Math.cos(3460*w));
      });
      return {rate,left,right:left.slice()};
    };
    const p={key,delay:0,played:clip(false),target:clip(true)};
    const value=upperBalance(p,active,signal);
    const origin=active.find(f=>f.id==='contour.lateRingRatio').value;
    assert.ok(Math.abs((origin+value.lateRingRatio)*root-last)<5);
    assert.ok(value.lateRingGain>0&&value.lateRingGain<=15);
    assert.equal(upperBalance({...p,played:clip(false,false)},active,signal).lateRingGain,undefined);
    assert.equal(upperBalance(p,active,signal,{lateRingRatio:13}).lateRingGain,undefined);
    for(const k of ['lateRingRatio','lateRingGain']){
      const locked=upperBalance(p,active.filter(f=>f.id!=='contour.'+k),signal);
      assert.equal(locked.lateRingGain,undefined);
      assert.equal(locked.lateRingRatio,undefined);
    }
  }
});
