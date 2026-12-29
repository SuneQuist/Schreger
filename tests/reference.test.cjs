const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=name=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),name+'.js'));
const {analyse,cut,waveform,matchTarget,auditionProject,colour,applyColour,suggestion}=load('audio/reference');
const {makeTrack,makeNote,gm,createProject,PPQ}=load('core/project');
const {frettedPreset,withImpact}=load('core/modelling');
const {defaultStruck}=load('core/struck');
const {DEFAULT_ARTICULATION}=load('core/articulation');
const {TempoMap}=load('core/tempo');
function clip(signal,rate=44100,seconds=.54){
  const left=Float32Array.from({length:Math.round(rate*seconds)},(_,i)=>signal(i/rate));
  return {left,right:left,rate};
}
const sine=(hz,t)=>Math.sin(Math.PI*2*hz*t);

test('reference analysis estimates pitch and moving spectral balance without folding stereo to silence',()=>{
  const c=clip(t=>.4*sine(98,t)+.3*sine(98*32,t)*Math.exp(-t*16));
  const result=analyse({...c,right:c.left.map(x=>-x)});
  assert.ok(Math.abs(result.hz-98)<.8 && result.confidence>.6);
  assert.ok(result.frames[1].harmonics[31]>result.frames[3].harmonics[31]+16);
  assert.ok(result.frames[1].centroid>result.frames[3].centroid);
  assert.equal(result.width,100);
  assert.equal(result.wave.length,260);
  assert.ok(Math.abs(analyse(clip(t=>sine(41.2,t),48000)).hz-41.2)<.3);
});
test('unison confidence and suggestions decline with multiple pitches, noisy attacks and silence',()=>{
  const a=analyse(clip(t=>.5*sine(440,t)+.35*sine(555,t)));
  const b=analyse(clip(t=>.4*sine(440,t)));
  assert.ok(a.confidence<.45 && b.confidence>.8);
  assert.equal(suggestion(a,b,createProject().tracks[0]),undefined);
  assert.throws(()=>analyse(clip(()=>0)),/silent/);
  assert.throws(()=>analyse(clip(()=>NaN)),/invalid/);
  assert.throws(()=>analyse(clip(()=>1,48000,.001)),/window/);
  assert.equal(waveform(clip(()=>0),28).length,28);
});
test('reference window cuts respect stereo and level matching preserves transient headroom',()=>{
  const c=clip(t=>.5*sine(220,t));
  const r=c.left.map(x=>x*.1);
  const buffer={sampleRate:c.rate,length:c.left.length,numberOfChannels:2,getChannelData:i=>i?r:c.left};
  const portion=cut(buffer,.1,.25);
  assert.equal(portion.left.length,11025);
  assert.equal(portion.right[20],r[4430]);
  const x=analyse(portion),y=analyse(clip(t=>(t<.003?.95:.01)*sine(440,t)));
  const target=matchTarget([x,y]);
  assert.ok(target>0);
  for(const z of [x,y]) assert.ok(z.peak*target/z.rms<=.88001);
});
test('reference preview isolates source notes, tempo and automation, leaving the full project untouched',()=>{
  const p=createProject(),t=p.tracks[0];
  p.tempoChanges=[{tick:PPQ,bpm:60},{tick:PPQ*3,bpm:120}];
  t.notes=[makeNote(43,PPQ*2,PPQ,87),makeNote(48,PPQ*3,PPQ,64)];
  t.notes[0].articulation='pop';
  t.automation=[{parameter:'tone',value:55,curve:'step',tick:PPQ}];
  t.muted=true;
  const before=JSON.stringify(p);
  const q={mode:'notes',selection:[t.notes[0].id],seconds:2,start:0};
  const one=auditionProject(p,t,q),out=one.tracks[0];
  assert.ok(!out.muted);
  assert.equal(out.notes.length,1);
  assert.equal(out.notes[0].articulation,'pop');
  assert.equal(out.notes[0].start,0);
  assert.equal(out.automation[0].value,55);
  assert.equal(one.bpm,60);
  assert.equal(new TempoMap(one).secondsAt(PPQ*2),1.5);
  assert.equal(auditionProject(p,t,{...q,mode:'passage',start:1.5}).tracks[0].notes.length,2);
  assert.throws(()=>auditionProject(p,t,{...q,mode:'notes',selection:[]}));
  assert.equal(JSON.stringify(p),before);
});
test('colour suggestions and preset recall target active parameters without touching notes or per-key overrides',()=>{
  const t=makeTrack(gm(33,'Finger Bass'));
  t.articulation={...DEFAULT_ARTICULATION,physical:frettedPreset('bass')};
  const a=analyse(clip(t=>.5*sine(220,t)+.3*sine(1320,t)));
  const b=analyse(clip(t=>.5*sine(220,t)));
  const f=colour(t);
  const patch=Object.fromEntries(f.fields.map(k=>[k.id,k.value]));
  const tip=suggestion(a,b,t);
  assert.equal(tip.id,'harmonics');
  assert.ok(tip.value>patch.harmonics);
  const next=applyColour(t,{...patch,harmonics:tip.value});
  assert.equal(next.articulation.physical.material.harmonics,tip.value);
  assert.equal(t.articulation.physical.material.harmonics,patch.harmonics);
  assert.equal(t.notes,next.notes);
  assert.throws(()=>applyColour(t,{...patch,decay:101}));
  const piano=withImpact(createProject().tracks[0],defaultStruck('piano'));
  const harder=applyColour(piano,{hardness:68,damping:53});
  assert.equal(harder.modelling.impacts.piano.hardness,68);
});
test('reference routing compares isolated, sampled and hybrid sustained voices without enabling changes on the parent',()=>{
  const {defaultSustained,withSustained}=load('core/sustained');
  const p=createProject(),t=withSustained(makeTrack(gm(56,'Trumpet')),defaultSustained('brass'));
  const opts={mode:'pitch',key:64,velocity:85,seconds:1};
  const solo=auditionProject(p,t,{...opts,path:'model'}).tracks[0];
  const sample=auditionProject(p,t,{...opts,path:'sample'}).tracks[0];
  assert.equal(solo.modelling.sustained.brass.blend,100);
  assert.equal(sample.modelling.sustained,undefined);
  assert.equal(t.modelling.sustained.brass.blend,50);
  const c=applyColour(t,{colour:83,resonance:35,release:42});
  assert.equal(c.modelling.sustained.brass.colour,83);
  assert.notEqual(c.modelling.sustained.brass.colour,t.modelling.sustained.brass.colour);
});
test('isolated SoundFont reference removes simulated strikes and preserves written compound attacks on the score',()=>{
  const p=createProject(),t=makeTrack(gm(33,'Finger Bass'));
  const note={...makeNote(43,0,PPQ,100),articulation:'slap',actions:{strike:'slap',mute:'dead',bend:2,transition:'normal'}};
  t.notes=[note];
  const q={mode:'notes',selection:[note.id],path:'sample',seconds:.8};
  const out=auditionProject(p,t,q).tracks[0];
  assert.ok(!out.articulation && !out.notes[0].articulation && !out.notes[0].actions);
  const model=auditionProject(p,t,{...q,path:'model'}).tracks[0];
  assert.equal(model.articulation.blend,100);
  assert.equal(model.notes[0].actions.mute,'dead');
  assert.equal(t.notes[0].articulation,'slap');
});
test('model-only selected Pop keeps its written string, variation and preview while excluding every sampled course',()=>{
  const {auditionInfo,auditionSource,previewVibration}=load('audio/reference');
  const {buildPlan}=load('audio/plan');
  const score=createProject(),t=makeTrack(gm(36,'Slap Bass 1'));
  t.modelling={override:'bass'};
  const p=frettedPreset('bass');
  p.companion={...p.companion,enabled:true,alternate:{name:'Second voice',bankMSB:0,bankLSB:0,program:34}};
  t.articulation={...DEFAULT_ARTICULATION,blend:100,variation:17,physical:p};
  t.notes=[{...makeNote(43,PPQ*3,430,98),actions:{strike:'pop',mute:'none',transition:'normal',bend:2},
    fingering:{string:0},articulation:'pop'}];
  score.tracks=[t];
  const snapshot=JSON.stringify(score);
  const q={mode:'notes',selection:[t.notes[0].id],seconds:.224,start:0,path:'model'};
  const base=auditionSource(t,'model');
  const c=previewVibration(applyColour(base,{harmonics:100,decay:0,pickup:10,hardness:85}),true);
  const b=auditionProject(score,t,q),preview=auditionProject(score,c,q);
  for(const session of [b,preview]){
    const info=auditionInfo(session),plan=buildPlan(session);
    assert.deepEqual([info.key,info.velocity,info.open,info.fret,info.technique,info.blend],[43,98,43,0,'Pop',100]);
    assert.ok(!info.sampledPartner&&!plan.events.some(e=>e.companion));
    assert.equal(plan.events.find(e=>e.on).stroke.settings.variation,17);
  }
  assert.ok(auditionInfo(auditionProject(score,t,{...q,path:'current'})).sampledPartner);
  assert.equal(auditionInfo(auditionProject(score,t,{...q,path:'sample'})).blend,0);
  assert.equal(auditionInfo(preview).vibration,'Evolving harmonics');
  assert.equal(auditionInfo(b).vibration,'Classic harmonics');
  assert.equal(preview.tracks[0].articulation.physical.material.harmonics,100);
  assert.equal(JSON.stringify(score),snapshot);
});
test('C preview does not enable a disabled instrument model and preserves master bypass by default',()=>{
  const {auditionInfo,auditionSource}=load('audio/reference');
  const score=createProject(),t=makeTrack(gm(36,'Slap Bass 1'));
  score.mixEffects={model:'amp',drive:21,blend:57,body:0};score.masterVolume=81;
  const q={mode:'pitch',key:43,velocity:98,seconds:.224,path:'model'};
  const b=auditionProject(score,t,q),c=auditionProject(score,t,{...q,master:true});
  assert.equal(auditionInfo(b).blend,100);
  assert.equal(b.masterVolume,65);assert.ok(!b.mixEffects);
  assert.equal(c.masterVolume,81);assert.match(auditionInfo(c).stages,/master amp/);
  assert.notEqual(colour(auditionSource(t,'model')).id,colour(t).id);
  assert.equal(t.articulation,undefined);
});
test('an isolated onset contributes to whole-clip power and a short last bin cannot imply a decay',()=>{
  const rate=48000;
  const hit=analyse(clip(t=>t<.003?.85*sine(3900,t):.04*sine(100,t),rate,.224));
  assert.ok(hit.frames[0].high>-2);
  assert.equal(hit.attack,0); assert.equal(hit.blockMs,5);
  const steady=analyse(clip(t=>.2*sine(400,t),rate,.2001));
  assert.equal(steady.decay,null);
});
test('a change in pickup position alone keeps a named material intact',()=>{
  const t=makeTrack(gm(36,'Slap Bass 1'));
  t.articulation={...DEFAULT_ARTICULATION,physical:frettedPreset('bass')};
  const patch=Object.fromEntries(colour(t).fields.map(f=>[f.id,f.value]));
  const v=applyColour(t,{...patch,pickup:14});
  assert.equal(v.articulation.physical.strings.pickup,14);
  assert.equal(v.articulation.physical.material,t.articulation.physical.material);
  assert.equal(v.articulation.physical.material.preset,'plated');
});

test('overtones resolve H72, a peak between harmonics and a sparse stretched model',()=>{
  const {frequencyLevel,overtoneSeries}=load('audio/reference');
  const tone=f=>analyse(clip(t=>.45*sine(98,t)+.025*sine(f,t)));
  const regular=tone(7056),shifted=tone(7105),frame=shifted.frames[0];
  const series=overtoneSeries(regular,0);
  assert.equal(series.length,96);
  assert.ok(Math.abs(series[71].hz-7056)<1 && series[71].level>-28);
  assert.ok(regular.frames[0].upperBetween<.1 && frame.upperBetween>.7);
  assert.ok(frequencyLevel(frame,7105)>frequencyLevel(frame,7056)+20);
  const mapped=overtoneSeries(shifted,0,[{n:1,hz:196},{n:72,hz:14210}]);
  assert.equal(mapped[70],undefined);
  assert.ok(Math.abs(mapped[71].hz-7105)<1 && mapped[71].level>overtoneSeries(shifted,0)[71].level+8);
});

test('the frequency view remains available below four cycles and the overlay omits unsupported harmonics',()=>{
  const {frequencyLevel,overtoneSeries}=load('audio/reference');
  const short=analyse(clip(t=>.5*sine(98,t),44100,.04));
  assert.deepEqual(overtoneSeries(short,0),[]);
  assert.ok(frequencyLevel(short.frames[0],98)>-10);
  const lowRate=analyse(clip(t=>.5*sine(98,t),8000));
  assert.ok(overtoneSeries(lowRate,0)[39]);
  assert.equal(overtoneSeries(lowRate,0)[40],undefined);
  assert.equal(frequencyLevel(lowRate.frames[0],4000),undefined);
  assert.deepEqual(overtoneSeries({...lowRate,confidence:.2},0),[]);
});
