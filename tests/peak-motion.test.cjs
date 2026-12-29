const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),id));
const {describeMotion}=load('audio/attack-motion');
const {describeRing,compareRing}=load('audio/ring-analysis');

function synth(key,make,rate=48000,seconds=.224) {
  const hz=440*2**((key-69)/12);
  const left=Float32Array.from({length:Math.round(rate*seconds)},(_,i)=>{
    const t=i/rate,tone=ratio=>Math.cos(2*Math.PI*ratio*hz*t);
    return (.28*tone(1)+make(tone,t))*Math.exp(-4*t);
  });
  return describeRing(describeMotion({left,right:left,rate},{start:0,end:seconds,notes:[{key}]}));
}
const compare=(ref,take)=>compareRing(ref,take).find(row=>row.band==='mid');
const pair=(ratio,gain=.08,stretch=1)=>tone=>gain*(tone((ratio-1)*stretch)+.86*tone((ratio+1)*stretch));

test('local peak positions and dips distinguish a matched pair from a filled gap at equal band level',()=>{
  const ref=synth(45,pair(25));
  const split=compare(ref,ref);
  assert.equal(split.error,0);
  assert.equal(split.peakError,0);
  const sustain=split.windows.find(w=>w.startMs===80).a;
  assert.ok(Math.abs(sustain.peaks[0].hz-2640)<4);
  assert.ok(Math.abs(sustain.peaks[1].hz-2860)<4);
  assert.ok(sustain.peaks.every(p=>p.confidence>=0&&p.confidence<=1&&p.share>0&&p.share<=1));
  assert.ok(sustain.dips.some(d=>d.hz>2660&&d.hz<2840&&d.depthDb>10));
  const centre=compare(ref,synth(45,tone=>.08*Math.hypot(1,.86)*tone(25)));
  const fill=compare(ref,synth(45,tone=>.07*(tone(24)+.86*tone(26)+.78*tone(25))));
  assert.ok(centre.peakError>.75&&fill.peakError>split.peakError);
  assert.ok(centre.windows.every(w=>Math.abs(w.a.levelDb-w.b.levelDb)<.05));
});

test('same-frequency peaks lose credit for wrong relative strength, broad cuts or missing late evidence',()=>{
  const ref=synth(45,pair(26));
  const weak=compare(ref,synth(45,tone=>.08*(tone(25)+.2*tone(27))));
  assert.ok(weak.peakError>.08);
  const cut=compare(ref,synth(45,pair(26,.015)));
  assert.ok(cut.peakError>.9);
  const short=compare(ref,synth(45,pair(26),48000,.19));
  const late=short.windows.find(w=>w.startMs===140);
  assert.equal(late.b,null);
  assert.equal(late.error,1);
  assert.ok(short.peakError>0);
  assert.equal(compareRing({},ref).length,0);
});

test('the dominant tone can change independently of earlier peaks',()=>{
  const ref=synth(45,(tone,t)=>t<.14?pair(25)(tone):.14*tone(37)+.03*tone(24));
  const fixed=compare(ref,synth(45,pair(25)));
  assert.ok(fixed.windows[0].error<.001);
  const late=fixed.windows.at(-1);
  assert.ok(late.error>.5);
  assert.ok(Math.abs(late.a.peakHz-4070)<5&&Math.abs(late.b.peakHz-2640)<5);
  assert.ok(!JSON.stringify(fixed).includes('"left"'));
});

test('unseen pitches and quieter partials tolerate small stretch while penalizing wrong neighbours',()=>{
  for(const [key,ratio,gain,rate] of [[36,41,.04,44100],[50,19,.012,48000],[58,14,.08,96000]]){
    const ref=synth(key,pair(ratio,gain),rate);
    const near=compare(ref,synth(key,pair(ratio,gain,2**(5/1200)),rate));
    const wrong=compare(ref,synth(key,pair(ratio+1,gain),rate));
    assert.ok(near.peakError<.15&&wrong.error>near.error+.12);
  }
  const strong=compare(synth(45,pair(25)),synth(45,pair(26)));
  const quiet=compare(synth(45,pair(25,.001)),synth(45,pair(26,.001)));
  assert.ok(quiet.windows[0].a.peaks[0].confidence<strong.windows[0].a.peaks[0].confidence);
  assert.ok(quiet.error<strong.error);
});
