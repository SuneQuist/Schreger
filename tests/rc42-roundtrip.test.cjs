const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),id));
const {createProject,makeNote,parseProject,PPQ}=load('core/project');
const {contourKnobs,readContour,resolvedContour}=load('core/contour');
const {buildPlan}=load('audio/plan');
const formats=[
  [load('export/midi').exportMidi,load('core/import/midi').parseMidi],
  [load('export/musicxml').exportMusicXml,load('core/import/musicxml').parseMusicXml]
];
global.DOMParser=require('@xmldom/xmldom').DOMParser;

const keys=[
  ...Array.from({length:7},(_,i)=>'touchReturn'+i),...Array.from({length:9},(_,i)=>'freeReturn'+i),
    'strikeLift','strikeTime','strikeWidth','recovery','recoveryTime','midSecond','airSecond','midReturn','airReturn',
  'tip','woodTip','woodTurn','wireTip','wireTurn','pickTip','pickTurn',
  'bridgeMotion','bridgeRatio','gapDepth','gapRatio','gapWidth',
  ...[1,2,3,4,5,6].flatMap(h=>['Start','Body','End'].flatMap(stage=>['arc'+stage+h,'turn'+stage+h]))
];
const knobs=keys.map(key=>contourKnobs.find(k=>k.key===key));
const values=fn=>Object.fromEntries(knobs.map(k=>[k.key,fn(k)]));
function example(shared,local){
  const song=createProject(),t=song.tracks[0];
  t.notes=[makeNote(45,0,PPQ,48),makeNote(55,PPQ,PPQ,103)];
  t.contour=shared;
  t.notes[1].contour=local;
  return song;
}
function copies(song){
  const out=[parseProject(JSON.stringify(song))];
  for(const [write,read] of formats){
    const imported=read(write(song,true));
    assert.ok(imported.embeddedProject);
    out.push(imported.embeddedProject);
    const plain=read(write(song,false));
    assert.equal(plain.embeddedProject,undefined);
    assert.equal(plain.parts[0].notes.length,2);
  }
  return out;
}

test('RC42 track values and independent note offsets survive native, embedded MIDI and embedded MusicXML saves',()=>{
  assert.equal(new Set(keys).size,73);
  const shared=values(k=>k.initial===k.max?k.min:k.max);
  const local=values(k=>shared[k.key]===k.max?-k.step:k.step);
  const combined=values(k=>shared[k.key]+local[k.key]);
  for(const copy of copies(example(shared,local))){
    const [t]=copy.tracks;
    assert.deepEqual(t.contour,shared);
    assert.equal(t.notes[0].contour,undefined);
    assert.deepEqual(t.notes[1].contour,local);
    assert.deepEqual(buildPlan(copy,true).events.filter(e=>e.on).map(e=>e.touch.contour),[shared,combined]);
  }
});
test('neutral controls stay absent in old projects and invalid values are rejected before export',()=>{
  const existing={midPulse:1,lowPunch:-1.5,ringRatio:31};
  for(const copy of copies(example({...existing,...values(k=>k.initial)},values(()=>0)))){
    assert.deepEqual(copy.tracks[0].contour,existing);
    assert.equal(copy.tracks[0].notes[1].contour,undefined);
  }
  for(const {key,min,max,step} of knobs){
    const span=max-min;
    assert.throws(()=>readContour({[key]:max+step}),new RegExp(key));
    assert.throws(()=>readContour({[key]:min-step}),new RegExp(key));
    assert.throws(()=>readContour({[key]:span+step},true),new RegExp(key));
    assert.throws(()=>readContour({[key]:-span-step},true),new RegExp(key));
    assert.deepEqual(readContour({[key]:span},true),{[key]:span});
    assert.deepEqual(resolvedContour({...existing,[key]:min},{[key]:span}),readContour({...existing,[key]:max}));
  }
  for(const invalid of [example({strikeTime:0}),example(undefined,{turnBody3:315})]){
    assert.throws(()=>parseProject(JSON.stringify(invalid)),/Invalid harmonic/);
    for(const [write] of formats)assert.throws(()=>write(invalid,true),/Invalid harmonic/);
  }
});
