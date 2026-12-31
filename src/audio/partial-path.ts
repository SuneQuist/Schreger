import type { Contour } from '../core/contour';
import { Band } from './note-detail';

const ease=(t:number)=>t<=0?0:t>=1?1:t*t*(3-2*t);
const regions=['Start','Body','End'];
const deg=Math.PI/180;

// A synchronous detector following the played partial. Both baseband filters
// start empty. The local carrier only rotates existing signal back into place.
class Partial {
  private readonly c:number;
  private readonly s:number;
  private readonly alpha:number;
  private readonly gains:number[];
  private readonly angles:number[];
  private readonly unitGain:boolean;
  private readonly fixedAngle:boolean;
  private readonly fixedSin:number;
  private readonly fixedCos:number;
  private x=1;private y=0;
  private i=0;private q=0;private u=0;private v=0;
  private a=0;private b=0;private da=0;private db=0;
  constructor(rate:number,root:number,h:number,settings:Contour){
    const w=2*Math.PI*root*h/rate;
    this.c=Math.cos(w); this.s=Math.sin(w);
    this.alpha=1-Math.exp(-2*Math.PI*Math.min(80,root*.29)/rate);
    this.gains=regions.map(r=>settings['arc'+r+h]??0);
    this.angles=regions.map(r=>(settings['turn'+r+h]??0)*deg);
    this.unitGain=this.gains.every(v=>v===0);
    this.fixedAngle=this.angles.every(v=>v===this.angles[0]);
    this.fixedSin=Math.sin(this.angles[0]); this.fixedCos=Math.cos(this.angles[0]);
  }
  // All partials share the same attack clock and interpolation weights.
  // Avoid exponentials for rotation-only paths and trig for gain-only paths.
  target(idx:number,t:number,weight:number){
    const g=this.gains,a=this.angles;
    const gain=this.unitGain?1:10**((g[idx]+t*(g[idx+1]-g[idx]))/20);
    const angle=this.fixedAngle?0:a[idx]+t*(a[idx+1]-a[idx]);
    this.da=(2*weight*(gain*(this.fixedAngle?this.fixedCos:Math.cos(angle))-1)-this.a)/16;
    this.db=(2*weight*gain*(this.fixedAngle?this.fixedSin:Math.sin(angle))-this.b)/16;
  }
  // The target stays fixed for a span of at most 16 frames.
  add(data:Float64Array,dry:Float64Array,start:number,stop:number){
    const {alpha,c,s,da,db}=this;
    let {x,y,i,q,u,v,a,b}=this;
    for(let n=start;n<stop;n++){
      const input=dry[n];
      i+=alpha*(input*x-i);
      q+=alpha*(input*y-q);
      u+=alpha*(i-u);
      v+=alpha*(q-v);
      a+=da;b+=db;
      data[n]+=a*(u*x+v*y)+b*(v*x-u*y);
      const oldX=x;
      x=c*x-s*y;
      y=s*oldX+c*y;
    }
    this.x=x;this.y=y;this.i=i;this.q=q;this.u=u;this.v=v;this.a=a;this.b=b;
  }
  difference(input:number){
    const {x,y,alpha}=this;
    this.i+=alpha*(input*x-this.i);
    this.q+=alpha*(input*y-this.q);
    this.u+=alpha*(this.i-this.u);
    this.v+=alpha*(this.q-this.v);
    this.x=this.c*x-this.s*y;
    this.y=this.s*x+this.c*y;
    this.a+=this.da;this.b+=this.db;
    return this.a*(this.u*x+this.v*y)+this.b*(this.v*x-this.u*y);
  }
}

export class PartialPath {
  private readonly modes:Partial[]=[];
  private readonly dt:number;
  private readonly offset:number;
  static create(rate:number,rootHz:number,s:Contour,offsetFrames=0){
    if(!Object.keys(s).some(k=>/^(arc|turn)/.test(k)&&s[k]))return;
    const voice=new PartialPath(rate,rootHz,s,offsetFrames);
    return voice.modes.length?voice:undefined;
  }
  constructor(rate:number,root:number,s:Contour,offset:number){
    this.dt=1000/rate;this.offset=offset;
    for(let h=1;h<=6&&h*root<rate*.45;h++){
      if(regions.some(r=>s['arc'+r+h]||s['turn'+r+h]))this.modes.push(new Partial(rate,root,h,s));
    }
  }
  private update(age:number){
    const ms=age+16*this.dt, modes=this.modes;
    const weight=ease((ms-10)/25)*(1-ease((ms-190)/110));
    const first=ms<100, t=first?ease((ms-35)/65):ease((ms-100)/80);
    for(let i=0;i<modes.length;i++)modes[i].target(first?0:1,t,weight);
  }
  block(data:Float64Array,dry:Float64Array,from:number,count:number){
    const {modes,dt,offset}=this;
    if((from+offset)*dt>=300||!count)return;
    // The boundary uses the scalar clock even at non-integer device rates.
    let stop=count;
    while(stop>0&&(from+stop-1+offset)*dt>=300)stop--;
    for(let i=0;i<stop;i++)dry[i]=data[i];
    // Recalculate targets once per control step, shared by every partial.
    for(let i=0;i<stop;){
      const step=(from+i)&15;
      if(!step)this.update((from+i+offset)*dt);
      const end=Math.min(stop,i+16-step);
      for(let j=0;j<modes.length;j++)modes[j].add(data,dry,i,end);
      i=end;
    }
  }
  process(x:number,frame:number){
    const age=(frame+this.offset)*this.dt;
    if(age>=300)return x;
    const modes=this.modes;
    if(!(frame&15))this.update(age);
    let y=x;
    for(let i=0;i<modes.length;i++)y+=modes[i].difference(x);
    return y;
  }
}

class EdgeBand {
  private readonly filter:Band;
  private readonly a:number;
  private readonly b:number;
  private readonly pole:number;
  private z=0;
  constructor(rate:number,f:number,gain:number,angle:number){
    this.filter=new Band(rate,f,1.1);
    const k=Math.tan(Math.PI*f/rate);
    this.pole=(k-1)/(k+1);
    this.a=10**(gain/20)*Math.cos(deg*angle)-1;
    this.b=-(10**(gain/20))*Math.sin(deg*angle);
  }
  difference(x:number){
    const p=this.filter.process(x);
    const q=this.pole*p+this.z;
    this.z=p-this.pole*q;
    return this.a*p+this.b*q;
  }
}

// Only the first touch. Warm the filters before fading in, and be dry
// again by the time the independent second accent reaches its centre.
export class ContactEdge {
  private readonly modes:EdgeBand[]=[];
  private readonly gain:number;
  private readonly dt:number;
  private readonly offset:number;
  static create(rate:number,root:number,s:Contour,offsetFrames=0){
    if(s.tip||s.woodTip||s.woodTurn||s.wireTip||s.wireTurn||s.pickTip||s.pickTurn)
      return new ContactEdge(rate,root,s,offsetFrames);
  }
  constructor(rate:number,root:number,s:Contour,offset:number){
    this.dt=1000/rate;this.offset=offset;
    this.gain=10**((s.tip??0)/20);
    for(const [i,key] of ['wood','wire','pick'].entries()){
      const gain=s[key+'Tip']??0,angle=s[key+'Turn']??0;
      const hz=root*[3.5,14,32][i];
      if((gain||angle)&&hz<rate*.42)this.modes.push(new EdgeBand(rate,hz,gain,angle));
    }
  }
  process(x:number,frame:number){
    const ms=(frame+this.offset)*this.dt;
    if(ms>=7)return x;
    let y=x;
    for(let i=0;i<this.modes.length;i++)y+=this.modes[i].difference(x);
    return x+ease((ms-.55)/.85)*(1-ease((ms-4)/3))*(y*this.gain-x);
  }
}
