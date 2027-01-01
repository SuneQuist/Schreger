// Reopen and reproduce all new actions and verify the actual attacked SoundFont zones.
// Run from the candidate Studio root after rc642-measure.py.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createServer} from 'vite';
import {DOMParser} from '@xmldom/xmldom';
import {BasicSoundBank,SoundBankLoader} from 'spessasynth_core';
globalThis.DOMParser=DOMParser;
const root=path.resolve(process.argv[2]||'Listening');
const read=f=>fs.readFileSync(path.join(root,f));
const meta=f=>JSON.parse(read('Data/'+f+'.json'));
const write=(name,rows)=>fs.writeFileSync(path.join(root,'Data/'+name+'.json'),JSON.stringify(rows,null,2)+'\n');
const digest=b=>createHash('sha256').update(b).digest('hex');
const server=await createServer({configFile:false,appType:'custom',logLevel:'error',optimizeDeps:{noDiscovery:true},server:{middlewareMode:true,hmr:false,watch:null}});
const load=name=>server.ssrLoadModule('/src/'+name+'.ts');
try{
 const {parseProject}=await load('core/project');
 const {approveReconstruction,bakeReconstruction,restoreRebuilt}=await load('core/reconstruction');
 const {reconstructScore,naturalOptions}=await load('core/reconstruct-score');
 const {interpretPhrase}=await load('core/phrase-performance');
 const {withInterpretation}=await load('core/intelligence');
 const {buildPlan,attackVelocity}=await load('audio/plan');
 const {parseMidi}=await load('core/import/midi');
 const {parseMusicXml}=await load('core/import/musicxml');
 const {exportMidi}=await load('export/midi');
 const {exportMusicXml}=await load('export/musicxml');
 const {generalUser,processor}=meta('candidate');
 const raw=fs.readFileSync('public/soundfonts/generaluser.sf2');
 assert.equal(digest(raw),generalUser);
 assert.equal(digest(fs.readFileSync('public/audio/spessasynth_processor.min.js')),processor);
 for(const version of ['rc633','rc64'])assert.equal(meta(version).generalUser,generalUser);
 await BasicSoundBank.ready;
 const library=SoundBankLoader.fromArrayBuffer(raw.buffer.slice(raw.byteOffset,raw.byteOffset+raw.byteLength));
 const address=p=>[p.bankMSB,p.bankLSB,p.program,!!p.isDrum].join('-');
 const voices=(patch,k,v)=>library.presets.find(p=>address(p)===address(patch)).getVoiceParameters(k,v).map(v=>v.sample);
 const score=id=>parseProject(read('Projects/'+id+'.music.json').toString());
 const geometry=t=>t.notes.map(n=>[n.id,n.key,n.start,n.duration]);
 const written=t=>t.notes.map(n=>[n.id,n.key,n.start,n.duration,n.velocity,n.actions,n.inferredAction]);
 const clean=p=>parseProject(JSON.stringify(p));
 const events=p=>{
   const noteId=new Map(),plan=buildPlan(p,false,generalUser,(e,n)=>noteId.set(e,n.id),48000);
   return JSON.parse(JSON.stringify(plan.events.filter(e=>!e.companion&&!e.control).map(e=>({
    note:noteId.get(e),key:e.key,on:e.on,time:e.time,velocity:attackVelocity(e),voice:e.lane,
    ...(e.on&&{gesture:e.touch?.gesture,contour:e.touch?.contour})
   }))));
 };
 const measures=[],decisions=[];
 const lines=read('Data/Audio.csv').toString().trim().split(/\r?\n/).slice(1);
 assert.equal(lines.length,30);
 for(const line of lines){
   const fields=line.split(','),id=fields[0],[part,number]=id.split('-');
   assert.equal(digest(read('Audio/'+id+'.wav')),fields.at(-1),id+' WAV');
   const base=score(part+'-01-Natural'),source=base.tracks[0],p=score(id),track=p.tracks[0],data=meta(id);
   assert.deepEqual(geometry(source),geometry(track),id+' reopened geometry');
   assert.deepEqual(source.instrument,track.instrument);
   assert.deepEqual(source.intelligence.profile,track.intelligence.profile);
   const on=data.events.filter(e=>e.on),changed=[];
   for(const e of on){
     const n=source.notes.find(x=>x.id===e.note);
     const old=voices(source.instrument,e.key,n.velocity),actual=voices(track.instrument,e.key,e.velocity);
     assert(old.length>0&&actual.length>0);
     if(old.length!==actual.length||!old.every(a=>actual.includes(a)))changed.push(n.id);
   }
   const report={id,notes:source.notes.length,changedLayers:changed,sourceProgram:source.instrument.program,
     gestures:on.filter(e=>e.gesture).length,connected:on.filter(e=>e.gesture?.from!==undefined).length};
   if(number==='01'){
    for(const mode of ['original','natural','expressive']){
      const t=withInterpretation(source,mode),project={...base,tracks:[t]};
      const choices=interpretPhrase(project,t,generalUser,48000).filter(d=>d.actions);
      const played=events(project).filter(e=>e.gesture);
      if(mode==='original'){assert.equal(choices.length,0);assert.equal(played.length,0);}
      else{assert(choices.length>0,part+' '+mode);assert.equal(played.length,choices.length);}
      decisions.push({part,mode,count:choices.length,choices});
    }
   }
   if(+number>=4){
     const expected=data.events.map(({note,key,on,time,velocity,voice,gesture,contour})=>({
       ...(note&&{note}),key,on,time,velocity,voice,...(gesture&&{gesture}),...(contour&&{contour})}));
     assert.deepEqual(events(p),expected,id+' reopened');
     for(const [format,embedded] of [['Midi',parseMidi(exportMidi(p,true)).embeddedProject],['MusicXML',parseMusicXml(exportMusicXml(p,true)).embeddedProject]]){
       assert(embedded);assert.deepEqual(written(embedded.tracks[0]),written(track));
       assert.deepEqual(events(embedded),expected,id+' '+format);
     }
     assert.deepEqual(written(restoreRebuilt(track)),written(source),id+' restore');
     const gestures=number==='04';
     const proposals=reconstructScore(base,{...naturalOptions,velocity:!gestures});
     let input=base;
     if(gestures){
       proposals[0].notes=proposals[0].notes.filter(n=>n.actions).map(({id,actions,reason})=>({id,actions,reason}));
       input={...base,tracks:[{...source,intelligence:{...source.intelligence,performance:false}}]};
       assert(track.notes.every((n,i)=>n.velocity===source.notes[i].velocity));
     }
     const generated=clean(bakeReconstruction(approveReconstruction(input,proposals),undefined,true));
     assert.deepEqual(written(generated.tracks[0]),written(track),id+' regenerated');
     assert.deepEqual(events(generated),expected,id+' regenerated plan');
     Object.assign(report,{regenerated:true,reopened:true,restored:true,embeddedMidi:true,embeddedMusicXml:true});
   }
   console.log('PASS',id,changed.length,'layer changes,',report.gestures,'gestures,',report.connected,'linked');
   measures.push(report);
 }
 write('Checks',measures);write('Interpretation',decisions);
}finally{await server.close()}
