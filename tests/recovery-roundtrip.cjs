// Run from Studio after compiling tests/tsconfig.json with CommonJS emit.
// node tests/recovery-roundtrip.cjs path/to/compiled path/to/exercises
const path=require('node:path'),fs=require('node:fs'),assert=require('node:assert/strict');
const use=id=>require(path.resolve(process.argv[2],id));
global.DOMParser=require('@xmldom/xmldom').DOMParser;
const {createProject,gm,makeTrack,makeNote,parseProject}=use('core/project');
const {withInterpretation}=use('core/intelligence');
const {buildPlan}=use('audio/plan');
const {parseMusicXml}=use('core/import/musicxml'),{parseMidi}=use('core/import/midi');
const {exportMidi}=use('export/midi'),{exportMusicXml}=use('export/musicxml');
const out=path.resolve(process.argv[3]);
fs.mkdirSync(out,{recursive:true});
for(const voice of ['original','natural','expressive']){
  const p=createProject();
  p.name='Playback check '+voice;
  p.bars=2;
  p.tracks=[[40,'Violin',69],[33,'Finger Bass',43],[73,'Flute',69]].map(([program,label,pitch],i)=>{
    const t=makeTrack(gm(program,label));t.id='part'+i;
    t.notes=[{...makeNote(pitch,i*1920,i===1?550:1536,92),id:'note'+i}];
    return withInterpretation(t,voice);
  });
  const clean=parseProject(JSON.stringify(p));
  const signature=song=>JSON.stringify(buildPlan(song).events);
  const base=signature(clean);
  for(const [suffix,save,read] of [
    ['music.json',JSON.stringify,parseProject],
    ['mid',song=>exportMidi(song,true),bytes=>parseMidi(bytes).embeddedProject],
    ['musicxml',song=>exportMusicXml(song,true),xml=>parseMusicXml(xml).embeddedProject]
  ]){
    const data=save(clean),again=read(data);
    assert.deepEqual(again,clean);
    assert.equal(signature(again),base);
    fs.writeFileSync(path.join(out,voice+'.'+suffix),data);
    console.log('PASS',voice,suffix,'saved project and playback events');
  }
  for(const plain of [parseMidi(exportMidi(clean)),parseMusicXml(exportMusicXml(clean))]){
    assert.equal(plain.parts.length,3);assert.equal(plain.embeddedProject,undefined);
    assert.equal(plain.parts.reduce((n,t)=>n+t.notes.length,0),3);
  }
  console.log('PASS',voice,'plain MIDI and MusicXML');
}
