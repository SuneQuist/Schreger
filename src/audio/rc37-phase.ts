// Excerpt analysis only. The meter owns the FFT so audition and inspection
// can share exactly the same stereo window, bin edges and power calibration.
export const phaseEdges = [20,100,250,500,1000,2000,5000,10000,16000,20000] as const;
// Preserve the nine original energy totals and their weights. The additional
// readings expose differences which can cancel within the 2–5 kHz total.
export const fineEdges = [2000,2500,3000,3300,4000,5000] as const;
export type PhaseClip = { rate:number; left:Float32Array; right:Float32Array };
export type PhaseWindow = {
  start:number; end:number; release?:number;
  notes?:readonly {key:number}[]; drum?:boolean;
};
export type PhaseMeter = (slice:PhaseClip, pitchHz?:number) => {
  // Linear stereo mean-square, never dB, magnitude, or normalized shares.
  powers:readonly number[]; centroidHz:number;
  harmonics?:readonly number[]; noisePower?:number; highReliable?:boolean;
  finePowers?:readonly number[]; peakHz?:number; h2Power?:number;
};
export type PhaseOptions = {
  threshold?:number; // Fraction of each window's absolute sample peak.
  align?:boolean;    // Defaults to isolated attacks. Phrases keep the played grid.
};
export type PhaseName = 'impact'|'developing'|'lateAttack'|'attack'|'early'|'sustain'|'late'|'release';
export type PhaseLevel = {
  name:PhaseName; startMs:number; endMs:number; complete:boolean;
  bands:(number|null)[]; high:number|null; level:number; centroidHz:number|null;
  highReliable:boolean; resolved:boolean; harmonics:number[]|null; noise:number|null;
  fine:(number|null)[]; peakHz:number|null; nearPartial:number|null;
};
type ThresholdReading = {
  percent:number; onsetMs:number; impact:number|null; developing:number|null; reliable:boolean;
};
type H2Reading = {
  name:'mid'|'late'; startMs:number; endMs:number; lowHz:number; highHz:number; level:number;
};
export type PhaseFeature = {
  onsetMs:number|null; aligned:boolean; rms:number; phases:PhaseLevel[];
  thresholds:ThresholdReading[]; h2:H2Reading[];
};
export type PhaseDescription = {rms:number; rate:number; features:PhaseFeature[]};
export type PhaseDelta = {
  a:number|null; b:number|null; delta:number|null; stepDelta:number|null;
};
export type PhaseRow = {
  name:PhaseName; startMs:number; endMs:number; trialStartMs:number|null; trialEndMs:number|null;
  complete:boolean; highReliable:boolean; resolved:boolean; bands:PhaseDelta[]; high:PhaseDelta;
  level:PhaseDelta; centroidHz:PhaseDelta; noise:PhaseDelta;
  fine:PhaseDelta[]; peakHz:PhaseDelta; nearPartial:{a:number|null;b:number|null};
  harmonicError:number|null; error:number;
};

const unit=(x:number)=>Math.min(1,Math.max(0,x));
const silence=1e-8;
const finitePower=(x:number)=>Number.isFinite(x)&&x>=0;
const interval=(clip:PhaseClip,i:number,j:number):PhaseClip=>({
  rate:clip.rate,left:clip.left.subarray(i,j),right:clip.right.subarray(i,j)
});
function stats(c:PhaseClip) {
  let total=0,peak=0;
  for(let i=0;i<c.left.length;i++) {
    const l=c.left[i],r=c.right[i];
    total+=l*l+r*r;
    peak=Math.max(peak,Math.abs(l),Math.abs(r));
  }
  if(!Number.isFinite(total))throw Error('Invalid audio sample.');
  return {power:total/(2*Math.max(1,c.left.length)),peak};
}

// The original segment start is retained for timing even when the analysis
// anchor follows the detected attack. Nondestructive views keep both channels.
export function phaseOnset(c:PhaseClip,threshold=.01) {
  return crossing(c,threshold,stats(c).peak);
}
function crossing(c:PhaseClip,threshold:number,peak:number) {
  if(!(threshold>0&&threshold<=1))throw Error('Choose an onset fraction above zero and at most one.');
  if(peak<=silence)return null;
  const gate=peak*threshold;
  for(let i=0;i<c.left.length;i++)
    if(Math.max(Math.abs(c.left[i]),Math.abs(c.right[i]))>=gate)return i;
  return null;
}

// Onsets, pitch and release must belong to one event. Leave grid-aligned
// phrases and chords on their original clock and never borrow another note.
function singleNoteChecks(c:PhaseClip,peak:number,anchor:number,release:number,pitch:number,
  phases:PhaseLevel[],meter:PhaseMeter,db:(p:number)=>number) {
  const {rate}=c;
  const samples=(ms:number)=>Math.round(ms*rate/1000);
  const thresholds:ThresholdReading[]=[],h2:H2Reading[]=[];
  for(const percent of [1,5,10]){
    const i=crossing(c,percent/100,peak);
    if(i===null||i+samples(10)>release)continue;
    const onsetMs=i*1000/rate;
    const prior=thresholds.find(p=>p.onsetMs===onsetMs);
    if(prior){
      thresholds.push({...prior,percent});
      continue;
    }
    if(i===anchor){
      const impact=phases.find(x=>x.name==='impact');
      const developing=phases.find(x=>x.name==='developing'&&x.complete);
      thresholds.push({percent,onsetMs,impact:impact?.high??null,reliable:!!impact?.highReliable,
        developing:developing?.bands[5]??null});
      continue;
    }
    const j=i+samples(10),k=i+samples(25);
    const m=rate>=40000?meter(interval(c,i,j)):null;
    const impact=m?db(m.powers[6]+m.powers[7]+m.powers[8]):null;
    const developing=rate>=10000&&k<=release?db(meter(interval(c,j,k)).powers[5]):null;
    thresholds.push({percent,onsetMs,impact,developing,reliable:!!m&&(m.highReliable??true)});
  }
  // These two non-overlapping checks illuminate motion hidden by a single
  // sustain average. The passband follows the written pitch, never a G2 preset.
  if(pitch>0&&2.5*pitch<=Math.min(20000,rate/2)) {
    for(const [name,startMs,endMs] of [['mid',80,140],['late',160,210]] as const) {
      const i=anchor+samples(startMs),j=anchor+samples(endMs);
      if(j>release||(j-i)*pitch<4*rate)continue;
      const part=interval(c,i,j);
      if(!hasCycles(part,pitch,stats(part).peak))continue;
      const value=meter(part,pitch).h2Power;
      if(value!==undefined&&finitePower(value))
        h2.push({name,startMs,endMs,lowHz:1.5*pitch,highHz:2.5*pitch,level:db(value)});
    }
  }
  return {thresholds,h2};
}

function hasCycles(slice:PhaseClip,pitch:number,peak:number){
  if(!pitch||peak<=silence||slice.left.length*pitch<4*slice.rate)return false;
  const gate=peak*.01;
  const quiet=(i:number)=>Math.max(Math.abs(slice.left[i]),Math.abs(slice.right[i]))<gate;
  let lo=0,hi=slice.left.length;
  while(lo<hi&&quiet(lo))lo++;
  while(hi>lo&&quiet(hi-1))hi--;
  return (hi-lo)*pitch>=4*slice.rate;
}

export function describePhases(clip:PhaseClip,windows:readonly PhaseWindow[],meter:PhaseMeter,
  options:PhaseOptions={}):PhaseDescription {
  const {rate}=clip;
  if(!Number.isFinite(rate)||rate<8000||rate>192000||clip.left.length!==clip.right.length)
    throw Error('Invalid phase analysis clip.');
  const power=stats(clip).power;
  // Match entire clips to −20 dBFS RMS. The −100 dBFS floor only protects
  // logarithms of negligible power. No phase is independently level matched.
  const db=(p:number)=>-20+10*Math.log10(Math.max(1e-8,p/Math.max(silence**2,power)));
  const index=(seconds:number)=>Math.min(clip.left.length,Math.max(0,Math.round(seconds*rate)));
  const features=windows.map((w):PhaseFeature=>{
    if(!Number.isFinite(w.start)||!Number.isFinite(w.end)||w.start<0||w.end<w.start||
      (w.release!==undefined&&!Number.isFinite(w.release)))throw Error('Invalid phase analysis window.');
    const first=index(w.start),end=index(w.end);
    const part=interval(clip,first,end);
    const partStats=stats(part);
    const onset=crossing(part,options.threshold??.01,partStats.peak);
    const single=w.notes===undefined||w.notes.length===1;
    const aligned=options.align??(windows.length===1&&single);
    const anchor=first+(aligned&&onset!==null?onset:0);
    const release=Math.max(anchor,Math.min(end,index(w.release??w.end)));
    const key=w.notes?.[0]?.key;
    const pitch=single&&!w.drum&&key!==undefined&&key>=0&&key<=127?440*2**((key-69)/12):0;
    const phases:PhaseLevel[]=[];
    const time=(ms:number)=>anchor+Math.round(rate*ms/1000);
    function add(name:PhaseName,start:number,stop:number,complete=true) {
      // Below 3 ms, even a broadband comparison is poorly established.
      const duration=stop-start;
      if(duration<Math.round(rate*.003))return;
      const slice=interval(clip,start,stop);
      const measured=stats(slice);
      const resolved=hasCycles(slice,pitch,measured.peak);
      const m=meter(slice,resolved?pitch:undefined);
      if(m.powers.length!==9||!m.powers.every(finitePower)||!finitePower(m.centroidHz)||
        (m.finePowers!==undefined&&(m.finePowers.length!==fineEdges.length-1||!m.finePowers.every(finitePower)))||
        (m.noisePower!==undefined&&!finitePower(m.noisePower))||(m.harmonics!==undefined&&!m.harmonics.every(finitePower)))
        throw Error('Invalid phase spectrum.');
      const bands=m.powers.map((p,i)=>phaseEdges[i+1]<=rate/2?db(p):null);
      const high=rate>=40000?db(m.powers[6]+m.powers[7]+m.powers[8]):null;
      const fine=fineEdges.slice(1).map((edge,i)=>{
        // The narrowest band needs about 10 ms of support. Mark shortened
        // intervals with too little time or bandwidth as unavailable.
        const p=m.finePowers?.[i];
        const minimum=Math.round(3*rate/(edge-fineEdges[i]));
        return p!==undefined&&edge<=rate/2&&duration>=minimum?db(p):null;
      });
      const peakHz=m.peakHz!==undefined&&m.peakHz>=2000&&m.peakHz<=5000&&rate>=10000&&
        bands[5]!==null&&bands[5]>-75?m.peakHz:null;
      const nearest=resolved&&peakHz!==null?Math.round(peakHz/pitch):0;
      phases.push({name,startMs:(start-anchor)*1000/rate,endMs:(stop-anchor)*1000/rate,complete,
        fine,peakHz,nearPartial:nearest||null,
        bands,high,highReliable:high!==null&&(m.highReliable??true),level:db(measured.power),centroidHz:m.centroidHz>0?m.centroidHz:null,resolved,
        harmonics:resolved&&m.harmonics?.length?Array.from(m.harmonics):null,
        noise:m.noisePower===undefined?null:db(m.noisePower)});
    }
    // "attack" duplicates the first three intervals for the familiar decay
    // diagnostic only. It never gives the onset a second vote in the score.
    for(const [name,a,b] of [
      ['impact',0,10],['developing',10,25],['lateAttack',25,40],
      ['attack',0,40],['early',40,80],['sustain',80,180]
    ] as const)add(name,time(a),Math.min(time(b),release),time(b)<=release);
    add('late',time(180),release);
    add('release',release,end);
    const detail=aligned&&single&&onset!==null
      ? singleNoteChecks(part,partStats.peak,onset,release-first,pitch,phases,meter,db)
      : {thresholds:[],h2:[]};
    return {onsetMs:onset===null?null:1000*onset/rate,aligned,rms:Math.sqrt(partStats.power),phases,...detail};
  });
  return {rms:Math.sqrt(power),rate,features};
}

const difference=(a:number|null,b:number|null)=>a===null||b===null?null:b-a;
function pair(a:number|null,b:number|null,previous?:PhaseDelta):PhaseDelta {
  const delta=difference(a,b);
  return {a,b,delta,stepDelta:difference(previous?.delta??null,delta)};
}
function harmonicGap(a:number[]|null,b:number[]|null) {
  if(!a||!b)return null;
  const n=Math.min(a.length,b.length);
  let x=0,y=0;
  for(let i=0;i<n;i++){x+=a[i];y+=b[i];}
  if(!x||!y)return null;
  let gap=0;
  for(let i=0;i<n;i++)gap+=(Math.sqrt(a[i]/x)-Math.sqrt(b[i]/y))**2;
  return unit(Math.sqrt(gap/2));
}
function errorFor(row:PhaseRow,commonCentroid:boolean) {
  if(row.trialEndMs===null||row.trialStartMs===null)return 1;
  const ms=Math.min(row.endMs-row.startMs,row.trialEndMs-row.trialStartMs);
  // Compare levels *and* the change since the preceding disjoint window.
  // Never score a frequency outside either recording's available bandwidth.
  const distance=(v:PhaseDelta)=>{
    const level=unit(Math.abs(v.delta??0)/18);
    return v.stepDelta===null?level:.65*level+.35*unit(Math.abs(v.stepDelta)/18);
  };
  let weighted=0,total=0;
  row.bands.forEach((v,i)=>{
    if(v.a===null||v.delta===null)return;
    const resolution=unit(ms*(phaseEdges[i+1]-phaseEdges[i])/3000);
    const weight=resolution*unit(10**((v.a+20)/40));
    weighted+=weight*distance(v);
    total+=weight;
  });
  let cost=.15*distance(row.level),weight=.15;
  if(total>0){cost+=.4*weighted/total;weight+=.4;}
  if(row.high.delta!==null&&row.high.a!==null&&row.high.a>-75){
    cost+=.25*distance(row.high);
    weight+=.25;
  }
  if(commonCentroid&&row.centroidHz.a&&row.centroidHz.b){
    cost+=.1*unit(Math.abs(Math.log2(row.centroidHz.b/row.centroidHz.a))/2);
    weight+=.1;
  }
  if(row.noise.delta!==null){cost+=.05*distance(row.noise);weight+=.05;}
  if(row.harmonicError!==null){cost+=.05*row.harmonicError;weight+=.05;}
  return unit(cost/weight);
}
function compareWindow(a:PhaseFeature,b:PhaseFeature,commonCentroid:boolean) {
  if(a.aligned!==b.aligned)throw Error('Choose the same onset alignment on both sides.');
  const rows:PhaseRow[]=[];
  let previous:PhaseRow|undefined;
  for(const p of a.phases){
    const q=b.phases.find(f=>f.name===p.name);
    const prev=p.name==='attack'?undefined:previous;
    const row:PhaseRow={name:p.name,startMs:p.startMs,endMs:p.endMs,
      trialStartMs:q?.startMs??null,trialEndMs:q?.endMs??null,
      complete:p.complete&&!!q?.complete,highReliable:p.highReliable&&!!q?.highReliable,resolved:p.resolved&&!!q?.resolved,
      bands:p.bands.map((v,i)=>pair(v,q?.bands[i]??null,prev?.bands[i])),
      fine:p.fine.map((v,i)=>pair(v,q?.fine[i]??null,prev?.fine[i])),
      peakHz:pair(p.peakHz,q?.peakHz??null),nearPartial:{a:p.nearPartial,b:q?.nearPartial??null},
      high:pair(p.high,q?.high??null,prev?.high),level:pair(p.level,q?.level??null,prev?.level),
      centroidHz:pair(p.centroidHz,q?.centroidHz??null,prev?.centroidHz),
      noise:pair(p.noise,q?.noise??null,prev?.noise),
      harmonicError:harmonicGap(p.harmonics,q?.harmonics??null),error:0};
    row.error=errorFor(row,commonCentroid);
    rows.push(row);
    if(p.name!=='attack')previous=row;
  }
  const onsetDeltaMs=difference(a.onsetMs,b.onsetMs);
  const silenceMismatch=(a.onsetMs===null)!==(b.onsetMs===null);
  const average=(names:PhaseName[])=>{
    if(silenceMismatch)return 1;
    const selected=rows.filter(p=>names.includes(p.name));
    return selected.reduce((n,r)=>n+r.error,0)/(selected.length||1);
  };
  const attack=average(['impact','developing','lateAttack']);
  const ring=average(['early']);
  const temporal=average(['impact','developing','lateAttack','early','sustain','late','release']);
  const timing=silenceMismatch?1:unit(Math.abs(onsetDeltaMs??0)/20);
  const thresholds=a.thresholds.flatMap(p=>{
    const q=b.thresholds.find(t=>t.percent===p.percent);
    return q?[{percent:p.percent,onsetMs:pair(p.onsetMs,q.onsetMs),reliable:p.reliable&&q.reliable,
      impact:pair(p.impact,q.impact),developing:pair(p.developing,q.developing)}]:[];
  });
  const changes=thresholds.flatMap(p=>p.impact.delta===null?[]:[p.impact.delta]);
  // Avoid implausibly precise adjustments when a different crossing changes
  // the direction of the correction. This is a warning, not a listening test.
  const lo=Math.min(...changes),hi=Math.max(...changes);
  const impactSensitive=changes.length>1&&(hi-lo>2||(lo<-.25&&hi>.25));
  const h2=a.h2.flatMap(({name,startMs,endMs,lowHz,highHz,level})=>{
    const q=b.h2.find(v=>v.name===name&&v.lowHz===lowHz);
    return q?[{name,startMs,endMs,lowHz,highHz,level:pair(level,q.level)}]:[];
  });
  return {rows,onsetDeltaMs,attack,ring,temporal,timing,thresholds,impactSensitive,h2};
}
export function comparePhases(reference:PhaseDescription,trial:PhaseDescription){
  if(reference.features.length!==trial.features.length)throw Error('Use the same note windows for both recordings.');
  const perWindow=reference.features.map((a,i)=>compareWindow(a,trial.features[i],Math.min(40000,reference.rate)===Math.min(40000,trial.rate)));
  function mean(key:'attack'|'ring'|'temporal'|'timing'){
    let cost=0,weight=0;
    perWindow.forEach((w,i)=>{
      const ref=reference.features[i];
      if(key==='ring'&&!ref.phases.some(p=>p.name==='early'))return;
      const level=ref.rms>silence?ref.rms:trial.features[i].rms;
      cost+=level*w[key];
      weight+=level;
    });
    return unit(cost/(weight||1));
  }
  return {perWindow,attack:mean('attack'),ring:mean('ring'),temporal:mean('temporal'),timing:mean('timing')};
}
