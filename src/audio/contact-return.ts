import { contactRatios, type Contour } from '../core/contour';

const smooth=(t:number)=>t<=0?0:t>=1?1:t*t*(3-2*t);
export function contactWeight(ms:number,late:boolean){
  const u=smooth((ms-3.5)/2.5);
  return late?u*(1-smooth((ms-9)/2.5)):smooth((ms-.05)/.3)*(1-u);
}

// A short feed-forward approximation to returns from the contact point.
// Delay scales with period. The small buffer stores only this voice's input,
// with no recirculation. Bound the total direct + reflected gain per zone.
export class ContactReturn {
  private readonly taps:{lag:number;fraction:number;a:number;b:number}[]=[];
  private readonly history:Float64Array;
  private readonly dt:number;
  private readonly offset:number;
  private index=0;
  static create(rate:number,root:number,s:Contour,offset=0){
    if(contactRatios.some((_,i)=>s['touchReturn'+i]||s['freeReturn'+i]))
      return new ContactReturn(rate,root,s,offset);
  }
  constructor(rate:number,root:number,s:Contour,offset=0){
    this.dt=1000/rate;this.offset=offset;
    let aSum=0,bSum=0,length=2;
    for(const [i,ratio] of contactRatios.entries()){
      const delay=ratio*rate/root;
      const a=i<7?(s['touchReturn'+i]??0)/100:0,b=(s['freeReturn'+i]??0)/100;
      if((!a&&!b)||delay*this.dt>=11.5)continue;
      const lag=Math.floor(delay);
      length=Math.max(length,lag+2);
      this.taps.push({lag,fraction:delay-lag,a,b});
      aSum+=Math.abs(a);bSum+=Math.abs(b);
    }
    for(const tap of this.taps){
      tap.a/=Math.max(1,aSum/1.5);
      tap.b/=Math.max(1,bSum/1.5);
    }
    this.history=new Float64Array(length);
  }
  process(x:number,n:number){
    const ms=(n+this.offset)*this.dt;
    if(ms>=11.5)return x;
    const h=this.history;
    h[this.index]=x;
    const a=contactWeight(ms,false),b=contactWeight(ms,true);
    let y=x;
    for(let i=0;i<this.taps.length;i++){
      const tap=this.taps[i];
      let p=this.index-tap.lag;
      if(p<0)p+=h.length;
      y+=(a*tap.a+b*tap.b)*(h[p]+tap.fraction*(h[p?p-1:h.length-1]-h[p]));
    }
    if(++this.index===h.length)this.index=0;
    return y;
  }
}
