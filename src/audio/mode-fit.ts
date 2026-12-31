import type { MotionReport } from './attack-motion';
import type { Colour } from './reference';
import type { RingComparison, PeakFrame } from './ring-analysis';

type Window=RingComparison[number]['windows'][number];
type Peak=PeakFrame['peaks'][number];

function aligned(w:Window|undefined){
  if(!w?.b)return false;
  const x=w.a.peaks[0],y=w.b.peaks[0];
  return x?.confidence>=.35 && y?.confidence>=.35 &&
    Math.abs(x.hz-y.hz)<=500/(w.endMs-w.startMs)+.003*x.hz;
}

// Upper-band energy often comes from broadband contact noise. Only
// propose a mode when a distinct line persists in another window in
// each clip. The actual rendered comparison still decides whether the
// physical string, its companion or neither produced the discrepancy.
function upperMoves(windows:Window[],at:number,pitch:number):Colour[]{
  const w=windows.find(x=>x.startMs===at);
  if(!w?.b || aligned(w))return [];
  const reliable=(p:Peak,span:number)=>p.confidence>=.4 && p.prominenceDb>=6 &&
    p.share>=.025 && !!p.bandwidthHz && p.bandwidthHz<=3000/span;
  const stable=(p:Peak,side:'a'|'b')=>reliable(p,w.endMs-w.startMs) &&
    windows.some(other=>other!==w && other[side]?.peaks.some(q=>
      reliable(q,other.endMs-other.startMs) && Math.abs(p.hz-q.hz)<1000/(other.endMs-other.startMs)+p.hz*.003));
  const target=w.a.peaks[0];
  if(!target||!stable(target,'a'))return [];
  const nearest=w.b.peaks.filter(q=>stable(q,'b'))
    .sort((a,b)=>Math.abs(a.hz-target.hz)-Math.abs(b.hz-target.hz))[0];
  if(!nearest)return [];
  const shift=Math.round(1200*Math.log2(target.hz/nearest.hz));
  const mode=Math.round(nearest.hz/pitch);
  if(mode<2 || mode>128 || Math.abs(shift)>60)return [];
  const level=Math.round(Math.max(-6,Math.min(6,
    w.a.levelDb-w.b.levelDb+10*Math.log10(target.share/nearest.share))));
  if(Math.abs(shift)<3 && Math.abs(level)<1)return [];
  // Stiffness stretches high partials. Test a lower mode index as
  // an alternative while keeping the observed detuning in cents.
  const choices=mode>2?[mode,mode-1]:[mode];
  return choices.map((n):Colour=>at===140
    ? {lateRatio:n,lateTune:shift,mainLate:level,partnerLate:level}
    : {modeRatio:n,mainTune:shift,partnerTune:shift,mainLevel:level,partnerLevel:level});
}


// Absolute, played-pitch-relative targets. The two strings may contribute
// in either order. The actual stereo render decides between proposals.
export function modeProposals(report:MotionReport|undefined,key:number) {
  const row=report?.ringing?.find(x=>x.band==='mid');
  const split:Colour[]=[],late:Colour[]=[];
  const high=report?.ringing?.find(x=>x.band==='high');
  const pitch=440*2**((key-69)/12);
  const mid=row?.windows.find(w=>w.startMs===80);
  const early=row?.windows.find(w=>w.startMs===45);
  const end=row?.windows.find(w=>w.startMs===140);
  const cents=(a:number,b:number)=>Math.round(1200*Math.log2(a/b));
  const nearest=(hz:number)=>Math.round(hz/pitch);
  // The split and handover each have only one editable slot. If a
  // coherent mid-band match occupies one, keep it through this pass.
  const splitMatched=aligned(mid) && (!early?.b || aligned(early));
  const lateMatched=aligned(end);
  if(mid?.b&&!splitMatched){
    const from=mid.b.peaks[0];
    const anchor=from?.hz;
    const modeRatio=nearest(anchor);
    if(from?.confidence>=.35 && modeRatio>=2 && modeRatio<=128){
      const neighbors=mid.a.peaks.filter(p=>p.confidence>=.35&&Math.abs(cents(p.hz,anchor))<=65);
      const left=neighbors.find(p=>p.hz<anchor),right=neighbors.find(p=>p.hz>anchor);
      const dip=mid.a.dips.find(d=>left&&right&&d.hz>left.hz&&d.hz<right.hz&&d.depthDb>=3);
      if(left && right && dip && Math.abs(cents(dip.hz,anchor))<20){
        const down=cents(left.hz,anchor),up=cents(right.hz,anchor);
        const first=early?.a.peaks[0];
        const leads=first && first.confidence>=.35 && Math.abs(cents(first.hz,left.hz))<16;
        const trail:Colour=leads?{mainLevel:6,mainDecay:-50,partnerLevel:-1}:{};
        // The measured maximum can be a moving or blended peak. Widen
        // the proposed split by a fraction of the observed spacing,
        // and try a shorter leading mode against a longer second one.
        const gap=up-down;
        const wider:Colour={modeRatio,mainTune:Math.round(down-gap/6),partnerTune:Math.round(up+gap/8)};
        if(leads)Object.assign(wider,{mainLevel:9,mainDecay:-60,partnerDecay:10});
        split.push({modeRatio,mainTune:down,partnerTune:up},
          {modeRatio,mainTune:up,partnerTune:down},
          {modeRatio,mainTune:down,partnerTune:up,...trail},
          wider,{...wider,ringMotion:50});
      }else if(neighbors.length){
        const shift=cents(neighbors[0].hz,anchor);
        if(Math.abs(shift)>=3)split.push({modeRatio,mainTune:shift,partnerTune:shift});
      }
    }
  }
  if(end?.b&&!lateMatched){
    const target=end.a.peaks[0];
    if(target?.confidence>=.35 && Math.abs(cents(target.hz,end.b.peakHz))>20){
      // Try the closest observed partial and one below the nominal mode.
      // String stretch moves upper modes above exact harmonic multiples.
      const source=end.b.peaks.find(p=>p.confidence>.2&&Math.abs(cents(target.hz,p.hz))<=65);
      const mode=nearest(target.hz);
      if(mode>=3 && mode<=128){
        const adjust=source?cents(target.hz,source.hz):cents(target.hz,mode*pitch);
        late.push({lateRatio:mode,lateTune:adjust,partnerLate:10},
          {lateRatio:mode,lateTune:adjust,mainLate:9},
          {lateRatio:mode-1,mainLate:9,lateTune:Math.round(cents(target.hz,(mode-1)*pitch)/2)},
          {lateRatio:mode-1,mainLate:6,lateTune:Math.round(cents(target.hz,(mode-1)*pitch)/3)});
      }
    }
  }
  // Test the handover jointly too. A new late mode may only become
  // useful once the competing, initially dominant group is reduced.
  if(split.length===5&&late.length===4&&split[4].modeRatio!==late[3].lateRatio)
    split.push({...split[4],...late[3]});
  if(high){
    if(!splitMatched)split.push(...upperMoves(high.windows,80,pitch));
    if(!lateMatched)late.push(...upperMoves(high.windows,140,pitch));
  }
  for(const row of [...split,...late])for(const k of ['mainTune','partnerTune','lateTune'])
    if(k in row)row[k]=Math.max(-60,Math.min(60,row[k]));
  return {split,late};
}
