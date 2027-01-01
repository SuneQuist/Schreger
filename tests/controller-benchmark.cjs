'use strict';
// Run with two CommonJS outputs of tests/tsconfig.json, built from RC64
// and the candidate. A third argument writes the MIDI inputs for listening.
// node tests/controller-benchmark.cjs old-out new-out Inputs > Controllers.json
const path=require('node:path');
const assert=require('node:assert/strict');
const {controllerMidi,cases,writeFixtures}=require('./controller-fixture.cjs');

function core(folder){
  const load=name=>require(path.resolve(folder,name));
  const {parseMidi}=load('core/import/midi');
  const {openImportedScore}=load('core/import/placement');
  const {gm,parseProject}=load('core/project');
  const {newPart}=load('core/intelligence');
  const {naturalOptions,reconstructScore}=load('core/reconstruct-score');
  const {approveReconstruction,applicable,withoutReconstruction}=load('core/reconstruction');
  const {buildPlan,attackVelocity}=load('audio/plan');
  const {exportMidi}=load('export/midi');
  const settings={...naturalOptions,style:'natural',strength:82,respect:true};

  function read(bytes){
    const score=parseMidi(bytes);
    assert.equal(score.parts.length,1);
    const {project}=openImportedScore(score,[{part:score.parts[0],instrument:gm(0,'Grand Piano')}]);
    project.tracks=project.tracks.map(newPart);
    project.seed=12345;
    return project;
  }

  // This fixture has a single monophonic lane with no timing or length edits.
  // Read actual planner attacks separately from the review and approval rows.
  function playback(project){
    const {events}=buildPlan(project);
    const notes=events.filter(e=>!e.control);
    return {
      velocities:notes.filter(e=>e.on).map(e=>attackVelocity(e)),
      positions:notes.map(e=>[e.on,e.key,e.time,e.lane]),
      controls:events.filter(e=>e.control).map(e=>[e.time,e.lane,e.control])
    };
  }
  function evaluate(p){
    const original=JSON.stringify(p);
    const track=p.tracks[0],written=track.notes.map(n=>n.velocity);
    const scope=new Map([[track.id,new Set(track.notes.map(n=>n.id))]]);
    const before=playback(p);
    assert.deepEqual(before.velocities,written,'Unexpected input event velocity');
    const review=project=>reconstructScore(project,settings,scope);
    const apply=(project,parts)=>approveReconstruction(project,parts,scope);
    const rowsFor=rows=>track.notes.map(n=>rows?.get(n.id)?.velocity??n.velocity);
    const parts=review(p),part=parts[0];
    const proposed=rowsFor(new Map(part.notes.map(row=>[row.id,row])));
    const approvedProject=apply(p,parts);
    const approvals=applicable(approvedProject.tracks[0],approvedProject);
    const approved=rowsFor(approvals);
    assert.deepEqual(approved,proposed,'Approval differs from preview');
    assert.equal(approvals?.size??0,part.notes.length,'Approval count differs');
    const reopened=parseProject(JSON.stringify(approvedProject));
    // Applying an empty review can retain existing approvals. Inspect the
    // new review directly as well so that case cannot mask a regression.
    const secondReview=review(reopened);
    assert.deepEqual(secondReview[0].notes,part.notes,'Reevaluation changed the proposal');
    const rescored=apply(reopened,secondReview);
    const restored=withoutReconstruction(reopened,scope);
    const embedded=parseMidi(exportMidi(approvedProject,true)).embeddedProject;
    assert.ok(embedded,'MIDI project missing');
    const plans={};
    for(const [stage,project] of Object.entries({applied:approvedProject,reopened,rescored,restored,embedded})){
      const current=project.tracks[0],plan=playback(project);
      assert.deepEqual(current.notes,track.notes,stage+' changed the written score');
      assert.deepEqual(current.automation,track.automation,stage+' changed controller lanes');
      assert.deepEqual(plan.controls,before.controls,stage+' changed controller events');
      assert.deepEqual(plan.positions,before.positions,stage+' moved note events');
      assert.deepEqual(plan.velocities,stage==='restored'?written:approved,stage+' attack velocity mismatch');
      assert.deepEqual(current.reconstruction,stage==='restored'?undefined:approvedProject.tracks[0].reconstruction,
        stage+' unexpected approvals');
      plans[stage]=plan.velocities;
    }
    const midi=bake=>parseMidi(exportMidi(approvedProject,false,bake)).parts[0];
    const standard=midi(false),baked=midi(true);
    assert.deepEqual(standard.notes.map(n=>n.velocity),written,'Standard MIDI changed written velocities');
    assert.deepEqual(baked.notes.map(n=>n.velocity),approved,'Baked MIDI differs from planner');
    assert.deepEqual(baked.automation,standard.automation,'Baked MIDI changed automation');
    assert.equal(JSON.stringify(p),original,'Original project mutated');

    const fields=[...new Set(part.notes.flatMap(row=>Object.keys(row)))].filter(k=>k!=='id'&&k!=='reason').sort();
    return {
      diagnosis:part.diagnosis,reasons:part.reasons,
      proposedRows:part.notes.length,approvedRows:approvals?.size??0,fields,
      changedAttacks:approved.filter((v,i)=>v!==written[i]).length,
      minimum:Math.min(...approved),maximum:Math.max(...approved),distinct:new Set(approved).size,
      automationPoints:track.automation?.length??0,controllerEvents:before.controls.length,
      velocities:{written,proposed,approved,...plans}
    };
  }
  return {settings,read,parseProject,evaluate};
}

function benchmark(oldFolder,newFolder,inputs){
  if(!oldFolder||!newFolder)throw Error('Usage: node tests/controller-benchmark.cjs old-out new-out [Inputs]');
  const old=core(oldFolder),current=core(newFolder);
  assert.deepEqual(current.settings,old.settings,'Review defaults changed between builds');
  if(inputs)writeFixtures(inputs);
  const runs={};
  for(const [kind,description] of Object.entries(cases)){
    const bytes=controllerMidi(kind);
    const original=old.read(bytes),fresh=current.read(bytes);
    const legacy=current.parseProject(JSON.stringify(original));
    const previous=old.evaluate(original),candidate=current.evaluate(fresh),saved=current.evaluate(legacy);
    assert.deepEqual(fresh.tracks[0].automation,original.tracks[0].automation,kind+' MIDI import automation');
    assert.deepEqual(legacy.tracks[0].automation,original.tracks[0].automation,kind+' legacy automation');
    assert.deepEqual(candidate.velocities,saved.velocities,kind+' legacy and fresh velocities differ');
    assert.deepEqual(candidate.velocities.written,previous.velocities.written,kind+' source velocities changed');
    runs[kind]={description,previous,candidate,saved};
  }
  return {
    input:'Synthetic MIDI piano, 120 BPM, eighth notes, 480 PPQ. No measured preset or humanization.',
    scope:'All notes selected on Track 1',settings:current.settings,
    builds:{previous:'Old MIDI import',candidate:'New MIDI import',saved:'New version opening an old saved project'},
    checks:'Every run verifies proposal, approval, playback, JSON reopen, reevaluation, restore, embedded MIDI, standard and baked MIDI velocities, original notes, timing and automation integrity.',
    runs
  };
}

if(require.main===module){
  const report=benchmark(...process.argv.slice(2));
  // Keep the numeric velocity arrays on single lines for comparison.
  const text=JSON.stringify(report,null,2).replace(/\[\s*\d+(?:,\s*\d+)*\s*\]/g,a=>JSON.stringify(JSON.parse(a)));
  console.log(text);
}
