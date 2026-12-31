const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),id));
const {createProject,makeNote,parseProject,PPQ}=load('core/project');
const {FAMILIES}=load('core/families');
const {readContour,resolvedContour,contourKnobs,trebleBands}=load('core/contour');
const {buildPlan}=load('audio/plan');
const {ContourVoice}=load('audio/contour-voice');
const {TrebleVoice}=load('audio/treble-voice');
const {evolutionPlan}=load('audio/evolution-fit');
const {compareMotion,describeMotion}=load('audio/attack-motion');
global.DOMParser=require('@xmldom/xmldom').DOMParser;

const rate=48000;
const steps=['Early','Body','Late'];
const settings={
  midOnset:1,midRise:2,midHold:6,midFall:3,midComp:20,midAngle:45,
  airOnset:2,airRise:1,airHold:5,airFall:2,airComp:25,airAngle:-12,
  lowPunch:-1.5,lowAngle:-8,
  presenceEarly:1,presenceBody:-2,presenceLate:1.2,
  brillianceEarly:-.5,brillianceBody:1,brillianceLate:2,
  sheenEarly:1.5,sheenBody:-1,sheenLate:.7,airBandEarly:1,airBandBody:2,airBandLate:3
};
const knobs=contourKnobs.filter(k=>Object.hasOwn(settings,k.key));
const values=fn=>Object.fromEntries(knobs.map(k=>[k.key,fn(k)]));
const defaults=values(k=>k.initial);
const exportsToTest=[
  [load('export/midi').exportMidi,load('core/import/midi').parseMidi],
  [load('export/musicxml').exportMusicXml,load('core/import/musicxml').parseMusicXml]
];
function fixture(shared,local){
  const song=createProject(),t=song.tracks[0];
  t.notes=[makeNote(57,0,PPQ,65),makeNote(57,PPQ,PPQ,97)];
  t.contour=shared;
  t.notes[1].contour=local;
  return song;
}

test('all 26 pulse and treble settings survive native, MIDI and MusicXML round trips as instrument values and note offsets',()=>{
  assert.equal(knobs.length,26);
  const local=values(k=>settings[k.key]>k.initial?-k.step:k.step);
  const adjusted=values(k=>settings[k.key]+local[k.key]);
  for(const [shared,delta,first,second] of [
    [settings,local,settings,adjusted],
    [defaults,values(()=>0),undefined,undefined]
  ]){
    const song=fixture(shared,delta);
    const copies=[parseProject(JSON.stringify(song))];
    for(const [write,read] of exportsToTest){
      copies.push(read(write(song,true)).embeddedProject);
      assert.equal(read(write(song,false)).embeddedProject,undefined);
    }
    for(const copy of copies){
      const [t]=copy.tracks;
      assert.deepEqual(t.contour,first);
      assert.equal(t.notes[0].contour,undefined);
      assert.deepEqual(t.notes[1].contour,first?delta:undefined);
      assert.deepEqual(buildPlan(copy,true).events.filter(e=>e.on).map(e=>e.touch?.contour),[first,second]);
    }
  }
});

test('each control rejects invalid values, permits full-range offsets and clamps combined settings',()=>{
  for(const {key,min,max,step} of knobs){
    const span=max-min;
    for(const offsets of [false,true]){
      const lo=offsets?-span:min,hi=offsets?span:max;
      for(const value of [lo-step,hi+step,NaN,Infinity,null,'1']){
        assert.throws(()=>readContour({[key]:value},offsets),new RegExp(key));
      }
    }
    assert.deepEqual(readContour({[key]:-span},true),{[key]:-span});
    assert.equal(resolvedContour({midPulse:1,[key]:max},{[key]:span})[key],max);
    assert.equal(resolvedContour({midPulse:1,[key]:min},{[key]:-span})[key],min);
    for(const invalid of [fixture({[key]:max+step}),fixture(undefined,{[key]:-span-step})]){
      assert.throws(()=>parseProject(JSON.stringify(invalid)),new RegExp(key));
      for(const [write] of exportsToTest)assert.throws(()=>write(invalid,true),new RegExp(key));
    }
  }
  assert.equal(resolvedContour({midOnset:4,midHold:8,airComp:0,midComp:50}),undefined);
  // Corrupt a shared duration or a private band offset in an otherwise
  // valid file. Keep the MIDI chunk length and standard score intact.
  const song=fixture({midRise:2},{sheenLate:-12});
  for(const [write,read] of exportsToTest){
    const data=write(song,true);
    for(const [from,to] of [['"midRise":2','"midRise":9'],['"sheenLate":-12','"sheenLate":-99']]){
      const damaged=typeof data==='string'?data.replace(from,to):
        Buffer.from(Buffer.from(data).toString('latin1').replace(from,to),'latin1');
      const score=read(damaged);
      assert.equal(score.embeddedProject,undefined);
      assert.equal(score.parts[0].notes.length,2);
      assert.match(score.warnings.join(' '),/Schreger/);
    }
  }
});

const tone=(hz,t,phase=0)=>Math.cos(2*Math.PI*hz*t+phase);
function render(s,x,offset=0,layer='model'){
  const voice=new ContourVoice(rate,57,s,undefined,90,undefined,layer,57,offset);
  return x.map(v=>voice.process(v));
}
test('each treble band follows the three level controls and the companion clock, then returns to dry',()=>{
  assert.equal(TrebleVoice.create(rate,defaults,0),undefined);
  for(const {id,hz} of trebleBands){
    const gains=[6,-4,2];
    const s=Object.fromEntries(steps.map((step,i)=>[id+step,gains[i]]));
    const input=Float64Array.from({length:280*48},(_,i)=>.2*tone(hz,i/rate));
    const wet=render(s,input);
    assert.deepEqual(wet,render(s,input,0,'sample'));
    assert.deepEqual(wet.slice(0,25*48),input.slice(0,25*48));
    assert.deepEqual(wet.slice(260*48),input.slice(260*48));
    for(const offset of [0,11*48]){
      const shifted=offset?render(s,input,offset):wet;
      for(const [j,ms] of [55,120,185].entries()){
        const gain=10**(gains[j]/20);
        for(let i=ms*48-offset;i<(ms+3)*48-offset;i++)
          assert.ok(Math.abs(shifted[i]-input[i]*gain)<1e-8,id+' '+steps[j]);
      }
    }
    const last=render(s,input,260*48);
    assert.deepEqual(last,input);
  }
});

test('treble bypasses unavailable frequencies and remains causal in silence, including after note-on',()=>{
  const legacy={strike:2,ring:4,phase2:-15,midPulse:3};
  const input=Float64Array.from({length:13500},(_,i)=>.12*tone(6300,i/rate));
  assert.deepEqual(render({...legacy,...defaults},input),render(legacy,input));
  for(const fs of [8000,16000,22050,44100,48000,96000,192000]){
    for(const {id,hz} of trebleBands){
      const v=TrebleVoice.create(fs,{[id+'Body']:8},0);
      if(hz>=.46*fs){assert.equal(v,undefined);continue;}
      const impact=Math.round(.12*fs);
      for(let i=0;i<impact;i++)assert.equal(v.process(0,i),0);
      assert.ok(v.process(.5,impact)>.5);
      assert.ok(Math.abs(v.process(0,impact+1))+Math.abs(v.process(0,impact+2))>0);
    }
  }
});

test('overlapping notes keep independent filters across family overrides, pitches, velocities and render block sizes',()=>{
  const song=fixture(),t=song.tracks[0];
  t.notes=[28,48,69,101].map((key,i)=>makeNote(key,0,PPQ,[27,64,96,124][i]));
  t.contour={...settings,midPulse:6,airPulse:3};
  t.notes[2].contour={midAngle:-90,lowPunch:3,sheenBody:6,airBandEarly:-5};
  for(const [i,{id}] of FAMILIES.entries()){
    t.modelling={override:id};
    const fs=[8000,16000,22050,44100,48000,96000][i%6];
    const events=buildPlan(song,true).events.filter(e=>e.on).sort((a,b)=>a.key-b.key);
    assert.equal(events.length,t.notes.length,id);
    const frames=Math.ceil(.275*fs);
    const notes=events.map(({touch,key,velocity},j)=>{
      assert.equal(key,t.notes[j].key);
      assert.deepEqual(touch.contour,resolvedContour(t.contour,t.notes[j].contour),id);
      const hz=440*2**((key-69)/12);
      const input=Float64Array.from({length:frames},(_,n)=>n<j*13?0:
        velocity/1000*(tone(hz,n/fs)+.3*tone(.23*fs,n/fs)));
      const make=()=>new ContourVoice(fs,key,touch.contour,undefined,velocity,undefined,j%2?'model':'sample');
      const serial=make();
      const expected=input.map(x=>serial.process(x));
      assert.ok(expected.every(x=>Number.isFinite(x)&&Math.abs(x)<4),id);
      assert.deepEqual(expected.slice(0,j*13),input.slice(0,j*13));
      assert.notDeepEqual(expected.slice(0,Math.floor(fs*.04)),input.slice(0,Math.floor(fs*.04)));
      assert.deepEqual(expected.slice(Math.ceil(.26*fs)),input.slice(Math.ceil(.26*fs)));
      return {input,expected,voice:make(),actual:new Float64Array(frames)};
    });
    let pos=0;
    for(let b=0;pos<frames;b++){
      const end=Math.min(frames,pos+[37,128,255][b%3]);
      for(const n of notes)for(let f=pos;f<end;f++)n.actual[f]=n.voice.process(n.input[f]);
      pos=end;
    }
    for(const n of notes)assert.deepEqual(n.actual,n.expected,id);
  }
});

function clip(fn,fs=rate,length=.23,delay=0){
  const left=Float32Array.from({length:Math.round(length*fs)},(_,i)=>i<delay?0:fn((i-delay)/fs));
  // Anti-phase stereo exposes accidental summing to mono in a fit.
  return {left,right:left.map(x=>-x),rate:fs};
}
function fit(a,b,key=57,lag=0,polarity=1){
  const measure=x=>describeMotion(x,{start:0,end:x.left.length/x.rate,notes:[{key}]});
  return evolutionPlan(a,b,key,compareMotion(measure(a),measure(b),lag,polarity));
}
test('pulse proposals distinguish the first and second 5 ms after the main strike and skip missing bands',()=>{
  const curve=(first5,first10)=>({first5,first10});
  const gate=(low,mid,high)=>({percent:10,low,mid,high});
  const source=clip(t=>tone(220,t),rate,.04);
  const timing=g=>({quietMs:0,gates:[{...g,percent:1,mid:curve(2,7)},g]});
  const a=timing(gate(curve(10,30),curve(8,22),curve(9,14)));
  const b=timing(gate(curve(15,42),curve(9,13),curve(4,14)));
  const {attack}=evolutionPlan(source,source,57,{a,b,lagFrames:0,polarity:1});
  assert.ok(attack.lowPunch<0&&attack.midPulse>0);
  assert.ok(attack.midHold>0&&attack.midComp>0&&attack.midFall>0);
  assert.ok(attack.midOnset>0&&attack.midRise>0);
  assert.equal(attack.airPulse,0);
  assert.ok(attack.airHold<0&&attack.airOnset<0&&attack.airComp<0);
  const missing=timing(gate(null,curve(0,.01),curve(99,100)));
  assert.deepEqual(evolutionPlan(source,source,57,{a:missing,b,lagFrames:0,polarity:1}).attack,{});
});

test('treble proposals track early, body and late relative power without following overall level',()=>{
  const signal=(t,gain)=>.4*tone(220,t)+gain*.025*trebleBands.reduce((sum,b)=>sum+tone(b.hz,t),0);
  const original=clip(t=>signal(t,1));
  const changed=clip(t=>signal(t,t<.09?2:t<.15?.5:1.4));
  const {upper}=fit(changed,original);
  for(const {id} of trebleBands){
    assert.ok(upper[id+'Early']>5&&upper[id+'Early']<=6);
    assert.ok(upper[id+'Body']< -5&&upper[id+'Body']>=-6);
    assert.ok(upper[id+'Late']>2&&upper[id+'Late']<3);
  }
  const quiet=fit(original,clip(t=>signal(t,1)/8));
  assert.equal(Object.keys(quiet.upper).length,12);
  assert.ok(Object.values(quiet.upper).every(v=>Math.abs(v)<1e-6));
});

test('joint partial proposals follow phase, drift and decay with a fixed lag and global polarity correction',()=>{
  const lag=79;
  for(const [key,h] of [[45,3],[57,4],[69,5]]){
    const root=440*2**((key-69)/12);
    const a=clip(t=>.4*tone(root,t)+(t<.1?.1:.025)*tone(root*h,t,(t<.1?30:75)*Math.PI/180));
    const b=clip(t=>-.4*tone(root,t)-.05*tone(root*h,t),rate,.23,lag);
    const {angles,harmonics}=fit(a,b,key,lag,-1);
    assert.ok(Math.abs(angles['phase'+h]-30)<1);
    assert.ok(Math.abs(angles['settle'+h]-31.5)<1);
    assert.ok(angles['tune'+h]>0);
    assert.ok(harmonics['bloom'+h]>5&&harmonics['tail'+h]<=-7);
    assert.equal(harmonics['bloom'+(h+1)],undefined);
  }
});

test('a silent, unsupported or truncated observation cannot propose unmeasured evolution',()=>{
  const source=clip(t=>tone(220,t));
  const empty={upper:{},attack:{},harmonics:{},angles:{}};
  assert.deepEqual(fit(source,clip(()=>0)),empty);
  const lowRate=clip(t=>tone(220,t),8000);
  assert.deepEqual(fit(source,lowRate),empty);
  assert.deepEqual(fit(lowRate,lowRate).upper,{});
  const short=clip(t=>tone(220,t)+.3*tone(660,t)+.1*tone(4000,t),rate,.07);
  const {upper,harmonics,angles}=fit(short,short);
  assert.deepEqual([upper,harmonics,angles],[{},{},{}]);
  const side=clip(t=>tone(440,t));
  const mismatched=fit(side,{...side,right:side.left});
  assert.deepEqual(mismatched.angles,{});
});
