import { trebleBands,type Contour } from '../core/contour';

const ease=(t:number)=>t<=0?0:t>=1?1:t*t*(3-2*t);
export const strikeBands=trebleBands.map((b,i)=>({...b,q:[3.5,1.85,2.1,1.25][i]}));

// The same three gain controls can follow a short contact, ringing
// and decay instead of the slower parallel curves used by older projects.
// First let the pressure interval and the initial audible contact pass.
// The last knot returns to unity on held notes.
export function strikeStages(ms:number) {
  const a=ease((ms-13)/4),b=ease((ms-32)/21),c=ease((ms-61)/26);
  return [a-b,b-c,c*(1-ease((ms-150)/72))];
}

// Peaking sections have unity response at DC and Nyquist. Store only
// the difference from dry, so inactive sections are exact bypasses.
class Region {
  private readonly alpha:number;
  private readonly a:number;
  private g=0;private p=0;private q=0;
  private u=0;private v=0;
  constructor(rate:number,hz:number,width:number,private gains:number[]){
    const w=2*Math.PI*hz/rate;
    this.a=-2*Math.cos(w);
    this.alpha=Math.sin(w)/(2*width);
  }
  update(weights:number[]){
    const db=weights[0]*this.gains[0]+weights[1]*this.gains[1]+weights[2]*this.gains[2];
    const A=10**(db*.025),f=this.alpha/A;
    this.g=(A*A-1)*f/(1+f);
    this.p=this.a/(1+f);
    this.q=(1-f)/(1+f);
  }
  process(x:number){
    const w=this.g*x,y=w+this.u;
    this.u=this.v-this.p*y;
    this.v=-w-this.q*y;
    return x+y;
  }
}

export class StrikeTreble {
  private readonly regions:Region[]=[];
  private readonly start:number;
  private readonly dt:number;
  static create(rate:number,s:Contour,offset=0){
    if(!s.trebleQuick)return;
    const voice=new StrikeTreble(rate,s,offset);
    return voice.regions.length?voice:undefined;
  }
  private constructor(rate:number,s:Contour,offset:number){
    this.dt=1000/rate;
    this.start=(s.sampleRise?s.samplePress??0:0)-offset*this.dt;
    for(const {id,hz,q} of strikeBands){
      if(hz>=rate*.44)continue;
      const gains=['Early','Body','Late'].map(k=>s[id+k]??0);
      if(gains.some(Boolean))this.regions.push(new Region(rate,hz,q,gains));
    }
  }
  process(input:number,frame:number){
    const age=frame*this.dt-this.start;
    if(age>=224)return input;
    if(!(frame&15)){
      const weights=strikeStages(age);
      for(const r of this.regions)r.update(weights);
    }
    let y=input;
    for(const r of this.regions)y=r.process(y);
    return y;
  }
}
