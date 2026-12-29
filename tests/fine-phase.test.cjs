const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=name=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),name));
const {describePhases,comparePhases,fineEdges}=load('audio/rc37-phase');
const {measurePhase}=load('audio/rc37-meter');

const near=(x,y,tol=1e-6)=>assert.ok(Number.isFinite(x)&&Math.abs(x-y)<=tol,x+' differs from '+y);
function fixture(signal,rate=48000) {
  const left=Float32Array.from({length:Math.round(.224*rate)},(_,i)=>signal(i/rate,i));
  return {left,right:left.map(x=>-x),rate};
}
const tone=(t,hz)=>Math.cos(t*2*Math.PI*hz);
const win={start:0,end:.224,notes:[{key:45}]};
const describe=(clip,window=win,options)=>describePhases(clip,[window],measurePhase,options);
const compare=(a,b)=>comparePhases(a,b).perWindow[0];

test('opposing local peaks appear within a flat 2–5 kHz comparison without changing the nine bands',()=>{
  const sound=(a,b)=>fixture(t=>.2*tone(t,110)+a*tone(t,2860)+b*tone(t,3190));
  const A=sound(.05,.1),B=sound(.1,.05);
  const x=measurePhase(A);
  assert.equal(x.powers.length,9);
  assert.equal(x.finePowers.length,fineEdges.length-1);
  near(x.finePowers.reduce((sum,v)=>sum+v),x.powers[5],1e-12);
  const {rows}=compare(describe(A),describe(B));
  const sustain=rows.find(p=>p.name==='sustain');
  near(sustain.bands[5].delta,0,.03);
  near(sustain.fine[1].delta,6.02,.15);
  near(sustain.fine[2].delta,-6.02,.15);
  near(sustain.peakHz.a,3190,1);
  near(sustain.peakHz.b,2860,1);
  assert.deepEqual(sustain.nearPartial,{a:29,b:26});
  assert.equal(rows[0].peakHz.a,null);
  assert.equal(rows[0].nearPartial.a,null);
});

test('three onset gates flag a sign reversal on a click and leave the main comparison on its selected clock',()=>{
  const hit=amps=>fixture(t=>(t<.02?amps[Math.floor(t/.005)]:.4)*tone(t,8000));
  const A=hit([.006,.022,.28,.2]),B=hit([.018,.039,.045,.10]);
  const result=compare(describe(A),describe(B));
  const {thresholds}=result;
  assert.deepEqual(thresholds.map(x=>x.percent),[1,5,10]);
  assert.ok(thresholds[0].impact.delta>2&&thresholds[2].impact.delta< -2);
  assert.ok(result.impactSensitive);
  for(const item of thresholds){
    const read=c=>describe(c,win,{threshold:item.percent/100});
    const rows=compare(read(A),read(B)).rows;
    near(rows[0].high.delta,item.impact.delta);
    near(rows[1].bands[5].delta,item.developing.delta);
  }
  assert.equal(compare(describe(A),describe(A)).impactSensitive,false);
  assert.equal(compare(describe(A),describe(B)).onsetDeltaMs,0);
});

test('H2 follows the note and preserves a mid-to-late reversal after a single whole-clip calibration',()=>{
  for (const [key,hz] of [[45,110],[57,220],[69,440]]) {
    const sample=(mid,late)=>fixture(t=>.06*tone(t,hz)+
      (t>=.08&&t<.14?mid:t>=.16&&t<.21?late:.09)*tone(t,2*hz));
    const read=x=>describe(x,{...win,notes:[{key}]});
    const base=read(sample(.09,.09));
    const {h2}=compare(base,read(sample(.14,.07)));
    assert.deepEqual(h2.map(t=>[t.name,t.startMs,t.endMs]),[['mid',80,140],['late',160,210]]);
    near(h2[0].lowHz,1.5*hz);
    near(h2[0].highHz,2.5*hz);
    assert.ok(h2[0].level.delta>2&&h2[1].level.delta< -1);
    near(h2[0].level.delta-h2[1].level.delta,6.02,.35);
  }
});

test('no pitch attribution on drums, chords, brief signals, or unresolved single notes',()=>{
  const x=fixture(t=>.1*tone(t,3000));
  for(const w of [{...win,drum:true},{...win,notes:[{key:45},{key:52}]},{...win,notes:[{key:24}]}]) {
    const f=describe(x,w),out=compare(f,f);
    assert.deepEqual(out.h2,[]);
    assert.ok(out.rows.every(row=>row.nearPartial.a===null&&row.nearPartial.b===null));
  }
  const short=describe(x,{...win,release:.128});
  assert.deepEqual(compare(short,short).h2,[]);
  const cut=describe(x,{...win,release:.009});
  assert.deepEqual(compare(cut,cut).thresholds,[]);
  assert.equal(compare(cut,cut).rows[0].fine[2].a,null);
  const sequence=describePhases(x,[{...win,end:.1},{...win,start:.1}],measurePhase);
  assert.ok(sequence.features.every(f=>!f.thresholds.length&&!f.h2.length));
});

test('low sample rates, silence and absent optional meter fields never create false detail',()=>{
  const limited=describe(fixture(t=>.1*tone(t,3110),8000));
  const diag=compare(limited,limited);
  assert.equal(diag.rows[0].fine.at(-1).delta,null);
  assert.ok(diag.thresholds.every(t=>t.impact.delta===null&&t.developing.delta===null));
  assert.equal(diag.impactSensitive,false);
  const silent=describe(fixture(()=>0));
  assert.equal(compare(silent,limited).thresholds.length,0);
  assert.equal(compare(silent,limited).h2.length,0);
  const x=fixture(t=>.1*tone(t,110));
  const simple=describePhases(x,[win],()=>({powers:new Array(9).fill(.001),centroidHz:100}));
  assert.deepEqual(compare(simple,simple).h2,[]);
  assert.ok(compare(simple,simple).rows.every(r=>r.fine.every(x=>x.a===null)));
});
