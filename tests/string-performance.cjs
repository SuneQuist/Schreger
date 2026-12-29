// Standalone Node CPU probe. Pass a CommonJS build of tests/tsconfig.json
// (outside a package with type=module). Redirect stdout to a CSV.
// No SoundFont, inspector, WAV encoding or file IO in the timed region.
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.resolve(process.argv[2],id));
const {BassModel}=load('audio/bass-model');
const {frettedPreset}=load('core/modelling');
const {defaultVibration}=load('core/physical');
const {DEFAULT_ARTICULATION}=load('core/articulation');
const cc=new Int16Array(128);
cc[7]=12800;cc[10]=8192;cc[11]=16256;cc[74]=8192;
const channels=[{midiControllers:cc,systemParameters:{gain:1,isMuted:false,fineTune:0},
  midiParameters:{pitchWheel:8192,pitchWheelRange:48,pressure:0}}];
const slots=new Map();
const rate=44100;
function run(quality, evolving, count, action, kind, velocity) {
  const b=new BassModel(rate), pair=[new Float32Array(rate),new Float32Array(rate)], outputs=[pair];
  const physical=frettedPreset('bass');
  if (evolving) physical.vibration=defaultVibration();
  physical.quality=quality;
  physical.strings.action=action;
  const settings={...DEFAULT_ARTICULATION,physical,blend:100,variation:0};
  const strokes=[43,38,33,28].slice(0,count).map((open,i)=>({
    kind,open,fret:0,electric:true,neighbour:i===3?33:open-5,seed:1234,duration:1,stringId:'bass/0/'+i,settings
  }));
  const start=process.cpuUsage();
  for(const s of strokes)b.press(0,s.open,velocity,s);
  const modes=b.voices.reduce((n,v)=>n+v.modes,0);
  for(let i=0;i<rate;i+=128)b.render(channels,1,slots,outputs,i,Math.min(128,rate-i));
  const {user,system}=process.cpuUsage(start);
  assert.ok(pair.every(ch=>ch.every(Number.isFinite)));
  const peak=pair.reduce((m,ch)=>ch.reduce((v,x)=>Math.max(v,Math.abs(x)),m),0);
  assert.ok(peak>0 && peak<=.24*count);
  return {ms:(user+system)/1000,peak,modes};
}
console.log('quality,engine,voices,action,gesture,velocity,allocatedModes,medianCpuMsPerAudioSecond,minMs,maxMs,peak');
for(const [action,kind,velocity] of [[43,'pop',98],[10,'slap',124],[90,'finger',40]]) {
  for(const quality of ['standard','high']) for(const evolving of [false,true]) for(const count of [1,4]) {
    const invoke=()=>run(quality,evolving,count,action,kind,velocity);
    const {peak,modes}=invoke();
    const times=Array.from({length:5},()=>{
      const r=invoke();
      assert.equal(r.peak,peak);
      return r.ms;
    }).sort((a,b)=>a-b);
    console.log([quality,evolving?'Evolving':'Classic',count,action,kind,velocity,modes,times[2],times[0],times[4],peak].join(','));
  }
}
