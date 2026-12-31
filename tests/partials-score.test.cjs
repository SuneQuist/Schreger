const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),id));
const {describeMotion}=load('audio/attack-motion');
const {describeRing,compareRing}=load('audio/ring-analysis');
const {comparePartials}=load('audio/partials-score');

function note({key=48,rate=48000,strike=90,gain=1,fifth=1,angle=0,root=1,
  late=1,pair=0,fill=0,pressure=false,duration=.23,drum=false,otherKey=false}={}){
  const pitch=440*2**((key-69)/12);
  const x=Float32Array.from({length:Math.round(duration*rate)},(_,i)=>{
    const t=(i-strike)/rate;
    if(t<0)return pressure?.025*Math.sin(i/8):0;
    const w=2*Math.PI*pitch*t;
    const tone=root*.5*Math.cos(w)+.12*Math.cos(4*w)+.09*fifth*Math.cos(5*w+angle)
      +.1*(t>.14?late:1)*Math.cos(6*w);
    const ring=pair?.2*Math.cos((pair-.5)*w)+.17*Math.cos((pair+.5)*w)+fill*Math.cos(pair*w):0;
    return gain*(tone+ring);
  });
  const notes=[{key}];
  if(otherKey)notes.push({key:key+4});
  return describeMotion({rate,left:x,right:x},{start:0,end:duration,drum,notes});
}

function score(a,b,polarity=1){
  const profiles=x=>describeRing({...x,start:x.timing.strike?.frame??x.start});
  const ringing=compareRing(profiles(a),profiles(b));
  return comparePartials(a,b,{a:a.timing,b:b.timing,polarity,ringing});
}

test('relative partial energy and phase follow the strike through silence, polarity and gain',()=>{
  for(const [rate,key] of [[22050,39],[44100,52],[96000,64]]){
    const base=note({rate,key});
    const same=score(base,base);
    assert.equal(same.level,0);
    assert.equal(same.phase,0);
    const shifted=score(base,note({rate,key,strike:280,gain:-.5,pressure:true}),-1);
    assert.ok(shifted.windows.length>=6);
    assert.ok(shifted.level<1e-8);
    assert.ok(shifted.phase<1e-8);
  }
});

test('a single missing harmonic incurs a level cost and has no reliable phase',()=>{
  const base=note();
  const absent=score(base,note({fifth:0}));
  const partial=absent.windows.filter(x=>x.h===5);
  assert.equal(partial.length,3);
  assert.ok(partial.every(x=>x.deltaDb< -12&&x.degrees===null&&x.confidence>.8));
  assert.ok(absent.level>.45);
  const moved=score(base,note({angle:Math.PI/2}));
  assert.ok(moved.level<.01);
  assert.ok(moved.windows.filter(x=>x.h===5).every(x=>Math.abs(x.degrees-90)<2));
  assert.ok(moved.phase>.1);
});

test('late harmonic loss has a distinct interval and phase requires a reliable fundamental',()=>{
  const result=score(note(),note({late:.25}));
  const [early,middle,late]=result.windows.filter(x=>x.h===6);
  assert.ok(Math.abs(early.deltaDb)<.5&&Math.abs(middle.deltaDb)<.5);
  assert.ok(late.deltaDb< -11);
  const absent=score(note({root:0}),note({root:0,angle:Math.PI/2}));
  assert.equal(absent.phase,null);
  assert.ok(absent.windows.every(x=>x.phaseConfidence===0));
});

test('a filled valley is still measured when the candidate loses the reference dip',()=>{
  for(const [key,pair,rate] of [[45,23,44100],[50,19,48000],[57,14,96000]]){
    const opts={key,pair,rate};
    const base=note(opts),same=score(base,base),filled=score(base,note({...opts,fill:.16}));
    assert.equal(same.valley,0);
    assert.ok(filled.valley>.5);
    const {leftHz,rightHz,refDb,takeDb}=filled.gap;
    assert.ok(Math.abs((leftHz+rightHz)/2-base.pitch*pair)<5);
    assert.ok(refDb>takeDb+10);
  }
});

test('unsupported pitches, drums, mixed windows, silence and short notes have no partial score',()=>{
  for(const settings of [{drum:true},{otherKey:true},{gain:0},{duration:.05},{rate:16000,key:99}]){
    const x=note(settings);
    assert.deepEqual(score(x,x),{level:null,phase:null,valley:null,windows:[],gap:null});
  }
});
