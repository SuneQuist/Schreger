'use strict';
// Original diagnostic pattern. MIDI format 0, 480 PPQ, 120 BPM. One
// eighth-note attack per step. Only the indicated controls vary by case.
const fs=require('node:fs');
const path=require('node:path');

const cases={
  plain:'No controller messages',
  setup:'CC11 at 127, CC1 and channel pressure at zero, repeated CC7 at 100',
  expression:'CC11 at 127',
  modulation:'CC1 at zero',
  pressure:'Channel pressure at zero',
  reset:'CC121 reset at tick zero',
  volume:'Repeated identical CC7 at 100',
  fixed:'CC11 held at 91',
  moving:'CC11 changes every eight attacks',
  expressive:'Changing CC11 and intentionally varied note velocities',
  short:'Seven attacks with CC11 held at 91'
};

function controllerMidi(kind='setup', options={}){
  if(!Object.hasOwn(cases,kind))throw Error('Unknown fixture '+kind);
  const count=options.count??options.velocities?.length??options.keys?.length??(kind==='short'?7:63);
  const keys=options.keys??[60,62,64,66];
  const velocities=options.velocities??(kind==='expressive'?[68,79,88,103,84,86,71,58]:[126]);
  const program=options.program??0;
  const midi=(v,min=0)=>Number.isInteger(v)&&v>=min&&v<=127;
  if(!Number.isInteger(count)||count<1||count>20000||!midi(program)||
     !keys.length||!keys.every(v=>midi(v))||!velocities.length||!velocities.every(v=>midi(v,1)))
    throw RangeError('Choose valid MIDI keys, positive velocities, program and 1–20,000 attacks.');

  const name=Buffer.from('Track 1');
  const events=[0,0xff,3,name.length,...name,0,0xff,0x51,3,7,0xa1,0x20,0,0xc0,program];
  const cc=(id,v)=>events.push(0,0xb0,id,v);
  if(kind==='setup'||kind==='expression')cc(11,127);
  if(kind==='setup'||kind==='modulation')cc(1,0);
  if(kind==='setup'||kind==='pressure')events.push(0,0xd0,0);
  if(kind==='reset')cc(121,0);
  if(kind==='fixed'||kind==='short')cc(11,91);
  for(let i=0;i<count;i++){
    if((kind==='setup'||kind==='volume')&&i%8===0)cc(7,100);
    if((kind==='moving'||kind==='expressive')&&i%8===0)
      cc(11,[91,111,118,102,83,98,114,94][(i/8)%8]);
    const key=keys[i%keys.length];
    events.push(0,0x90,key,velocities[i%velocities.length],0x81,0x70,0x80,key,0);
  }
  events.push(0,0xff,0x2f,0);
  const header=Buffer.from('4d546864000000060000000101e04d54726b00000000','hex');
  header.writeUInt32BE(events.length,18);
  return Buffer.concat([header,Buffer.from(events)]);
}

function writeFixtures(folder){
  fs.mkdirSync(folder,{recursive:true});
  for(const name of Object.keys(cases)){
    const file=path.join(folder,'Track1-'+name+'.mid'),data=controllerMidi(name);
    if(!fs.existsSync(file))fs.writeFileSync(file,data,{flag:'wx'});
    else if(!fs.readFileSync(file).equals(data))throw Error('Existing MIDI differs. Choose a new folder for '+file);
  }
}

module.exports={controllerMidi,cases,writeFixtures};
if(require.main===module){
  if(!process.argv[2])throw Error('Usage: node tests/controller-fixture.cjs output-folder');
  writeFixtures(process.argv[2]);
}
