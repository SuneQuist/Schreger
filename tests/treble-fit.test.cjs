const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),id));
const {gm,makeTrack}=load('core/project');
const {matchFields}=load('audio/match-fields');
const {trebleFit}=load('audio/treble-fit');
const {ContourVoice}=load('audio/contour-voice');
const {describeSpectrum}=load('audio/match-spectrum');

const signal=new AbortController().signal;
const fields=contour=>matchFields({...makeTrack(gm(33,'Finger Bass')),contour},'deep','instrument');
function pair(key,rate,from,to){
  const hz=440*2**((key-69)/12),delay=Math.round(rate*.009);
  const generate=controls=>{
    const voice=new ContourVoice(rate,key,controls);
    const left=Float32Array.from({length:Math.round(.22*rate)},(_,i)=>{
      if(i<delay)return 0;
      const t=(i-delay)/rate,w=2*Math.PI*t;
      return voice.process(Math.exp(-4*t)*(.29*Math.sin(w*hz)+.07*Math.cos(w*2380)+.044*Math.sin(w*5720)));
    });
    // Downmixing this signal would suppress every band.
    return {rate,left,right:left.map(x=>-x)};
  };
  return {key,delay,played:generate(from),target:generate(to)};
}
const balance=c=>{
  const p=describeSpectrum(c,[{start:0,end:.22}]).features[0];
  return {hz:p.centroidHz,high:p.shares.slice(4).reduce((a,b)=>a+b,0)};
};
const base={strike:2,ring:4,air:-1,transition:36,slow:350};
const goal={...base,ring:7,air:-7};

test('stereo shelf fit recovers opposing ring and air changes with different pitches and rates',()=>{
  const pairs=[pair(41,16000,base,goal),pair(58,44100,base,goal),pair(71,48000,base,goal)];
  const saved=pairs[0].played.left.slice();
  const fit=trebleFit(pairs,fields(base),signal);
  assert(fit.ring>0&&fit.air<0);
  assert.deepEqual(pairs[0].played.left,saved);
  const applied={...base,ring:base.ring+fit.ring,air:base.air+fit.air};
  for(const p of pairs){
    const target=balance(p.target),before=balance(p.played);
    const after=balance(pair(p.key,p.played.rate,applied,goal).played);
    assert(Math.abs(target.hz-after.hz)<Math.abs(target.hz-before.hz));
    assert(Math.abs(target.high-after.high)<Math.abs(target.high-before.high));
  }
  assert.deepEqual(trebleFit([pair(63,48000,goal,base)],fields(goal),signal),{ring:-3,air:6});
});

test('shelf fit respects available knobs, nonzero locked settings, and control limits',()=>{
  const p=pair(52,32000,base,{...base,air:5});
  const onlyAir=fields(base).filter(f=>f.id==='contour.air');
  assert.deepEqual(trebleFit([p],onlyAir,signal,base),{air:6});
  assert.deepEqual(trebleFit([p],[],signal,base),{});
  const nearLimit={ring:17};
  const ring=fields(nearLimit).filter(f=>f.id==='contour.ring');
  const boost=pair(54,32000,nearLimit,{ring:24});
  assert.deepEqual(trebleFit([boost],ring,signal,nearLimit),{ring:1});
});

test('no change for equal, silent, short, mismatched-rate, or low-bandwidth inputs and abort is respected',()=>{
  const p=pair(52,32000,base,base),open=fields(base);
  const zero=p.played.left.map(()=>0);
  const silence={rate:32000,left:zero,right:zero};
  const short={rate:32000,left:p.played.left.slice(0,200),right:p.played.right.slice(0,200)};
  assert.deepEqual(trebleFit([p],open,signal),{});
  assert.deepEqual(trebleFit([{...p,played:silence},{...p,target:silence},{...p,played:short},
    {...p,target:{...p.target,rate:48000}},pair(55,8000,base,goal)],open,signal),{});
  assert.throws(()=>trebleFit([p],open,AbortSignal.abort()),{name:'AbortError'});
});
