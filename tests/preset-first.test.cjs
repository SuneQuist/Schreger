const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),id));
const {buildPlan, attackVelocity}=load('audio/plan');
const {presetFirst,presetModelGain,supportsPresetFirst,auditionStroke,replacesSample}=load('audio/articulation');
const {BassModel}=load('audio/bass-model');
const {shapeVoices}=load('audio/voice-touch');
const {DEFAULT_ARTICULATION,quickActions}=load('core/articulation');
const {newStringModel}=load('core/modelling');
const {readPhysical}=load('core/physical');
const {createProject,parseProject,gm,makeNote}=load('core/project');
const {exportMidi}=load('export/midi'),{exportMusicXml}=load('export/musicxml');
const {parseMidi}=load('core/import/midi'),{parseMusicXml}=load('core/import/musicxml');
globalThis.DOMParser=require('@xmldom/xmldom').DOMParser;

function fixture(first=true){
 const song=createProject(),track=song.tracks[0],physical=newStringModel('bass');
 song.bpm=120;
 track.instrument=gm(36,'Slap Bass 1');
 track.articulation={...DEFAULT_ARTICULATION,blend:65,physical};
 if(first)physical.presetFirst=true;
 track.notes=[makeNote(43,480,1728,100)];
 return {song,track,physical,note:track.notes[0]};
}
const hits=song=>buildPlan(song).events.filter(e=>e.on);
const stroke=song=>hits(song)[0].stroke;
function zone(s,attenuation=0,touch){
 const g=new Int16Array(61);
 g[8]=11400;g[34]=-12000;g[38]=0;g[48]=10;
 const saved=g.slice();
 const [item]=shapeVoices([{generators:g}],{stroke:s,attenuation,touch});
 assert.deepEqual(g,saved);
 return item.generators;
}
function wave(s,block=128){
 const rate=48000, model=new BassModel(rate), channels=new Int16Array(128);
 channels[7]=12800;channels[10]=8192;channels[11]=16256;channels[74]=16256;
 const ch={midiControllers:channels,systemParameters:{gain:1,isMuted:false,fineTune:0},
  midiParameters:{pitchWheel:8192,pitchWheelRange:48,pressure:0}};
 model.press(0,43,100,s);
 const out=[[new Float32Array(14400),new Float32Array(14400)]];
 for(let i=0;i<14400;i+=block)model.render([ch],1,new Map(),out,i,Math.min(block,14400-i));
 return out[0][0];
}

test('preset first is optional, validated and preserved by project and embedded exports',()=>{
 const {song,physical}=fixture();
 assert.throws(()=>readPhysical({...physical,presetFirst:'yes'}));
 assert.equal('presetFirst' in readPhysical(fixture(false).physical),false);
 const before=structuredClone(song);
 for(const copy of [parseProject(JSON.stringify(song)), parseMidi(exportMidi(song,true,false)).embeddedProject,
     parseMusicXml(exportMusicXml(song,true)).embeddedProject]){
   assert.equal(copy.tracks[0].articulation.physical.presetFirst,true);
   assert.deepEqual(hits(copy),hits(song));
 }
 assert.deepEqual(song,before);
});

test('the 65% blend reduces the unaltered sample by 3 centibels, retaining zone, touch and split trim',()=>{
 const s=stroke(fixture().song);
 assert(presetFirst(s)); assert(Math.abs(presetModelGain(s)-.274625)<1e-10);
 const test=zone(s,24),ref=zone(undefined,24);
 assert.equal(test[48],37);ref[48]+=3;assert.deepEqual(test,ref);
 const touch={attack:30,decay:28,release:16,pitch:-2,tone:-4};
 const colour=zone(undefined,24,touch);colour[48]+=3;
 assert.deepEqual(zone(s,24,touch),colour);
 assert.deepEqual(zone({...s,sampleOnly:true},24,touch),colour);
 const old=zone(stroke(fixture(false).song));
 assert.equal(old[8],10100);assert.equal(old[34],-9000);assert.equal(old[48],101);
});

test('the physical voice evolves through the hold, then enters smoothly even across processing blocks',()=>{
 const s=stroke(fixture().song),v=wave(s);
 const old=wave({...s,presetEligible:undefined});
 assert(old.slice(0,1920).some(Boolean));
 assert(v.slice(0,1920).every(x=>x===0));assert(v.slice(1920).some(Boolean));
 for(let i=1;i<v.length;i++){
   const t=Math.max(0,Math.min(1,(i-1920)/4800));
   assert(Math.abs(v[i]-old[i]*.65**2*t*t*(3-2*t))<2e-6,'frame '+i);
 }
 const other=wave(s,64);
 assert(Math.max(...v.map((x,i)=>Math.abs(x-other[i])))<.00001);
 const short=wave({...s,duration:.055});
 assert(short.slice(0,560).every(x=>!x));
 assert(short.slice(650,1500).some(Boolean));
 const hot=wave({...s,settings:{...s.settings,blend:98}});
 assert(hot.slice(190,1000).some(Boolean));
});

test('bypass and solo keep the existing endpoint response and eliminate duplicate models',()=>{
 const {song,track,physical}=fixture();
 track.articulation.blend=0;
 let s=stroke(song);assert(!presetFirst(s));assert(wave(s).every(x=>x===0));assert.deepEqual(zone(s),zone());
 track.articulation.blend=100;
 s=stroke(song);assert(!presetFirst(s));assert(replacesSample(s));assert.deepEqual(wave(s),wave({...s,presetEligible:undefined}));
 track.articulation.blend=65;
 s=stroke(song);assert(wave({...s,sampleOnly:true}).every(x=>!x));
 physical.companion.enabled=true;
 s=stroke(song);assert(!presetFirst(s));assert.deepEqual(wave(s),wave({...s,presetEligible:undefined}));
 physical.enabled=false;assert(!stroke(song));
});

test('manual marks, locks and unsupported strings stay on their original path',()=>{
 for(const field of [{protected:true},{autoHold:true},{autoKept:{}},{notation:{articulation:'staccato'}},
     {actions:quickActions('finger')},...['normal','slap','pop','pick','finger','hammer','pull','slide','dead','palmMute','tap'].map(articulation=>({articulation}))]){
   const {song,note,track}=fixture();
   Object.assign(note,field);
   assert(!presetFirst(stroke(song)),JSON.stringify(field));
   assert(!presetFirst(auditionStroke(track,43,100,note.articulation,undefined,note.actions,note)));
 }
 const {track}=fixture();
 for(const patch of [gm(0,'Piano'),gm(24,'Nylon guitar'),gm(32,'Acoustic Bass'),
     gm(35,'Fretless Bass'),gm(38,'Synth Bass'),gm(0,'Kit',true)]){
   assert(!supportsPresetFirst({...track,instrument:patch}),patch.name);
 }
 assert(supportsPresetFirst({...track,instrument:gm(27,'Electric Guitar')}));
 assert(presetFirst(auditionStroke(track,43,100)));
});

test('same-string launches and targets keep their stroke, including chains and slide previews',()=>{
 const {song,track,note}=fixture();
 note.duration=480;
 track.notes.push({...makeNote(45,960,480),articulation:'hammer'},
   {...makeNote(43,1440,480),articulation:'pull'},
   {...makeNote(47,1920,480),articulation:'slide'}, makeNote(43,2880,400));
 const events=hits(song);
 assert.deepEqual(events.map(e=>e.stroke.from),[undefined,43,45,43,undefined]);
 assert.deepEqual(events.map(e=>presetFirst(e.stroke)),[false,false,false,false,true]);
 assert(!presetFirst(auditionStroke(track,43,100,undefined,undefined,undefined,note)));
 assert(!presetFirst({...events.at(-1).stroke,from:38}));
});

test('both sides of a compatible velocity split preserve gain cells, automation and user contour',()=>{
 const {song,track,note}=fixture();
 track.variation={mode:'velocity',threshold:100,fade:12,alternate:gm(33,'Electric Bass')};
 track.automation=[{tick:120,parameter:'tone',value:47}];
 note.contour={impactTrim:3};
 const plan=buildPlan(song,true);
 const on=plan.events.filter(e=>e.on);
 assert.equal(on.length,2);
 const old=structuredClone(song);
 delete old.tracks[0].articulation.physical.presetFirst;
 const controls=plan.events.filter(e=>e.control);
 assert(controls.length>0);
 assert.deepEqual(controls,buildPlan(old,true).events.filter(e=>e.control));
 for(const e of on){
   assert(presetFirst(e.stroke));
   assert.equal(e.touch.contour.impactTrim,3);
   assert.equal(attackVelocity(e),100);
 }
 plan.attacks.get(track.id).get(note.id).value=40;
 assert.deepEqual(on.map(attackVelocity),[40,0]);
 track.variation.alternate=gm(40,'Violin');
 assert(!supportsPresetFirst(track));
 assert(hits(song).every(e=>!presetFirst(e.stroke)));
});
