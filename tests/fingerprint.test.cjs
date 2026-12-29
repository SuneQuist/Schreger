const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=name=>require(path.join(process.env.STUDIO_TEST_BUILD || path.resolve('.test-build'),name));
const {readFingerprint,neutralExcitation,readExcitation,resolveExcitation}=load('core/fingerprint');
const {createProject,parseProject,makeNote,PPQ}=load('core/project');
const {buildPlan}=load('audio/plan');
const {ResonanceVoice,SampleContact}=load('audio/resonance-voice');
const {matchFields,panelLock,isLocked,adjustField}=load('audio/match-fields');
const {matchReference,applyMatch,clearNoteAdjustments}=load('audio/match-reference');
const {captureTargets}=load('audio/match-character');
const {FAMILIES}=load('core/families');
const {readFingerprintPresets,updateFingerprintPreset}=load('ui/fingerprint-presets');
const mode={hz:440,db:9,q:13,decay:144,follow:100,key:69,sensitivity:90};
const fp={blend:100,count:1,keys:[69],modes:[mode]};
function fixture() {
  const song=createProject(),t=song.tracks[0];
  t.notes=[makeNote(69,0,PPQ,80),makeNote(69,PPQ,PPQ,92)];
  return song;
}
test('excitation offsets clamp to the instrument range and zero bypasses the new model',()=>{
  assert.equal(readExcitation(neutralExcitation),undefined);
  assert.equal(readExcitation({grip:0},true),undefined);
  assert.deepEqual(readExcitation({grip:0,volume:22,sample:'x'}),{grip:0});
  assert.equal(resolveExcitation({blend:80},{blend:-80}),undefined);
  const x=resolveExcitation({blend:40,pull:77},{blend:80,pull:-80,friction:30});
  assert.deepEqual(x,{...neutralExcitation,blend:100,pull:0,friction:80});
  for (const raw of [{blend:-1},{angle:101},{speed:Infinity},{grip:null},[]]) assert.throws(()=>readExcitation(raw));
  assert.throws(()=>readExcitation({pull:-101},true));
});
test('numeric presets drop all audio data, validate every field and survive bad neighbours',()=>{
  const noisy={...fp,pcm:[2,3],source:'audio',modes:[{...mode,buffer:[4]}]};
  assert.deepEqual(readFingerprint(noisy),fp);
  for(const x of [{blend:101},{keys:[]},{count:.5},{modes:Array(11).fill(mode)}])
    assert.throws(()=>readFingerprint({...fp,...x}));
  for(const x of [{hz:34},{db:14},{q:0},{key:-1},{sensitivity:105},{follow:-.2},{decay:NaN}])
    assert.throws(()=>readFingerprint({...fp,modes:[{...mode,...x}]}));
  let store=JSON.stringify([{name:'broken',fingerprint:{}}]);
  const prev=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{getItem:()=>store,setItem:(_,s)=>{store=s;}}});
  try {
    updateFingerprintPreset('  Room  ',noisy);
    assert.deepEqual(JSON.parse(store),[{name:'Room',fingerprint:fp}]);
    updateFingerprintPreset('Room',{...fp,blend:25});
    assert.equal(readFingerprintPresets()[0].fingerprint.blend,25);
    updateFingerprintPreset('Room');
    assert.deepEqual(readFingerprintPresets(),[]);
  } finally { if(prev)Object.defineProperty(globalThis,'localStorage',prev);else delete globalThis.localStorage; }
});
test('project, embedded MIDI and embedded MusicXML keep private and shared settings independently',()=>{
  global.DOMParser=require('@xmldom/xmldom').DOMParser;
  const song=fixture(),t=song.tracks[0];
  t.fingerprint=fp;t.excitation={blend:64,angle:75};
  t.notes[1].fingerprint={...fp,blend:35};
  t.notes[1].excitation={blend:-22,grip:13};
  const json=parseProject(JSON.stringify(song));
  const mid=load('core/import/midi').parseMidi(load('export/midi').exportMidi(song,true)).embeddedProject;
  const xml=load('core/import/musicxml').parseMusicXml(load('export/musicxml').exportMusicXml(song,true)).embeddedProject;
  for(const {tracks:[u]} of [json,mid,xml]){
    assert.deepEqual(u.fingerprint,fp); assert.deepEqual(u.excitation,t.excitation);
    assert.deepEqual(u.notes[1].fingerprint,t.notes[1].fingerprint);
    assert.deepEqual(u.notes[1].excitation,t.notes[1].excitation);
    assert.equal(u.notes[0].fingerprint,undefined);
  }
  const attacks=buildPlan(json,true).events.filter(x=>x.on);
  assert.deepEqual(attacks.map(a=>[a.touch.fingerprint.blend,a.touch.excitation.blend]),[[100,64],[35,42]]);
});
test('neutral first strike and local precedence survive repeated pitches, clear and note protection',()=>{
  const song=fixture(),t=song.tracks[0],n=t.notes[1];
  n.fingerprint=fp;n.excitation={blend:55};
  const attacks=buildPlan(song,true).events.filter(x=>x.on);
  assert.ok(attacks[0].touch); assert.equal(attacks[0].touch.fingerprint,undefined);
  assert.equal(attacks[1].touch.fingerprint.blend,100);
  t.fingerprint={...fp,blend:22}; n.protected=true;
  assert.equal(clearNoteAdjustments(t,[n.id]).notes[1],n);
  n.protected=false;
  const changed=clearNoteAdjustments(t,[n.id]);
  assert.equal(changed.fingerprint,t.fingerprint);
  assert.equal(changed.notes[1].excitation,undefined);
  assert.equal(changed.notes[1].fingerprint,undefined);
});
const rate=48000;
function tone(settings={},key=69,velocity=90,hz=440) {
  const v=new ResonanceVoice(rate,key,velocity,{...fp,modes:[{...mode,...settings}]});
  let power=0;
  for(let i=0;i<9600;i++){
    const y=v.process(.2*Math.sin(i*2*Math.PI*hz/rate));
    if(i>2400)power+=y*y;
  }
  return power;
}
test('fixed resonance stays in place, moving partial follows pitch and higher force drives it harder',()=>{
  assert.ok(tone({},81,90,880)>4*tone({follow:0},81,90,880));
  assert.ok(tone({follow:0},81)>4*tone({},81));
  assert.ok(tone({},69,125)>2*tone({},69,10));
  assert.equal(tone({sensitivity:0},69,125),tone({sensitivity:0},69,10));
  assert.ok(tone({db:-9})<tone({db:0})*.25);
});
test('no signal is generated from silence and the sample transient passes into a dry sustain',()=>{
  const contact=new SampleContact(rate,104,{...neutralExcitation,blend:87});
  const v=new ResonanceVoice(rate,69,104,fp);
  for(let i=0;i<100;i++) assert.equal(contact.process(v.process(0)),0);
  assert.notEqual(contact.process(.2),.2);
  for(let i=0;i<rate;i++) contact.process(.2);
  assert.equal(contact.process(.2),.2);
  const alias=new ResonanceVoice(8000,115,107,{...fp,modes:[{...mode,hz:13000}]});
  assert.equal(alias.process(-.35),-.35);
});
test('Deep only offers 20 lockable new controls in every family and retains the sampled layer',()=>{
  for(const {id} of FAMILIES){
    const t=fixture().tracks[0];t.modelling={override:id};
    for(const scope of ['notes','instrument','combined']){
      const extra=depth=>matchFields(t,depth,scope).filter(f=>/^(excitation|fingerprint)\./.test(f.id));
      assert.equal(extra('quick').length+extra('detailed').length,0);
      assert.equal(extra('deep').length,20);
      for(const field of extra('deep')){
        assert.ok(isLocked(field,[panelLock(field.panel)]));
        assert.ok(isLocked(field,[field.id]));
        if(field.panel==='Fingerprint')assert.equal(field.note,scope==='notes');
      }
    }
  }
  assert.equal(adjustField({id:'model.blend',min:1,max:100,step:1},90,.25),99);
});
function signal(amount=1){
  const left=Float32Array.from({length:7200},(_,i)=>.15*Math.sin(i*2*Math.PI*440/rate)+.05*amount*Math.sin(i*2*Math.PI*1760/rate));
  return {left,right:left,rate};
}
test('a silent residual window is skipped, a chord cannot establish a unique pitch-follow relationship',()=>{
  const t=fixture().tracks[0],segments=[{start:0,end:.15,notes:[t.notes[0],makeNote(64,0,PPQ)]}];
  const fields=matchFields(t,'deep','instrument').filter(f=>f.panel==='Fingerprint');
  const initial=Object.fromEntries(fields.map(f=>[f.id,0]));
  const item={window:0,initial:{...initial}};
  const silent=signal();silent.left.fill(0);
  const capture=clip=>captureTargets(t,[item],[{...initial}],fields,segments,[true],signal(3),clip,c=>c);
  capture(silent);assert.equal(item.print,undefined);
  item.initial={...initial};capture(signal());
  assert.ok(item.print.modes.length>0);
  assert.ok(item.print.modes.every(m=>!m.follow));
});
async function fitOnly(song,scope,filter,render) {
  const t=song.tracks[0],depth='deep';
  const locked=matchFields(t,depth,scope).filter(f=>!filter(f.id)).map(f=>f.id);
  const original=structuredClone(song);
  const r=await matchReference({session:song,seconds:.15,depth,scope,locked,signal:new AbortController().signal,
    reference:signal(3),before:signal(),render:async(p,i,limit)=>{assert.ok(i<=limit);return render(p.tracks[0]);}});
  assert.deepEqual(song,original);
  assert.ok(r.error<r.initialError);
  return applyMatch(t,r.patch);
}
test('Deep applies a fresh fingerprint only to an unlocked note and preserves a locked band',async()=>{
  const song=fixture(),t=song.tracks[0];
  t.notes[1].start=0;t.notes[1].protected=true;
  const next=await fitOnly(song,'notes',id=>id.startsWith('fingerprint.')&&id!=='fingerprint.0',track=>{
    const f=track.notes[0].fingerprint;
    const voice=new ResonanceVoice(rate,69,90,f);
    const c=signal();
    return {...c,left:c.left.map(x=>voice.process(x)),right:c.right.map(x=>voice.process(x))};
  });
  assert.equal(next.fingerprint,undefined);
  assert.equal(next.notes[1].fingerprint,undefined);
  assert.equal(next.notes[0].fingerprint.modes[0].db,0);
  assert.ok(next.notes[0].fingerprint.blend);
});
test('an adverse combined curve can be rebuilt one band at a time without committing rejected bands',async()=>{
  const song=fixture();
  const next=await fitOnly(song,'instrument',id=>id.startsWith('fingerprint.'),track=>{
    const bands=track.fingerprint.modes.filter(m=>m.db);
    return signal(bands.length===1&&bands[0].db>0?3:.1);
  });
  assert.equal(next.fingerprint.modes.filter(m=>m.db).length,1);
  assert.equal(next.notes[0].fingerprint,undefined);
});
test('Deep excitation respects signed note offsets and preserves locked knobs',async()=>{
  const song=fixture(),t=song.tracks[0];
  t.excitation={blend:25,grip:72};t.notes[0].excitation={grip:-5};
  const changed=await fitOnly(song,'notes',id=>id==='excitation.blend',track=>{
    const x=resolveExcitation(track.excitation,track.notes[0].excitation);
    return signal(1+((x?.blend??0)-25)/16.5);
  });
  assert.deepEqual(changed.excitation,t.excitation);
  assert.deepEqual(changed.notes[0].excitation,{grip:-5,blend:33});
});
