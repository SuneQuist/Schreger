// A shared stereo late field. Cross-coupled native DelayNodes can break
// their cycles at different render boundaries. Keeping all eight lines on
// one clock fixes the feedback order for both playback and offline WAV.
export interface RoomResponse {
  rt60:number;
  highRT:number;
  transit:number;
  scattering:number;
  stereo:number;
  late:number;
}

const lengths=[.47,.619,.737,.847,1.016,1.162,1.364,1.559];

export class RoomDSP {
  private size:number;
  private ring:Float32Array;
  private position=0;
  private delay=new Float64Array(8);
  private wanted=new Float64Array(8);
  private memory=new Float64Array(8);
  private read=new Float64Array(8);
  private damping=new Float64Array(8);
  private feedback=new Float64Array(8);
  private trim=new Float64Array(8);
  private smear:Float32Array[];
  private cursors=new Int32Array(2);
  private spread=0;
  private width=0;
  private level=0;
  private target=0;
  private filter:number;
  private smooth:number;
  constructor(private rate:number,s:RoomResponse) {
    this.size=Math.ceil(rate*.17);
    this.ring=new Float32Array(this.size*8);
    this.smear=[new Float32Array(Math.round(rate*.00367)),new Float32Array(Math.round(rate*.00483))];
    this.filter=1-Math.exp(-2*Math.PI*2300/rate);
    this.smooth=1-Math.exp(-1/(.02*rate));
    this.update(s);
    this.delay.set(this.wanted);
    this.level=this.target;
  }

  update({rt60,highRT,transit,scattering,late,stereo}:RoomResponse) {
    this.spread=.21+.48*scattering;
    this.width=.01*stereo;
    this.target=.01*late;
    const time=Math.min(.103,.013+transit*(1.14-.54*scattering));
    for (let i=0;i<8;i++) {
      const frames=Math.round(lengths[i]*time*this.rate);
      this.wanted[i]=frames;
      const seconds=frames/this.rate;
      const retain=Math.min(.976,10**(-3*seconds/rt60));
      this.damping[i]=1-Math.min(1,10**(-3*seconds*(1/highRT-1/rt60)));
      this.feedback[i]=retain;
      this.trim[i]=Math.sqrt((1-retain*retain)/8);
    }
  }

  private diffuse(side:number,x:number) {
    // All-pass input diffuser for irregular arrivals, including mono sources.
    const line=this.smear[side], i=this.cursors[side];
    const y=line[i]-this.spread*x;
    line[i]=x+this.spread*y;
    this.cursors[side]=i+1===line.length ? 0 : i+1;
    return y;
  }

  process(left:Float32Array|undefined,right:Float32Array|undefined,outL:Float32Array,outR:Float32Array) {
    const {size,ring,read}=this;
    for (let n=0;n<outL.length;n++) {
      const a=this.diffuse(0,left?.[n] ?? 0), b=this.diffuse(1,right?.[n] ?? 0);
      let l=0,r=0,total=0;
      for(let i=0;i<8;i++) {
        const d=this.wanted[i]-this.delay[i];
        if (d) this.delay[i]+=Math.abs(d)<.00001 ? d : d*this.smooth*.35;
        const whole=Math.floor(this.delay[i]), fraction=this.delay[i]-whole;
        let p=this.position-whole;
        if (p<0) p+=size;
        const j=i*size+p;
        const x=ring[j]+fraction*(ring[p===0?j+size-1:j-1]-ring[j]);
        const v=x*this.trim[i];
        l+=i&2 ? -v : v;
        r+=i&4 ? -v : v;
        this.memory[i]+=(x-this.memory[i])*this.filter;
        read[i]=(x+(this.memory[i]-x)*this.damping[i])*this.feedback[i];
        total+=read[i];
      }
      // Orthogonal Householder matrix (2/N)*sum(v) - v[i]. Every circulation
      // loses energy and the frequency-dependent loss is bounded by unity.
      total*=.25;
      for(let i=0;i<8;i++) {
        const inject=i&1 ? b : a;
        ring[i*size+this.position]=(i===0||i===5||i===7?-inject:inject)+total-read[i];
      }
      if (++this.position===size) this.position=0;
      this.level+=(this.target-this.level)*this.smooth;
      const mid=.5*(l+r), side=.5*(l-r)*this.width;
      outL[n]=(mid+side)*this.level;
      outR[n]=(mid-side)*this.level;
    }
  }
}

declare const sampleRate:number;
declare class AudioWorkletProcessor { readonly port:MessagePort }
declare function registerProcessor(name:string, processor:unknown):void;
if (typeof registerProcessor==='function') {
  class SpaceProcessor extends AudioWorkletProcessor {
    private dsp:RoomDSP;
    private closed=false;
    constructor(options:{processorOptions:RoomResponse}) {
      super();
      this.dsp=new RoomDSP(sampleRate,options.processorOptions);
      this.port.onmessage=({data}:MessageEvent<RoomResponse|null>)=>{
        if (data) this.dsp.update(data);
        else this.closed=true;
      };
    }
    process(inputs:Float32Array[][],outputs:Float32Array[][]) {
      if (this.closed) return false;
      this.dsp.process(inputs[0][0],inputs[0][1]??inputs[0][0],outputs[0][0],outputs[0][1]);
      return true;
    }
  }
  registerProcessor('schreger-space',SpaceProcessor);
}
