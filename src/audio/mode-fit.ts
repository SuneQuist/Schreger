import type { MotionReport } from './attack-motion';
import type { Colour } from './reference';

// Absolute, played-pitch-relative targets. The two strings may contribute
// in either order. The actual stereo render decides between proposals.
export function modeProposals(report:MotionReport|undefined,key:number) {
  const row=report?.ringing?.find(x=>x.band==='mid');
  const split:Colour[]=[],late:Colour[]=[];
  if(!row)return {split,late};
  const pitch=440*2**((key-69)/12);
  const mid=row.windows.find(w=>w.startMs===80);
  const early=row.windows.find(w=>w.startMs===45);
  const end=row.windows.find(w=>w.startMs===140);
  const cents=(a:number,b:number)=>Math.round(1200*Math.log2(a/b));
  const nearest=(hz:number)=>Math.round(hz/pitch);
  if(mid?.b){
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
  if(end?.b){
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
  for(const row of [...split,...late])for(const k of ['mainTune','partnerTune','lateTune'])
    if(k in row)row[k]=Math.max(-60,Math.min(60,row[k]));
  return {split,late};
}
