const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),id));
const {gm,createProject,parseProject,patchId}=load('core/project');
const {makeEnhancement,readEnhancement}=load('core/enhancement');
const {buildPlan}=load('audio/plan');
const {modelSustain,liftsBand}=load('audio/layer-interaction');
const {measureBody}=load('audio/body-analysis');
const {BodyMotion}=load('audio/body-motion');
const {calibration}=load('audio/layer-session');
const {layerContext}=load('core/layer-recovery');
const strong={interaction:-7,deficit:5,balance:2,floor:-32};
function probe(zone,key,h,values={}){
 const interaction=[2,3,4].map(n=>n===h?{...strong,...values}:undefined);
 return {key,evidence:{zone,recombination:.005,interaction,mix:[1,1],residual:[[1,1,1],[2,3,4]]}};
}
test('a reliable shortfall and destructive interference must recur in one region on distinct keys',()=>{
 const a=probe(0,51,2),b=probe(0,52,2);
 assert.deepEqual(modelSustain([a,b,probe(1,55,4),probe(1,56,4)]),[2,4,0,0,0,0,0,0]);
 for(const rows of [[a],[a,a],[a,probe(1,52,2)],[a,probe(0,52,3)],[a,b,probe(0,51,3)]])
   assert.equal(modelSustain(rows),undefined);
 for(const values of [{interaction:-5.99},{deficit:3.999},{deficit:-6},{balance:6.01},{balance:-6.01},
   {floor:-36},{balance:NaN},{deficit:Infinity},{interaction:-Infinity}]){
   assert.equal(modelSustain([a,b,probe(0,52,2,values)]),undefined);
 }
 const c=structuredClone(a);c.evidence.recombination=.04;
 assert.equal(modelSustain([c,b]),undefined);
 a.evidence.interaction[1]=b.evidence.interaction[1]=strong;
 assert.equal(modelSustain([a,b]),undefined);
});
test('model dominance can deepen a null despite a measured deficit',()=>{
 const over={...strong,interaction:-8,balance:-2.5};
 assert.equal(liftsBand(over,1.5,4),false);
 assert.equal(liftsBand({...over,balance:1},1.5,4),true);
 assert.equal(modelSustain([probe(0,51,2),probe(0,52,2,over)]),undefined);
 assert.equal(liftsBand(strong,1,0),false);
});
test('only the model sustain gain is neutralized, leaving both clocks, sample, and early motion intact',()=>{
 for(const rate of [24000,44100,48000,96000])for(const h of [2,3,4]){
   const c={autoStart:24,autoMotion:1,autoH2:1,autoH3:3,autoH4:2,autoEnd2:2,autoEnd3:4,autoEnd4:1,autoTail:1.75};
   for(const layer of ['sample','model']){
     const base=new BodyMotion(rate,51,layer,c);
     const fitted=new BodyMotion(rate,51,layer,{...c,autoNeutral:h});
     const expected=new BodyMotion(rate,51,layer,layer==='model'?{...c,['autoEnd'+h]:0}:c);
     let changed=0;
     for(let i=0;i<rate*.35;i++){
       const x=Math.sin(i*.08)+.12*Math.cos(i*.17);
       const y=fitted.process(x,i),z=base.process(x,i);
       if(i*1000/rate<=55||i/rate>=.314||layer==='sample')assert.equal(y,z);
       assert.equal(y,expected.process(x,i));
       if(y!==z)changed++;
     }
     assert.equal(changed>0,layer==='model');
   }
 }
});
const digest='c'.repeat(64);
function make(){
 const p=createProject(),t=p.tracks[0];t.instrument=gm(36,'Slap Bass 1');
 t.notes=[{id:'p',key:44,start:0,velocity:98,duration:480,articulation:'pop'}];
 const body=[[1,1,1],[1,1,1],[1,1,1]];
 const partials={body,tail:body,start:[20,24,24],mix:[1,1,1],sustainMix:[1,1,1],trim:[.5,.5,.5],
  zones:Array.from({length:8},(_,i)=>[i<4?0:1,70,111]),neutralV1:[4,3,0,0,0,0,0,0]};
 const recovery={kind:'pop',center:45,body:[1,1,1],tail:[1,1,1],context:layerContext(t),partials};
 const profile={patch:patchId(t.instrument),digest,summary:'Measured',contour:{},variation:0,recovery};
 t.enhancement=makeEnhancement(profile);
 return {p,t,n:t.notes[0],profile};
}
const control=(p,d=digest)=>buildPlan(p,false,d).events.find(e=>e.on).touch?.contour?.autoNeutral;
test('scheduler respects region, velocity, bank, bypass, manual controls, locks and project reload',()=>{
 const {p,t,n,profile}=make();
 assert.equal(control(p),4);
 assert.equal(control(parseProject(JSON.stringify(p))),4);
 n.key=45;assert.equal(control(p),3);
 n.key=49;assert.equal(control(p),undefined);
 n.key=45;n.velocity=112;assert.equal(control(p),undefined);
 n.velocity=111;assert.equal(control(p),3);
 assert.equal(control(p,'d'.repeat(64)),undefined);
 for(const [obj,k,v] of [[n,'protected',true],[t,'contour',{impactTrim:1}],[n,'contour',{arcEnd3:1}],
   [t.enhancement,'amount',0],[t.enhancement,'enabled',false],[t.sound,'tone',17]]){
  const before=obj[k];obj[k]=v;assert.equal(control(p),undefined,k);
  if(before===undefined)delete obj[k];else obj[k]=before;
 }
 assert.equal(control(p),3);
 t.enhancement=makeEnhancement(profile,65,'natural',['panel:Shaping']);
 assert.equal(control(p),undefined);
});
test('old saves keep their recovery and cannot acquire a decision from missing or invalid fields',()=>{
 const {p,t}=make(),x=t.enhancement.recovery.partials;
 delete x.neutralV1;
 assert.equal(control(parseProject(JSON.stringify(p))),undefined);
 assert.ok(buildPlan(p,false,digest).events.find(e=>e.on).touch.contour.autoMotion);
 for(const v of [null,2,[2,3],{},[1,0,0,0,0,0,0,0],[4,2,3,0,0,0,0,0],[2,NaN,0,0,0,0,0,0]]){
  x.neutralV1=v;assert.throws(()=>readEnhancement(t.enhancement),/interaction/);
 }
});
test('a partial crossing 1 kHz cannot exclude usable lower bands in the same guitar sample',()=>{
 const {t}=make();t.instrument=gm(25,'Steel Guitar');
 const session=calibration(t,'pick','current'),notes=session.tracks[0].notes;
 assert.equal(notes.length,8);
 assert.deepEqual(notes.filter(n=>n.key>=57).map(n=>n.key).sort(),[57,58]);
 const rate=24000,len=4*rate;
 const clips=[0,1,2,3].map(()=>({rate,left:new Float32Array(len),right:new Float32Array(len)}));
 for(const [i,n]of notes.entries())for(let j=0;j<rate*.32;j++){
  const w=2*Math.PI*440*2**((n.key-69)/12)*j/rate;
  const a=.1*Math.sin(w)+.04*Math.sin(2*w)+.035*Math.sin(3*w)+.02*Math.sin(4*w);
  const b=.06*Math.sin(w)-.023*Math.sin(2*w)-.02*Math.sin(3*w)-.01*Math.sin(4*w)+.002*Math.sin(7*w);
  const g=Math.exp(-j/rate*8);
  [a,a,b,a+b].forEach((x,k)=>clips[k].left[i*rate/2+j]=clips[k].right[i*rate/2+j]=g*x);
 }
 const rows=measureBody(session,clips,Array.from({length:8},(_,i)=>[i<6?0:1,64,120]));
 const e=rows.find(r=>r.key===58).evidence;
 assert(e.interaction[0]&&e.interaction[1]);assert.equal(e.interaction[2],undefined);
 assert(e.residual.every(w=>w[0]>0&&w[1]>0&&w[2]===0));
});
