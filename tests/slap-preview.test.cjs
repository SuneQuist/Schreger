const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),id));
const {gm,createProject,parseProject}=load('core/project');
const {buildPlan}=load('audio/plan');
const {createSlapPreview,retainSlapPreview,applySlapPreview}=load('core/slap-preview');

// Experiment R's input grid, in 120-tick units. No reference labels, learned
// parameters, bank or special IDs are needed for these checks.
const clicks=[
  [38,16],[39,24],[28,32],[38,38],[38,42],[33,44],[35,46],[28,48],[35,50],[35,52],
  [49,54],[50,56],[38,58],[38,60],[28,64],[28,68],[28,69],[28,71],[43,72],[28,76],
  [28,77],[28,79],[43,80],[28,84],[33,88],[35,90],[33,92],[43,96],[38,98],[38,100],
  [42,102],[38,104],[33,106],[33,108],[33,110],[38,112],[42,114],[38,116],[43,118],
  [43,120],[38,122],[42,124],[38,126]
];
const modes=['follow','thumb','connect'];
function fixture(rows=clicks) {
  const p=createProject(),t=p.tracks[0];
  p.bars=8;p.bpm=135;p.seed=541;
  t.instrument=gm(36,'Slap Bass 1');
  t.autoPerformance={enabled:true,style:'funk',rhythm:true,variation:20};
  t.notes=rows.map(([key,pos],i)=>({id:'n'+(i+1),start:pos*120,key,duration:120,velocity:100}));
  return p;
}
function preview(p,mode,ids=p.tracks[0].notes.map(n=>n.id)){
  return createSlapPreview(p,p.tracks[0].id,new Set(ids),mode);
}
function notes(p){return p.tracks[0].notes}
function events(p){return buildPlan(p).events.filter(e=>e.on&&!e.companion&&e.velocity)}
function edit(p,id,patch) {
  return {...p,tracks:p.tracks.map(t=>({...t,notes:t.notes.map(n=>n.id===id?{...n,...patch}:n)}))};
}
function targets(draft){
  return new Set(draft.suggestions.flatMap(s=>s.sourceId?[s.sourceId,s.id]:[s.id]));
}

test('Play as slap changes only requested attacks and survives the project reader',()=>{
  const p=fixture(),before=JSON.stringify(p),base=events(p);
  for(const [mode,count,links] of [['follow',11,0],['thumb',27,0],['connect',30,10]]){
    const choices=preview(p,mode),ids=targets(choices);
    assert.equal(ids.size,count);
    assert.equal(choices.suggestions.filter(s=>s.sourceId).length,links);
    assert.equal(applySlapPreview(p,choices,new Set()),p);
    const after=applySlapPreview(p,choices);
    const current=events(after);
    assert.equal(current.length,43);
    for(const [i,n] of notes(after).entries()){
      const prior=notes(p)[i];
      for(const field of ['id','velocity','key','start'])assert.equal(n[field],prior[field]);
      if(!ids.has(n.id)){
        assert.equal(n,prior);
        assert.deepEqual(current[i],base[i]);
      }else assert.equal(n.autoKept.slapGate,prior.duration);
      if(n.duration!==prior.duration)assert.equal(n.start+n.duration,notes(after)[i+1].start);
    }
    assert.equal(notes(after).filter((n,i)=>n.duration!==notes(p)[i].duration).length,links);
    assert.deepEqual(events(parseProject(JSON.stringify(after))),current);
    assert.equal(JSON.stringify(p),before);
  }
});

test('one target ID approves one gesture or both ends of a confirmed same-string link',()=>{
  const p=fixture(),d=preview(p,'connect'),base=events(p);
  for(const s of d.suggestions){
    const next=applySlapPreview(p,d,new Set([s.id])),actual=events(next);
    for(const [i,n] of notes(p).entries()){
      if(n.id===s.id)assert.equal(actual[i].stroke.kind,s.to);
      else if(n.id===s.sourceId){
        assert.equal(s.oldDuration,n.duration);
        assert.equal(s.newDuration,notes(next)[i].duration);
        assert.equal(actual[i].stroke.kind,s.sourceTo);
        assert.equal(actual[i+1].stroke.from,n.key);
        assert.equal(actual[i].stroke.stringId,actual[i+1].stroke.stringId);
        assert.equal(applySlapPreview(p,d,new Set([s.sourceId])),p);
      }else{
        assert.equal(notes(next)[i],n);
        assert.deepEqual(actual[i],base[i]);
      }
    }
  }
});

test('an explicit selection can follow a preceding cue without changing it or the rest of the track',()=>{
  const p=fixture(),other=fixture().tracks[0];
  p.tracks.push({...other,notes:other.notes.slice(0,3).map(n=>({...n,id:'other'+n.id}))});
  const d=preview(p,'follow',['n24','n25']);
  assert.deepEqual([...targets(d)],['n24','n25']);
  const next=applySlapPreview(p,d,new Set(['n24']));
  assert.equal(next.tracks[1],p.tracks[1]);
  assert.equal(next.tracks[0].autoPerformance,p.tracks[0].autoPerformance);
  assert.equal(next.tracks[0].instrument,p.tracks[0].instrument);
  assert.equal(next.tracks[0].sound,p.tracks[0].sound);
  assert.deepEqual(notes(next).filter((n,i)=>n!==notes(p)[i]).map(n=>n.id),['n24']);
  assert.equal(notes(next)[23].articulation,'slap');
  assert.equal(notes(next)[24].articulation,undefined);
});

test('Follow needs a contextual cue, ends after a break and respects authored emphasis',()=>{
  const p=fixture();
  const ids=targets(preview(p));
  assert(ids.has('n24') && ids.has('n36') && !ids.has('n37'));
  assert.equal(preview(fixture([[28,0],[28,2],[33,4],[33,6]])).suggestions.length,0);
  const gap=fixture();
  notes(gap).slice(23).forEach(n=>n.start+=1200);
  assert.equal(preview(gap,'follow',notes(gap).slice(23).map(n=>n.id)).suggestions.length,0);
  const authored=edit(p,'n24',{entryVelocity:'authored'});
  assert(!targets(preview(authored)).has('n24'));
  assert(targets(preview(edit(p,'n24',{entryVelocity:'default'}))).has('n24'));
  const line=fixture([[28,0],[30,2],[33,4],[36,6]]);
  const t=line.tracks[0];delete t.autoPerformance;t.instrument=gm(33,'Finger Bass');
  t.notes.forEach((n,i)=>{n.velocity=[67,99,101,114][i];n.entryVelocity='authored'});
  assert.equal(preview(line,'follow').suggestions.length,0);
  assert.equal(preview(line,'connect').suggestions.length,0);
  const thumb=applySlapPreview(line,preview(line,'thumb'));
  assert(notes(thumb).every(n=>n.articulation==='slap'));
  assert.deepEqual(notes(thumb).map(n=>n.velocity),[67,99,101,114]);
  assert.equal(thumb.tracks[0].autoPerformance,undefined);
});

test('retention anchors choices by ID for all velocity and protection edits on the reference grid',()=>{
  const p=fixture();
  for(const mode of modes){
    const draft=preview(p,mode);
    for(const n of notes(p)){
      for(const sign of [-1,1]){
        const edited=edit(p,n.id,{velocity:n.velocity+sign,entryVelocity:'authored'});
        const retained=retainSlapPreview(draft,edited);
        const plan=d=>d.suggestions.map(s=>[s.id,s.to,s.sourceId,s.sourceTo,s.newDuration]);
        assert.deepEqual(plan(retained),plan(draft));
        const source=events(edited);
        for(const s of retained.suggestions){
          const i=notes(edited).findIndex(n=>n.id===s.id);
          assert.equal(s.from,source[i].stroke.kind);
        }
      }
      const edited=edit(p,n.id,{protected:true});
      const retained=retainSlapPreview(draft,edited);
      const expected=draft.suggestions.filter(s=>s.id!==n.id&&s.sourceId!==n.id);
      const source=events(edited);
      assert.deepEqual(retained.suggestions,expected.map(s=>{
        const i=notes(edited).findIndex(n=>n.id===s.id);
        return {...s,from:source[i].stroke.kind,...(s.sourceId&&{sourceFrom:source[i-1].stroke.kind})};
      }));
      assert.equal(notes(applySlapPreview(edited,draft)).find(x=>x.id===n.id),notes(edited).find(x=>x.id===n.id));
    }
  }
});

test('moves, new voices, deletion, replacement, undo and redo preserve independent pairs',()=>{
  const p=fixture(),draft=preview(p,'connect'),link=draft.suggestions.find(s=>s.sourceId);
  assert(link);
  const n=notes(p).find(x=>x.id===link.id);
  const unrelated=draft.suggestions.filter(s=>s!==link);
  for(const patch of [{start:n.start+1},{duration:119},{key:34},{velocity:102},
    {notation:{voice:2}},{autoHold:true},{actions:{strike:'pick',mute:'none',transition:'normal'}},
    {articulation:'finger'},{fingering:{string:2}},{noteColour:{}},{contour:{}},{excitation:{}},{fingerprint:{}}]){
    const q=edit(p,link.id,patch);
    assert.deepEqual(retainSlapPreview(draft,q).suggestions.map(s=>s.id),unrelated.map(s=>s.id));
    assert.equal(applySlapPreview(q,draft,new Set([link.id])),q);
  }
  for(const move of ['chord','delete','newId','interruption']){
    const q=structuredClone(p);
    if(move==='delete')q.tracks[0].notes=notes(q).filter(x=>x.id!==link.sourceId);
    if(move==='newId')notes(q).find(x=>x.id===link.sourceId).id='replacement';
    if(move==='chord')notes(q).push({...n,key:41,id:'chord'});
    if(move==='interruption')notes(q).push({...n,start:n.start-120,key:41,id:'new'});
    assert.deepEqual(retainSlapPreview(draft,q).suggestions.map(s=>s.id),unrelated.map(s=>s.id));
    const approved=applySlapPreview(q,draft);
    assert.equal(notes(approved).find(x=>x.id===link.id),notes(q).find(x=>x.id===link.id));
  }
  const reordered=structuredClone(p);
  notes(reordered).reverse();
  assert.equal(retainSlapPreview(draft,reordered),draft);
  const accepted=applySlapPreview(p,draft);
  assert.equal(applySlapPreview(accepted,draft),accepted);
  assert.equal(retainSlapPreview(draft,p),draft);
  assert.deepEqual(applySlapPreview(p,draft),accepted);
});

test('bank, strings, model and conductor changes reject a stale take',()=>{
  const p=fixture(),d=preview(p,'thumb'),t=p.tracks[0];
  for(const q of [
    {...p,bpm:96},{...p,tempoChanges:[{tick:120,bpm:175}]},{...p,seed:77},
    ...[{id:'different'},{instrument:{...t.instrument,tuning:[42,37,32,27]}},
      {instrument:{...t.instrument,bankId:'alternate'}},{articulation:{enabled:false}},
      {variation:{mode:'roundRobin'}},{sound:{...t.sound,repetition:{voices:2}}}]
      .map(change=>({...p,tracks:[{...t,...change}]}))
  ]){
    assert.equal(retainSlapPreview(d,q).suggestions.length,0);
    assert.equal(applySlapPreview(q,d),q);
  }
});

test('old approvals and malformed gate provenance cannot introduce a phantom launch',()=>{
  const p=fixture(),d=preview(p,'connect'),pair=d.suggestions.find(x=>x.sourceId);
  const take=applySlapPreview(p,d);
  for(const value of [-1,0,999,1.2,'120']){
    const q=structuredClone(take);
    notes(q).find(n=>n.id===pair.sourceId).autoKept.slapGate=value;
    const source=notes(parseProject(JSON.stringify(q))).find(n=>n.id===pair.sourceId);
    assert.equal(source.autoKept,undefined);
    assert.equal(source.articulation,pair.sourceTo);
    assert.equal(source.duration,pair.newDuration);
  }
});

test('Connect verifies both ends in actual arrangement windows and respects tempo limits',()=>{
  const p=fixture(),pair=preview(p,'connect').suggestions.find(s=>s.sourceId);
  const a=notes(p).find(n=>n.id===pair.sourceId);
  const b=notes(p).find(n=>n.id===pair.id);
  const ids=[a.id,b.id];
  assert(preview(p,'connect',ids).suggestions.some(s=>s.sourceId));
  p.tracks[0].sections=[{id:'cut',name:'Launch only',start:0,sourceStart:a.start,duration:b.start-a.start}];
  const cut=preview(p,'connect',ids);
  assert(!cut.suggestions.some(s=>s.sourceId));
  assert.equal(applySlapPreview(p,cut),p);
  delete p.tracks[0].sections;
  p.bpm=40;
  assert(!preview(p,'connect',ids).suggestions.some(s=>s.sourceId));
});

test('Connect must preserve the outgoing automatic gesture on an unselected note',()=>{
  const p=fixture([[28,0],[33,2],[35,3]]);
  notes(p)[2].velocity=87;
  const before=events(p)[2];
  assert.equal(before.stroke.kind,'hammer');
  assert.equal(before.stroke.from,33);
  const two={...p,tracks:[{...p.tracks[0],notes:notes(p).slice(0,2)}]};
  const draft=preview(two,'connect');
  assert(draft.suggestions.some(s=>s.id==='n2'&&s.sourceId==='n1'));
  const current=preview(p,'connect',['n1','n2']);
  const retained=retainSlapPreview(draft,p);
  for(const d of [current,retained]){
    assert(!d.suggestions.some(s=>s.id==='n2'&&s.sourceId==='n1'));
    const next=applySlapPreview(p,d,new Set(['n2']));
    assert.deepEqual(events(next)[2],before);
  }
  assert.deepEqual(events(applySlapPreview(p,draft,new Set(['n2'])))[2],before);
});

test('Connect checks every following link and keeps a separate approved pair on a parked edit',()=>{
  const {activeStroke,replacesSample}=load('audio/articulation');
  for(const [b,c,d,allowed] of [[33,35,37,false],[33,35,33,false],[30,32,34,true],[30,32,30,true]]){
    const p=fixture([[28,0],[b,2],[c,3],[d,4],[28,8],[30,10]]);
    notes(p)[2].velocity=87;notes(p)[3].velocity=73;
    const before=events(p);
    for(const i of [2,3]){
      const stroke=before[i].stroke;
      assert.equal(stroke.from,before[i-1].key);
      assert.equal(stroke.fromVelocity,before[i-1].velocity);
      assert(Math.abs(stroke.fromAge-60/(135*8))<1e-8);
      assert.equal(stroke.stringId,before[i-1].stroke.stringId);
      assert(activeStroke(stroke)&&replacesSample(stroke));
    }
    const ids=['n1','n2','n5','n6'],partial=structuredClone(p);
    partial.tracks[0].notes.splice(2,2);
    const parked=preview(partial,'connect',ids);
    assert.deepEqual(parked.suggestions.map(s=>s.id),['n2','n6']);
    for(const draft of [preview(p,'connect',ids),retainSlapPreview(parked,p)]){
      assert.deepEqual(draft.suggestions.map(s=>s.id),allowed?['n2','n6']:['n6']);
    }
    for(const checked of [['n2'],['n6'],['n2','n6']]){
      const accepted=applySlapPreview(p,parked,new Set(checked)),current=events(accepted);
      assert.deepEqual(current.slice(2,4),before.slice(2,4));
      assert.equal(current[1].stroke.from,allowed&&checked.includes('n2')?28:undefined);
      assert.equal(current[5].stroke.from,checked.includes('n6')?28:undefined);
      assert.deepEqual(events(parseProject(JSON.stringify(accepted))),current);
    }
  }
});

test('trimmed repeated sections protect a continuation heard only in arrangement order',()=>{
  for(const b of [30,33]){
    const p=fixture([[28,0],[b,2],[40,6],[b+2,12]]);
    notes(p)[3].articulation='hammer';
    notes(p)[3].velocity=87;
    const ids=['n1','n2'];
    assert.equal(events(p)[3].stroke.from,undefined);
    assert(preview(p,'connect',ids).suggestions.some(s=>s.sourceId));
    // The distant written hammer is spliced onto the pair in two placements.
    p.tracks[0].sections=[0,960].flatMap(start=>[
      {id:'a'+start,name:'Launch',start,sourceStart:0,duration:360},
      {id:'b'+start,name:'Return',start:start+360,sourceStart:1440,duration:120}
    ]);
    const before=events(p),draft=preview(p,'connect',ids);
    assert.equal(draft.suggestions.some(s=>s.sourceId),b===30);
    const accepted=applySlapPreview(p,draft,new Set(['n2'])),after=events(accepted);
    for(const i of [2,5]){
      assert.equal(before[i].stroke.from,b);
      assert.deepEqual(after[i],before[i]);
      assert.equal(after[i-1].stroke.from,b===30?28:undefined);
    }
    assert.deepEqual(events(parseProject(JSON.stringify(accepted))),after);
  }
});

test('Connect does not refill an authored short gate at either end of a new or parked link',()=>{
  const p=fixture([[28,0],[30,2]]);
  const draft=preview(p,'connect');
  assert(draft.suggestions.some(s=>s.sourceId));
  for(const id of ['n1','n2']){
    const q=edit(p,id,{entryDuration:'authored'});
    assert(!preview(q,'connect').suggestions.some(s=>s.sourceId));
    assert(!retainSlapPreview(draft,q).suggestions.some(s=>s.sourceId));
    assert.equal(applySlapPreview(q,draft,new Set(['n2'])),q);
  }
});

test('preview validation retains the muted ensemble leader and checks performed attack times',()=>{
  const {defaultEnsemble,musicianPreset}=load('core/musicians');
  const {makeTrack}=load('core/project');
  const {previewAttacks}=load('core/preview-attacks');
  const p=fixture([[28,0],[30,2],[32,3]]),t=p.tracks[0];
  notes(p)[2].velocity=87;
  const drums=makeTrack(gm(0,'Drum kit',true));
  drums.id='drums';drums.muted=true;
  drums.musician={...musicianPreset('precise'),amount:100,offset:20};
  drums.notes=t.notes.map((n,i)=>({...n,id:'drum'+i,key:36}));
  t.musician={...musicianPreset('precise'),amount:100,independence:0,sync:100,response:100,inherit:100};
  p.ensemble={...defaultEnsemble(1337),amount:100,leader:drums.id,kick:true,tightness:100,drift:0};
  p.tracks.push(drums);
  const hits=previewAttacks(p,t);
  assert.deepEqual([...hits.values()].map(list=>list[0].event),events(p));
  assert(Math.abs(hits.get('n2')[0].event.time-60/135/4-.02)<1e-8);
  const draft=preview(p,'connect',['n1','n2']);
  assert(draft.suggestions.some(s=>s.sourceId));
  const result=applySlapPreview(p,draft);
  assert.equal(result.tracks[1],drums);
  assert.deepEqual(events(result)[2],events(p)[2]);
});

test('parked Follow cannot approve across a new phrase break',()=>{
  const p=fixture(),d=preview(p,'follow');
  assert.equal(d.suggestions.length,11);
  const omit=ids=>({...p,tracks:[{...p.tracks[0],notes:notes(p).filter(n=>!ids.includes(n.id))}]});
  // n23 to n26 is 1200 ticks. Fresh inference may find other replies,
  // but none from the original selection can cross that break.
  const gap=omit(['n24','n25']);
  assert(!preview(gap,'follow').suggestions.some(s=>targets(d).has(s.id)));
  for(const q of [gap,omit(['n19','n20','n21','n22','n23']),omit(notes(p).slice(0,23).map(n=>n.id))]){
    assert.equal(retainSlapPreview(d,q).suggestions.length,0);
    assert.equal(applySlapPreview(q,d),q);
    assert.equal(applySlapPreview(q,d,new Set(['n26'])),q);
  }
  // Exactly one beat is still continuous. A parked draft cannot add
  // a new reply on its own, even if a deleted note returns.
  const edge=omit(['n24']);
  assert.deepEqual([...targets(retainSlapPreview(d,edge))],[...targets(d)].slice(1));
  assert.equal(retainSlapPreview(retainSlapPreview(d,gap),p).suggestions.length,0);
});

test('parked Follow keeps approved replies on the near side of a new gap',()=>{
  const p=fixture(),d=preview(p,'follow');
  const q={...p,tracks:[{...p.tracks[0],notes:notes(p).filter(n=>!['n26','n27','n28'].includes(n.id))}]};
  const live=retainSlapPreview(d,q);
  assert.deepEqual([...targets(live)],['n24','n25']);
  const kept=applySlapPreview(q,d,new Set(['n24','n29']));
  assert.deepEqual(notes(kept).filter((n,i)=>n!==notes(q)[i]).map(n=>n.id),['n24']);
});

test('Open preserves expressive attacks including a repeated pitch and an unselected tail',()=>{
 const {editorNote}=load('core/project');
 const {musicianPreset,defaultEnsemble}=load('core/musicians');
 const {keptGesture}=load('core/kept-gesture');
 const {createPhraseDraft,applyPhraseDraft}=load('core/ring-preview');
 for (const id of ['studio','funk','blues','jazz','beginner']) {
  const p=createProject(),t=p.tracks[0];p.bpm=135;p.bars=4;p.seed=541;
  t.id='bass'; t.instrument=gm(36,'Slap Bass 1');
  t.autoPerformance={enabled:true,style:'funk',rhythm:true,variation:20};
  p.ensemble=defaultEnsemble(1337); t.musician=musicianPreset(id);
  t.notes=[28,28,33,38,33].map((key,i)=>{
   const n={...editorNote(key,(i+1)*960,120),id:'note'+i,articulation:'slap'};
   return {...n,autoKept:{...keptGesture(n,false),slapGate:n.duration}};
  });
  const d=createPhraseDraft(p,t.id,new Set(['note0','note1']),'open');
  assert.equal(d.suggestions.length,1,id);
  const q=applyPhraseDraft(p,d);
  assert.equal(q.tracks[0].notes[0].duration,960);
  const attacks=x=>buildPlan(x).events.filter(e=>e.on&&!e.companion&&e.velocity);
  const a=attacks(p),b=attacks(q);
  assert.equal(a[0].time,b[0].time);
  assert.deepEqual(a.slice(1),b.slice(1));
  assert.deepEqual(attacks(parseProject(JSON.stringify(q))),b);
 }
});

test('Connect identifies two interdependent links without ever enabling an unchecked link',()=>{
  const {defaultEnsemble,musicianPreset}=load('core/musicians');
  // The repeated 43 must remain on one string. A change of string here
  // would alter the timing of the hand movement on the third note.
  const p=fixture([[38,116],[43,118],[43,120],[38,122]]);
  p.ensemble=defaultEnsemble(1337);
  const t=p.tracks[0];t.id='bass';t.musician=musicianPreset('jazz');
  const draft=preview(p,'connect');
  assert.deepEqual(draft.suggestions.map(s=>[s.id,s.requires]),[['n2',['n4']],['n4',['n2']]]);
  assert.equal(retainSlapPreview(draft,p),draft);
  for(const s of draft.suggestions){
    assert.equal(applySlapPreview(p,draft,new Set([s.id])),p);
    const forged={...draft,suggestions:draft.suggestions.map(x=>({...x,requires:[]}))};
    assert.equal(applySlapPreview(p,forged,new Set([s.id])),p);
  }
  const pair=applySlapPreview(p,draft,new Set(['n2','n4']));
  assert.deepEqual(events(pair).map(e=>e.stroke.kind),['slap','hammer','slap','pull']);
  assert.deepEqual(events(pair).map(e=>e.time),events(p).map(e=>e.time));
  assert.deepEqual(events(parseProject(JSON.stringify(pair))),events(pair));
  const edited=edit(p,'n4',{protected:true});
  assert.equal(retainSlapPreview(draft,edited).suggestions.length,0);
  assert.equal(applySlapPreview(edited,draft),edited);
});

test('legacy ensemble timing survives save, explicit opt-in, opt-out and parked draft invalidation',()=>{
  const {defaultEnsemble,musicianPreset}=load('core/musicians');
  const p=fixture(),t=p.tracks[0];
  p.ensemble=defaultEnsemble(1337);
  t.id='bass';t.musician=musicianPreset('jazz');
  assert.equal(p.ensemble.stableGates,true);
  const draft=preview(p,'connect'),q=applySlapPreview(p,draft);
  assert.notEqual(q,p);
  const legacy=structuredClone(q);delete legacy.ensemble.stableGates;
  const read=x=>parseProject(JSON.stringify(x));
  assert.equal(Object.hasOwn(read(legacy).ensemble,'stableGates'),false);
  assert.deepEqual(events(read(legacy)),events(legacy));
  assert.notDeepEqual(events(legacy),events(q));
  legacy.ensemble.stableGates=true;
  assert.deepEqual(events(read(legacy)),events(q));
  legacy.ensemble.stableGates=false;
  assert.equal(read(legacy).ensemble.stableGates,false);
  const changed={...p,ensemble:legacy.ensemble};
  assert.equal(applySlapPreview(changed,draft),changed);
  assert.equal(retainSlapPreview(draft,changed).suggestions.length,0);
  legacy.ensemble.stableGates=1;
  assert.throws(()=>read(legacy),/musician/i);
});

test('timing evidence follows an intact placement and ignores stale or trimmed gates',()=>{
  const {defaultEnsemble}=load('core/musicians');
  const {timingGates}=load('audio/musicians');
  const p=fixture([[38,116],[43,118]]),e=defaultEnsemble(11);
  const q=applySlapPreview(p,preview(p,'connect'));
  const [approved]=notes(q);
  const at=timingGates(e,{...q.tracks[0],sections:[
    {id:'move',name:'Copy',sourceStart:approved.start,start:0,duration:960}
  ]});
  assert.equal(at({...approved,start:0}),120);
  assert.equal(at({...approved,start:0,duration:150}),undefined);
  assert.equal(timingGates({...e,enabled:false},q.tracks[0]),undefined);
  const stale=edit(q,'n1',{velocity:91});
  assert.equal(timingGates(e,stale.tracks[0])?.(notes(stale)[0]),undefined);
});
