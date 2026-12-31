const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),id));
const {gm,makeTrack}=load('core/project');
const {toneProfile,useTone,playingProfile,usePlaying}=load('ui/track-profiles');
const track={...makeTrack(gm(33,'Finger Bass')),notes:[{id:'one',key:40,duration:230,start:50,velocity:100,protected:true,
  autoHold:true,contour:{air:1}}],autoPerformance:{enabled:true,style:'finger',variation:20}};
test('transfer shaping only within the original bank and preset, preserving all notes and the mix',()=>{
  const edited={...track,sound:{...track.sound,tone:74,pan:20},contour:{brillianceLate:3,trebleQuick:1}};
  const saved=JSON.stringify(toneProfile(edited));
  assert.deepEqual(useTone(track,saved),{...track,sound:{...track.sound,tone:74},contour:edited.contour});
  assert.equal(useTone(track,saved).notes,track.notes);
  assert.throws(()=>useTone({...track,instrument:{...track.instrument,bankId:'other'}},saved));
  assert.throws(()=>useTone(track,saved.replace('Late":3','Late":23')));
  assert.ok(!saved.includes('notes')&&!saved.includes('pan'));
});
test('recalling a playing profile preserves the target enable switch and cannot import notes',()=>{
  const config={enabled:true,variation:32,style:'funk',rhythm:true};
  const prefs=playingProfile(config);
  assert.deepEqual(prefs,{variation:32,style:'funk',rhythm:true});
  assert.deepEqual(usePlaying({...track.autoPerformance,enabled:false},JSON.stringify({...prefs,notes:[1],enabled:true})),
    {...config,enabled:false});
  assert.throws(()=>usePlaying(config,JSON.stringify({...prefs,style:'unknown'})));
  assert.throws(()=>usePlaying(config,JSON.stringify({...prefs,variation:-1})));
  assert.throws(()=>usePlaying(config,JSON.stringify({...prefs,rhythm:'true'})));
});
