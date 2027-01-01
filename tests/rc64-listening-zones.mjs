// Confirm exact dry velocity-layer membership at every actually scheduled attack.
// This is separate from the coarser profile grid used to propose dynamics.
import {createServer} from 'vite';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {DOMParser} from '@xmldom/xmldom';
import {BasicSoundBank,SoundBankLoader} from 'spessasynth_core';
globalThis.DOMParser=DOMParser;
const [rootArg,outputArg,stage]=process.argv.slice(2);
if(!['baseline','candidate'].includes(stage))throw Error('Use <studio-root> <listening-dir> baseline|candidate');
const root=path.resolve(rootArg),out=path.resolve(outputArg);
const server=await createServer({root,configFile:false,appType:'custom',logLevel:'error',optimizeDeps:{noDiscovery:true},server:{middlewareMode:true,hmr:false,watch:null}});
const load=name=>server.ssrLoadModule('/src/'+name+'.ts');
const read=f=>JSON.parse(fs.readFileSync(path.join(out,f+'.json')));
const write=(f,v)=>fs.writeFileSync(path.join(out,f+'.json'),JSON.stringify(v,null,2)+'\n');
const digest=b=>createHash('sha256').update(b).digest('hex');
try{
  const {createProject,PPQ,makeTrack,makeNote,gm,songTicks,parseProject}=await load('core/project');
  const {exportMidi}=await load('export/midi');
  const {exportMusicXml}=await load('export/musicxml');
  const {parseMidi}=await load('core/import/midi');
  const {parseMusicXml}=await load('core/import/musicxml');
  const {openImportedScore}=await load('core/import/placement');
  const {shapePhrase}=await load('core/humanize');
  const {TempoMap}=await load('core/tempo');
  const {withInterpretation}=await load('core/intelligence');
  const {interpretPhrase}=await load('core/phrase-performance');
  const {buildPlan,attackVelocity}=await load('audio/plan');
  const {openPresetSampler}=await load('audio/preset-sampler');
  const getVel=p=>buildPlan(p).events.filter(x=>x.on&&!x.control&&!x.companion).map(attackVelocity);
  const p={...createProject(),name:'Velocity 126 check',tracks:[makeTrack(gm(0,'Grand Piano'))],bars:2};
  p.tracks[0].notes=[60,62,64,67,64,62,60].map((k,i)=>makeNote(k,i*PPQ,PPQ*.8,126));
  const score=parseMidi(exportMidi(p));
  assert.equal(score.embeddedProject,undefined);
  const imp=openImportedScore(score,score.parts.map(part=>({part,instrument:gm(part.program||0,part.name,part.percussion)}))).project;
  const t=imp.tracks[0],natural=withInterpretation(t,'natural'),tempo=new TempoMap(imp);
  t.id='piano';t.notes.forEach((n,i)=>n.id='v'+i);
  natural.id='piano';
  assert.ok(t.notes.every(n=>n.entryVelocity==='authored'&&n.entryDuration==='authored'&&n.velocity===126));
  function phrase(preserveDynamics){
    return shapePhrase(t.notes,new Set(t.notes.map(n=>n.id)),{kind:'humanize',style:'phrase',timingMs:0,velocity:30,
      keepChords:true,preserveDynamics},tempo,songTicks(imp),n=>String(n.key)).notes.map(n=>n.velocity);
  }
  const perf={...imp,tracks:[natural]},diagnostics={keys:t.notes.map(n=>n.key),velocities:getVel(imp),natural:getVel(perf),
    phraseDecisions:interpretPhrase(perf,natural).length,preserved:phrase(true),unprotected:phrase(false)};
  if(stage==='baseline'){
    fs.writeFileSync(path.join(out,'Projects','Seven-attacks.mid'),exportMidi(p));
    const fixture=read('Projects/GeneralUser-02-Natural.music');
    fs.writeFileSync(path.join(out,'Projects','Ensemble.mid'),exportMidi(fixture));
    fs.writeFileSync(path.join(out,'Projects','Ensemble.musicxml'),exportMusicXml(fixture));
  }else{
    const {reconstructScore,naturalOptions}=await load('core/reconstruct-score');
    const {approveReconstruction}=await load('core/reconstruction');
    const rc=approveReconstruction(imp,reconstructScore(imp,naturalOptions));
    const reopened=parseProject(JSON.stringify(rc));
    diagnostics.approved=getVel(rc);diagnostics.reopened=getVel(reopened);
    diagnostics.embeddedMidi=getVel(parseMidi(exportMidi(rc,true)).embeddedProject);
    diagnostics.embeddedMusicXML=getVel(parseMusicXml(exportMusicXml(rc,true)).embeddedProject);
    diagnostics.plainMidi=parseMidi(exportMidi(rc)).parts[0].notes.map(n=>n.velocity);
    assert.deepEqual(diagnostics.plainMidi,diagnostics.velocities);
    for(const k of ['reopened','embeddedMidi','embeddedMusicXML'])assert.deepEqual(diagnostics[k],diagnostics.approved,k);
    assert.ok(new Set(diagnostics.approved).size>1);
    write('Projects/Seven-attacks-RC64.music',rc);
  }
  write('Data/'+stage+'-import',diagnostics);console.log(diagnostics);
  for(const [bank,filename] of [['GeneralUser','generaluser.sf2'],['MuseScore','musescore-general.sf3']]){
    const raw=fs.readFileSync(path.join(root,'public','soundfonts',filename));
    const bytes=()=>raw.buffer.slice(raw.byteOffset,raw.byteOffset+raw.byteLength);
    const written=read('Projects/'+bank+'-02-Natural.music');
    const actualDigest=digest(raw);
    assert.ok(written.tracks.every(t=>t.intelligence.profile?.digest===actualDigest));
    const sampler=await openPresetSampler(bytes(),48000);
    await BasicSoundBank.ready;
    const library=SoundBankLoader.fromArrayBuffer(bytes());
    const address=p=>[p.bankMSB,p.bankLSB,p.program,p.isDrum].join('-');
    const labels=fs.readdirSync(path.join(out,'Data')).filter(s=>s.startsWith(bank+'-0')&&(stage==='baseline'?+s[bank.length+2]<=3:+s[bank.length+2]>3));
    const zones={digest:actualDigest,takes:{}};
    const cache=new Map();
    const voices=(patch,k,v)=>library.presets.find(p=>address(p)===address(patch)).getVoiceParameters(k,v).map(v=>v.sample);
    try{
      for(const file of labels.sort()){
        const label=file.slice(bank.length+1,-5),events=read('Data/'+bank+'-'+label).events.filter(e=>e.on);
        const attacks=[];
        for(const e of events){
          const t=written.tracks.find(t=>t.id===e.track);
          const n=t.notes.find(n=>n.id===e.note);
          assert.equal(n.key,e.key);
          const k=e.key,v=e.velocity,patch=t.instrument;
          const noteKey=[e.track,k,v].join('-');
          if(!cache.has(noteKey)){
            const z=sampler.zoneAt(patch,k,v);
            assert.ok(z);
            const dry=sampler.render(patch,k,v,300,260);
            const rms=(a,b)=>{
              let power=0;
              for(let i=48*a;i<48*b;i++)power+=dry.left[i]**2+dry.right[i]**2;
              return +(10*Math.log10(Math.max(1e-14,power/(96*(b-a))))).toFixed(4);
            };
            cache.set(noteKey,{range:[z.low,z.high],voices:z.voices,attackDb:rms(0,40),bodyDb:rms(40,240)});
          }
          const detail=cache.get(noteKey),before=voices(patch,k,n.velocity),after=voices(patch,k,v);
          const same=before.length===after.length&&before.every(a=>after.includes(a));
          attacks.push({id:n.id,track:e.track,key:k,time:e.time,from:n.velocity,to:v,...detail,
            zoneChanged:n.velocity<detail.range[0]||n.velocity>detail.range[1],sampleSetChanged:!same});
        }
        zones.takes[label]=attacks;
        console.log(bank,label,attacks.length,'attacks',attacks.filter(n=>n.zoneChanged).length,'outside written zone',
          attacks.filter(n=>n.sampleSetChanged).length,'changed sample set');
      }
    }finally{sampler.close();}
    write('Data/'+stage+'-zones-'+bank,zones);
  }
}finally{await server.close();}
