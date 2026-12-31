import type { Contour } from '../core/contour';
import { Band } from './note-detail';

const smooth=(x:number)=>x<=0?0:x>=1?1:x*x*(3-2*x);

// Two orthogonal coordinates of a freely rotating mode. These coefficients
// only mix the driven response. There is no independent excitation.
class Beat {
  x=1;y=0;
  private readonly c:number;
  private readonly s:number;
  constructor(rate:number,hz:number){
    const w=2*Math.PI*hz/rate;
    this.c=Math.cos(w); this.s=Math.sin(w);
  }
  advance(){
    const x=this.x;
    this.x=this.c*x-this.s*this.y;
    this.y=this.s*x+this.c*this.y;
  }
}

// A per-voice approximation to energy exchange with sympathetic modes.
// The bridge band excites paired coordinates in quadrature near its centre.
// Slow beating splits the existing lines. No noise source, stored recording,
// global delay, or feedback loop. The notch is independent of the coupling.
export class BridgeVoice {
  private readonly gap?:Band;
  private readonly cut:number;
  private readonly drive?:Band;
  private readonly body?:Band;
  private readonly mix:number;
  private readonly quad:number;
  private readonly a?:Beat;
  private readonly b?:Beat;
  private readonly c?:Beat;
  private z=0;
  private readonly dt:number;
  private readonly offsetFrames:number;

  static create(rate:number,rootHz:number,s:Contour,offsetFrames=0){
    if(!s.bridgeMotion&&!s.gapDepth)return;
    const voice=new BridgeVoice(rate,rootHz,s,offsetFrames);
    return voice.drive||voice.gap?voice:undefined;
  }
  constructor(rate:number,rootHz:number,s:Contour,offsetFrames=0){
    this.offsetFrames=offsetFrames;
    this.dt=1000/rate;
    const hz=rootHz*(s.bridgeRatio??15);
    this.mix=.0075*(s.bridgeMotion??0);
    this.quad=0;
    if(this.mix&&hz>=40&&hz<rate*.34){
      this.drive=new Band(rate,hz,1.35);
      this.body=new Band(rate,hz,1.35);
      // First-order all-pass, a quarter cycle behind the driven mode.
      const k=Math.tan(Math.PI*hz/rate);
      this.quad=(k-1)/(k+1);
      const beat=Math.min(rootHz,210);
      this.a=new Beat(rate,beat/Math.sqrt(6));
      this.b=new Beat(rate,-beat/Math.sqrt(3));
      this.c=new Beat(rate,beat/Math.sqrt(15));
    }
    const gap=rootHz*(s.gapRatio??32);
    this.cut=10**((s.gapDepth??0)/20)-1;
    if(this.cut&&gap>=40&&gap<rate*.46){
      // Express half-power width in units of the played pitch. Correct the
      // damping for the frequency warping of the digital bandpass.
      const width=Math.min(gap*.4,Math.max(3,rootHz*(s.gapWidth??.55)));
      this.gap=new Band(rate,gap,Math.sin(2*Math.PI*gap/rate)/(2*Math.tan(Math.PI*width/rate)));
    }
  }
  process(x:number,frame:number){
    const age=(frame+this.offsetFrames)*this.dt;
    let y=x;
    if(this.drive&&this.body){
      const p=this.body.process(this.drive.process(x));
      const q=this.quad*p+this.z;
      this.z=p-this.quad*q;
      const a=this.a!,b=this.b!,c=this.c!;
      const u=.67*a.x+.58*b.x+.46*c.x;
      const v=.67*a.y+.58*b.y+.46*c.y;
      // The exchange rises after contact and relaxes on long held notes.
      const m=this.mix*smooth((age-20)/54)*(1-.8*smooth((age-155)/175));
      y+=(Math.sqrt(1-m*m)-1)*p+m*(p*u-q*v);
      a.advance();b.advance();c.advance();
    }
    if(this.gap){
      const centre=this.gap.process(y);
      y+=this.cut*smooth((age-42)/45)*centre;
    }
    return y;
  }
}
