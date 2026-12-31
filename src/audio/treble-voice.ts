import { Band } from './note-detail';
import { trebleBands, type Contour } from '../core/contour';

type Region={filter:Band;start:number;middle:number;end:number;gain:number;step:number};
const smooth=(t:number)=>t<=0?0:t>=1?1:t*t*(3-2*t);
const amount=(db:number)=>10**(db*.05)-1;

// Broad, standard fractional-octave regions. Each lane is a parallel
// difference from dry. The filters are driven by this voice alone. Keep
// their history before the fade starts and retire them after 260 ms.
export class TrebleVoice {
  private readonly regions:Region[]=[];
  private readonly ms:number;
  static create(rate:number,s:Contour,offset:number) {
    if(!trebleBands.some(({id,hz})=>hz<rate*.46 &&
        (s[id+'Early']||s[id+'Body']||s[id+'Late'])))return;
    return new TrebleVoice(rate,s,offset);
  }
  private constructor(rate:number,s:Contour,private offset:number) {
    this.ms=1000/rate;
    for(const {id,hz,q} of trebleBands) {
      const start=amount(s[id+'Early']??0),middle=amount(s[id+'Body']??0),end=amount(s[id+'Late']??0);
      if(hz<rate*.46 && (start||middle||end))
        this.regions.push({filter:new Band(rate,hz,q),start,middle,end,gain:0,step:0});
    }
    if(offset)for(const r of this.regions)r.gain=this.level(r,offset*this.ms);
  }
  private level(r:Region,t:number) {
    if(t<50)return r.start*smooth((t-25)/25);
    if(t<115)return r.start+(r.middle-r.start)*smooth((t-60)/55);
    if(t<175)return r.middle+(r.end-r.middle)*smooth((t-125)/50);
    return r.end*(1-smooth((t-195)/65));
  }
  process(x:number,frame:number) {
    const clock=frame+this.offset;
    if(clock*this.ms>=260)return x;
    let y=x;
    for(let i=0;i<this.regions.length;i++){
      const r=this.regions[i];
      if(!(frame&15))r.step=(this.level(r,(clock+16)*this.ms)-r.gain)/16;
      y+=r.filter.process(x)*r.gain;
      r.gain+=r.step;
    }
    return y;
  }
}
