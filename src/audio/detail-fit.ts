import type { comparePhases, PhaseDelta } from './rc37-phase';
import { fineEdges } from './rc37-phase';

type Detail = ReturnType<typeof comparePhases>['perWindow'][number];

const useful=(p:PhaseDelta)=>p.delta!==null && p.a!==null && p.a>-75;
const gaps=(pairs:PhaseDelta[])=>pairs.filter(useful).map(v=>v.delta!);
function spread(values:number[]) {
  // RMS prevents opposite errors cancelling. The worst crossing gets a
  // limited vote. A single uncertain threshold cannot dominate the attack.
  if(!values.length)return 0;
  const rms=Math.sqrt(values.reduce((n,x)=>n+x*x,0)/values.length);
  return .72*rms+.28*Math.max(...values.map(Math.abs));
}
type Terms=[number,number[]][];
function combine(terms:Terms) {
  let total=0,sum=0;
  for(const [w,values] of terms)if(values.length) {
    total+=w;
    sum+=w*Math.min(1,spread(values)/18);
  }
  return sum/(total||1);
}

function detailTerms(window:Detail) {
  const {rows,thresholds,h2}=window;
  const impact=rows.find(p=>p.name==='impact'&&p.complete);
  const developing=rows.find(p=>p.name==='developing'&&p.complete);
  const first=gaps(thresholds.filter(t=>t.reliable).map(t=>t.impact));
  const presence=gaps(thresholds.map(t=>t.developing));
  const contact:Terms=[
    [.34,first.length?first:impact?.highReliable?gaps([impact.high]):[]],
    [.2,impact?gaps([impact.level]):[]],
    [.36,presence.length?presence:developing?gaps([developing.bands[5]]):[]],
    [.10,developing?gaps([developing.level,developing.high]):[]]
  ];
  const body:Terms=[[1,gaps(h2.map(h=>h.level))]];
  const bands=(name:string)=>gaps(rows.find(r=>r.name===name&&r.complete)?.fine??[]);
  const peaks:Terms=[[.3,bands('early')],[.7,bands('sustain')]];
  return {contact,body,peaks};
}

// Zero can mean either a perfect match or no comparable intervals. Inspect
// the same usable measurements as the score, before reducing them to a number.
export function hasDetailEvidence(window:Detail,weights:Record<'contact'|'body'|'peaks',number>) {
  const terms=detailTerms(window);
  return (['contact','body','peaks'] as const).some(k=>
    weights[k]>0&&terms[k].some(([,values])=>values.length>0));
}

export function detailScores(window:Detail) {
  const {contact,body,peaks}=detailTerms(window);
  return {contact:combine(contact),body:combine(body),peaks:combine(peaks)};
}

type Moves=Record<string,number>;
// Gains are deltas. Ratio values are absolute multiples of the note pitch.
// Return hypotheses only. All candidates still have to survive a real render.
export function detailMoves(w:Detail,key:number) {
  const body:Moves={}, attack:Moves={}, peaks:Moves={};
  for(const h of w.h2)if(useful(h.level))body[h.name==='mid'?'h2Body':'h2Late']=-h.level.delta!;
  const dev=w.rows.find(r=>r.name==='developing'&&r.complete)?.bands[5];
  if(dev&&useful(dev))attack.attackPresence=-dev.delta!;
  const impact=w.rows.find(r=>r.name==='impact'&&r.complete);
  if(impact && useful(impact.level)){
    const fraction=w.impactSensitive?.35:.7;
    attack.impactTrim=-impact.level.delta!*fraction;
  }
  if(impact?.highReliable && useful(impact.high)&&!w.impactSensitive)
    attack.impactAir=-(impact.high.delta!-(impact.level.delta??0));
  const sustain=w.rows.find(r=>r.name==='sustain'&&r.complete&&r.resolved);
  if(sustain){
    const hz=440*2**((key-69)/12);
    for(const [id,f,sign] of [['ridge',sustain.peakHz.b,1],['peak',sustain.peakHz.a,-1]] as const) {
      if(!f || f/hz<1 || f/hz>160)continue;
      const i=fineEdges.findIndex((edge,i)=>i>0&&edge>=f)-1;
      const band=sustain.fine[i];
      if(!band||!useful(band)||sign*band.delta!<.75)continue;
      peaks[id+'Ratio']=f/hz;
      peaks[id+'Gain']=-band.delta!;
    }
  }
  return {body,attack,peaks};
}
