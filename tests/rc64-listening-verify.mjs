// Final planner check, independent of browser timing. Pass the extracted
// Study/Listening folder. Run from the RC64 Studio directory.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createServer} from 'vite';
import {DOMParser} from '@xmldom/xmldom';
globalThis.DOMParser=DOMParser;
const root=path.resolve(process.argv[2]||'Listening');
const read=f=>fs.readFileSync(path.join(root,f));
const meta=f=>JSON.parse(read('Data/'+f+'.json'));
const digest=b=>createHash('sha256').update(b).digest('hex');
const appPath=f=>fs.readFileSync(path.resolve(f));
const server=await createServer({configFile:false,appType:'custom',logLevel:'error',optimizeDeps:{noDiscovery:true},server:{middlewareMode:true,hmr:false,watch:null}});
const load=name=>server.ssrLoadModule('/src/'+name+'.ts');
try{
  const {parseProject}=await load('core/project');
  const {approveReconstruction,withoutReconstruction}=await load('core/reconstruction');
  const {reconstructScore,naturalOptions}=await load('core/reconstruct-score');
  const {buildPlan,attackVelocity}=await load('audio/plan');
  const {regionFor}=await load('core/instrument-profile');
  const {parseMidi}=await load('core/import/midi');
  const {parseMusicXml}=await load('core/import/musicxml');
  const {exportMidi}=await load('export/midi');
  const {exportMusicXml}=await load('export/musicxml');
  const {applyBalance}=await load('core/balance-mix');
  const {generalUser,museScore,processor}=meta('candidate');
  const score=id=>parseProject(read('Projects/'+id+'.music.json').toString());
  assert.equal(digest(appPath('public/soundfonts/generaluser.sf2')),generalUser);
  assert.equal(digest(appPath('public/soundfonts/musescore-general.sf3')),museScore);
  assert.equal(digest(appPath('public/audio/spessasynth_processor.min.js')),processor);
  const eventLog=(project,base)=>{
    const map=new Map();
    const plan=buildPlan(project,false,generalUser,(e,n)=>map.set(e,n.id),48000);
    return JSON.parse(JSON.stringify(plan.events.filter(e=>!e.control&&!e.companion).map(e=>{
      const track=plan.lanes[e.lane].sourceTrackId,velocity=attackVelocity(e);
      const r=regionFor(base.tracks.find(t=>t.id===track)?.intelligence?.profile,e.key,velocity);
      return {track,note:map.get(e),key:e.key,on:e.on,time:e.time,velocity,voice:e.lane,
        ...(e.on&&{stroke:e.stroke?.strike,contour:e.touch?.contour,region:r?[r.low,r.high]:null})};
    })));
  };
  const clean=p=>parseProject(JSON.stringify(p));
  const takeNames=['04-Reconstructed','05-Balanced','06-Timing','07-No-expression'];
  for(const bank of ['GeneralUser','MuseScore']){
    const base=score(bank+'-02-Natural');
    const original=JSON.stringify(base);
    const originalEv=eventLog(base,base);
    assert.deepEqual(originalEv,meta(bank+'-02-Natural').events,bank+' natural performance changed from RC63.3');
    for(const label of takeNames){
      const id=bank+'-'+label;
      const data=meta(id),p=score(id);
      const settings=label==='06-Timing'?{...naturalOptions,timing:true,length:true}:
        label==='07-No-expression'?{...naturalOptions,expression:false}:naturalOptions;
      const renewed=approveReconstruction(base,reconstructScore(base,settings));
      const generated=clean(data.balance?applyBalance(renewed,data.balance.rows):renewed);
      const approvals=p=>JSON.parse(JSON.stringify(p.tracks.map(t=>t.reconstruction)));
      assert.deepEqual(approvals(generated),approvals(p),id+' approved rows mismatch');
      assert.deepEqual(generated.tracks.map(t=>t.sound.volume),p.tracks.map(t=>t.sound.volume),id+' faders');
      assert.deepEqual(base.tracks.map(t=>t.notes),p.tracks.map(t=>t.notes),id+' score changed');
      assert.deepEqual(eventLog(p,base),data.events,id+' reopened plan mismatch');
      assert.deepEqual(eventLog(generated,base),data.events,id+' recomputed plan mismatch');
      assert.deepEqual(eventLog(embedded(parseMidi(exportMidi(p,true))),base),data.events,id+' embedded MIDI mismatch');
      assert.deepEqual(eventLog(embedded(parseMusicXml(exportMusicXml(p,true))),base),data.events,id+' embedded MusicXML mismatch');
      assert.deepEqual(eventLog(withoutReconstruction(p),base),originalEv,id+' restore mismatch');
      assert.equal(JSON.stringify(base),original,'Base mutated');
      console.log('PASS',id,'recomputed approvals, serialized faders, plan, restore, embedded MIDI and MusicXML ·',data.events.length,'events');
    }
    function embedded(parsed){assert.ok(parsed.embeddedProject,'Embedded payload missing');return parsed.embeddedProject}
  }
  const lines=read('Data/Audio.csv').toString().trim().split(/\r?\n/).slice(1);
  assert.equal(lines.length,14);
  for(const line of lines){
    const row=line.split(',');
    assert.equal(digest(read('Audio/'+row[0]+'.wav')),row.at(-1),row[0]);
  }
  console.log('PASS Both banks, current worklet and all 14 matched WAV digests');
}finally{await server.close()}
