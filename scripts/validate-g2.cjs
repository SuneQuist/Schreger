#!/usr/bin/env node
'use strict';
// Run in the source checkout after installing TypeScript:
//   node scripts/validate-g2.cjs ../lab38 ../new-results ../my-renders extra.wav
// The first two arguments are required. Additional paths may be individual
// files or folders containing 224 ms, 48 kHz, stereo PCM16 G2 renders.
// This reads (and runs the frozen scorer from) the supplied RC38 lab.
// Give a fresh output directory under an existing parent outside the lab.
// summary.csv uses 1% gates. Common = RC37 lag (even for A vs shifted A),
// own = signed correlation at each pair's best absolute full-note lag.
// Legacy starts at the overlap, audible at the candidate's 1% crossing.
// The fixed_* columns hold both the RC37 lag and RC38 start frame constant
// across every clip, matching the windows in Experiment F's Timing.csv.
// thresholds.csv starts intervals at 1/5/10% on each side. All dB deltas
// are take minus A with one -20 dBFS RMS calibration per recording. Impact,
// developing, late mid, early ring and peaks cover 0–10, 10–25, 25–40,
// 40–80, 80–180 ms. H2 covers 80–140 and 160–210 ms, 151–248 Hz.
// curves.csv uses 40 ms of energy for each gate and band. Blanks mean
// insufficient signal, duration or bandwidth. No marker changes the score.

const fs=require('node:fs'),path=require('node:path');
const assert=require('node:assert/strict');

function meter(parent) {
  const ts=require('typescript');
  const source=path.resolve(__dirname,'../src/audio/attack-motion.ts');
  // The meter's imports are type-only. Build it in a temporary directory
  // so the test does not depend on a previously generated editor bundle.
  const result=ts.transpileModule(fs.readFileSync(source,'utf8'),{fileName:source,
    compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}});
  const tmp=fs.mkdtempSync(path.join(parent,'schreger-g2-'));
  try {
    const file=path.join(tmp,'attack-motion.cjs');
    fs.writeFileSync(file,result.outputText);
    return require(file);
  } finally { fs.rmSync(tmp,{recursive:true,force:true}); }
}
function expand(file) {
  if(!fs.statSync(file).isDirectory())return [file];
  return fs.readdirSync(file,{withFileTypes:true})
    .filter(x=>x.isDirectory()||x.isFile()&&/\.wav$/i.test(x.name))
    .map(x=>path.join(file,x.name)).sort().flatMap(expand);
}
function csv(rows) {
  const keys=Object.keys(rows[0]);
  const cell=x=>{
    if(x==null)return '';
    if(typeof x==='number') {
      if(!Number.isFinite(x))throw Error('Non-finite measurement.');
      return String(Number(x.toFixed(7)));
    }
    const value=String(x);
    return '"'+(/^[=+@\s-]/.test(value)?"'":'')+value.replaceAll('"','""')+'"';
  };
  return [keys.join(','),...rows.map(row=>keys.map(k=>cell(row[k])).join(','))].join('\r\n')+'\r\n';
}

// Whole-note normalization uses all energy, including non-overlapping ends.
// The separate first-480 comparison uses only the first 10 ms of two takes.
function dot(a,b,lag,length=a.left.length) {
  let ab=0,aa=0,bb=0;
  for(let i=0;i<length;i++) {
    aa+=a.left[i]**2+a.right[i]**2;
    bb+=b.left[i]**2+b.right[i]**2;
    const j=i+lag;
    if(j>=0&&j<length)ab+=a.left[i]*b.left[j]+a.right[i]*b.right[j];
  }
  return aa&&bb?ab/Math.sqrt(aa*bb):null;
}
function close(x,y,tol=1e-6) {
  assert.ok(Number.isFinite(x)&&Math.abs(x-y)<tol,'Expected '+y+', got '+x);
}
function main() {
  const [lab,out,...extras]=process.argv.slice(2).map(p=>path.resolve(p));
  if(!lab||!out)throw Error('Usage: node scripts/validate-g2.cjs LAB38 NEW_OUTPUT [WAV_OR_DIR ...]');
  if(fs.existsSync(out))throw Error('Choose a fresh output directory.');
  const relative=path.relative(fs.realpathSync(lab),fs.realpathSync(path.dirname(out)));
  if(!path.isAbsolute(relative)&&relative.split(path.sep)[0]!=='..')throw Error('Choose an output path outside the RC38 lab.');
  const inside=file=>path.join(lab,file);
  const rel=file=>path.relative(lab,file).split(path.sep).join('/');
  const {readWav,score}=require(inside('analysis/rescore.cjs'));
  const {describe}=require(inside('analysis/report.cjs'));
  const {describeMotion,compareMotion,attackWindow}=meter(path.dirname(out));
  const rc36=score(inside('original/C.wav'));
  const archive=require(inside('original/diagnostics.json'));
  close(rc36.score,100*archive.after,5e-6);
  for(const [k,v] of Object.entries(archive.examples[0].after.components))
    close(rc36.components[k],100*v,5e-6);
  const base=['original/A.wav','baseline/G2-RC37.wav','G2-RC38.wav','baseline/E-offline.wav'].map(inside);
  const runs=expand(inside('runs'));
  assert.equal(runs.length,36,'Use the original RC38 lab with all eight searches and 36 finalist WAVs.');
  const files=new Map([...base,...runs].map(file=>[file,rel(file)]));
  for(const [index,extra] of extras.entries()) {
    const items=expand(extra);
    if(!items.length)throw Error('No WAV files in '+extra);
    for(const file of items)if(!files.has(file)) {
      const label=path.relative(path.dirname(extra),file).split(path.sep).join('/');
      files.set(file,'extra-'+(index+1)+'/'+label);
    }
  }
  const reference=readWav(base[0]),rc38=readWav(base[2]);
  const window={start:0,end:reference.left.length/reference.rate,notes:[{key:43}]};
  const ref=describeMotion(reference,window);
  const anchor=describeMotion(rc38,window).start;
  assert.equal(anchor,292,'Archived RC38 1% crossing changed');
  const commonLag=Math.round(describe(base[1]).summary.lag_ms*reference.rate/1000);
  assert.equal(commonLag,-86,'Archived RC37 alignment changed');
  const summary=[],thresholds=[],curves=[];
  for(const [file,clip] of files) {
    const signal=readWav(file);
    const {summary:s,markers,absolute,treble}=describe(file);
    const motion=describeMotion(signal,window);
    const ownLag=Math.round(s.lag_ms*signal.rate/1000);
    const common=compareMotion(ref,motion,commonLag);
    const fixed=attackWindow(ref,motion,commonLag,anchor,true);
    assert.ok(fixed,'Not enough frames for the fixed RC38 comparison');
    const own=ownLag===commonLag?common:compareMotion(ref,motion,ownLag);
    close(dot(reference,signal,ownLag),s.correlation,1e-8);
    const rows=markers.map((m,i)=>{
      const gate=own.b.gates[i];
      close(m.onsetMs,gate.onsetMs);
      const delta=(start,end,lo,hi)=>absolute.find(r=>r.onset_percent===m.onsetPercent&&
        r.start_ms===start&&r.end_ms===end&&r.band_from_Hz===lo&&r.band_to_Hz===hi).delta_from_A_dB;
      for(const [band_hz,key] of [['0-550','low'],['2000-5000','mid'],['5000-20000','high'],['full','full']]) {
        const c=gate[key];
        curves.push({clip,onset_pct:m.onsetPercent,band_hz,t10_ms:c?.t10,t25_ms:c?.t25,t50_ms:c?.t50,
          t75_ms:c?.t75,first5_pct:c?.first5,first10_pct:c?.first10,first20_pct:c?.firstHalf,ms5_10_pct:c?c.first10-c.first5:null,ms10_20_pct:c?c.firstHalf-c.first10:null,first40_pct:c?.first40,level40_dBFS:c?.level40Db,second20_pct:c?100-c.firstHalf:null});
      }
      return {clip,onset_pct:m.onsetPercent,onset_ms:m.onsetMs,independent_10ms_r:own.onsets[i].correlation,
        minus2_r:own.onsets[i].jitter[0],minus1_r:own.onsets[i].jitter[1],plus1_r:own.onsets[i].jitter[3],plus2_r:own.onsets[i].jitter[4],
        full_first20_pct:gate.full?.firstHalf,mid_first20_pct:gate.mid?.firstHalf,mid_t50_ms:gate.mid?.t50,
        high_t50_ms:gate.high?.t50,mid_minus_high_ms:gate.leadMs,
        impact_delta_dB:m.impact,developing_delta_dB:m.developing,late_mid_delta_dB:delta(25,40,2000,5000),
        attack_mid_delta_dB:delta(0,40,2000,5000),early_ring_delta_dB:m.ring,
        late_high_delta_dB:m.lateAttack,attack_high_delta_dB:m.attack,sustain_high_delta_dB:m.sustain,
        early_peak3000_3300_delta_dB:delta(40,80,3000,3300),
        treble_decay_dB:treble[i].decay_dB,decay_delta_dB:m.decay,
        peak2500_3000_delta_dB:m.lowerPeak,peak3000_3300_delta_dB:m.upperPeak,
        peak3500_4000_delta_dB:delta(80,180,3500,4000),H2_mid_delta_dB:m.bodyMid,H2_late_delta_dB:m.bodyLate};
    });
    thresholds.push(...rows);
    summary.push({clip,RC36_error:s.RC36_error,noise_error:s.noise_error,brightness_Hz:s.brightness_Hz,
      above_1k_pct:s.above_1k_pct,rise_ms:s.rise_ms,first_nonzero_frame:own.b.firstFrame,
      common_lag_frames:commonLag,common_whole_r:dot(reference,signal,commonLag),
      common_legacy_10ms_r:common.legacy,common_audible_10ms_r:common.audible,
      common_low_10ms_r:common.low,common_high_10ms_r:common.high,
      fixed_a_frame:fixed.frames.aFrame,fixed_b_frame:fixed.frames.bFrame,
      fixed_audible_10ms_r:fixed.full,fixed_low_10ms_r:fixed.low,
      fixed_above550_10ms_r:fixed.above550,fixed_high_10ms_r:fixed.high,
      own_lag_frames:ownLag,own_whole_r:s.correlation,own_legacy_10ms_r:own.legacy,
      own_audible_10ms_r:own.audible,own_low_10ms_r:own.low,own_high_10ms_r:own.high,
      first480_r_vs_RC38:dot(rc38,signal,0,480),...rows[0]});
  }
  const chosen=summary[2];
  close(chosen.RC36_error,9.7330613);
  close(chosen.common_legacy_10ms_r,.4004343);
  close(chosen.common_audible_10ms_r,.6799985);
  close(chosen.mid_first20_pct,27.50,.005);
  close(summary[0].mid_first20_pct,48.82,.005);
  close(summary[3].mid_first20_pct,44.71,.005);
  const finalists=thresholds.filter(r=>r.clip.startsWith('runs/'));
  assert.ok(finalists.every(r=>Number.isFinite(r.mid_minus_high_ms)));
  const tables={summary,thresholds,curves};
  const output=Object.entries(tables).map(([name,rows])=>[name+'.csv',csv(rows)]);
  fs.mkdirSync(out);
  for(const [name,text] of output)fs.writeFileSync(path.join(out,name),text,{flag:'wx'});
  console.log('Verified frozen RC36 diagnostics, RC38 baseline and common lag. Measured '+summary.length+' WAVs.');
  for(const pct of [1,5,10]) {
    const lead=finalists.filter(r=>r.onset_pct===pct).map(r=>r.mid_minus_high_ms);
    console.log('RC38 finalists, '+pct+'% onset, mid minus high t50 (ms):',Math.min(...lead).toFixed(3),'to',Math.max(...lead).toFixed(3));
  }
}
main();
