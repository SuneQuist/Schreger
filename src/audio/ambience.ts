import { usesSpace, type RecordingSpace } from '../core/space';

type Background = NonNullable<RecordingSpace['ambience']>;
export const backgrounds: {id:Background['kind'];label:string}[] = [
  {id:'tone',label:'Room tone'}, {id:'ac',label:'Ventilation'}, {id:'crowd',label:'Audience rustle'},
  {id:'wind',label:'Wind'}, {id:'traffic',label:'Distant traffic'}, {id:'rain',label:'Rain'},
  {id:'hum',label:'Electrical hum'}, {id:'birds',label:'Bird calls'}, {id:'stage',label:'Stage movement'}
];

// A low-level, seeded stereo bed independent of the impulse response. Keep
// it short and band limited. Fade the preroll into the end for a seamless loop.
export function texture(kind:Background['kind'], seed:number, channel:number, out:Float32Array, rate:number) {
  let rng=(seed ^ Math.imul(channel+1, 0x9e3779b9)) || 1;
  function noise(){
    rng^=rng<<13; rng^=rng>>>17; rng^=rng<<5;
    return rng/2147483648;
  }
  let bass=0, mid=0, high=0, hit=0, phase=0, drift=0;
  let length=0, age=0, freq=0;
  const overlap=Math.floor(rate*.18);
  const twoPi=Math.PI*2;
  for(let i=-overlap;i<out.length;i++){
    const t=i/rate, n=noise();
    bass+=.019*(n-bass);
    mid+=.137*(n-mid);
    high+=.54*(n-high);
    drift+=.0002*(n-drift);
    if(age>=length && noise()>.99991){
      length=rate*(.13+.075*noise());
      age=0;
      freq=kind==='birds'?2300+600*noise():118+45*noise();
    }
    const f=age<length?age/length:1;
    const pulse=f<1?Math.sin(Math.PI*f)**2:0;
    age++;
    let sample=0;
    switch(kind){
      case 'tone':sample=.8*bass+.16*mid+.06*high;break;
      case 'ac':sample=bass+.14*mid+.04*Math.sin(twoPi*94*t);break;
      case 'crowd':sample=(.54*mid-.45*bass)*(.7+.24*Math.sin(t*2.7+channel)+.42*pulse);break;
      case 'wind':sample=bass*(1.1+.6*Math.sin(t*1.7)+15*drift);break;
      case 'traffic':sample=(bass+.16*mid)*(.6+.65*(1+Math.sin(t*1.09+channel*.4)));break;
      case 'rain':
        if(n>.997) hit=.5;
        hit*=.989;
        sample=(high-.6*mid)*(.23+hit);
        break;
      case 'hum':sample=.12*Math.sin(twoPi*50*t)+.06*Math.sin(twoPi*100*t)+.02*mid;break;
      case 'birds':
        phase+=twoPi*freq*(1+.27*Math.sin(f*5.7))/rate;
        sample=.03*mid+.33*pulse*Math.sin(phase);
        break;
      case 'stage':sample=.1*bass+pulse*(.46*mid+1.1*bass+.11*Math.sin(twoPi*freq*t));break;
    }
    if(i<0) out[out.length+i]=sample;
    else if(i>=out.length-overlap){
      const blend=(out.length-i)/overlap;
      out[i]=sample*blend+out[i]*(1-blend);
    } else out[i]=sample;
  }
}

export class AmbienceLayer {
  private channel?:{source:AudioBufferSourceNode; gain:GainNode; kind:Background['kind']};
  private end:GainNode;
  private amount=0;
  constructor(private output:AudioNode,private seed:number,private start:number,
    private offset:number, seconds:number,private volume:number){
    this.end=output.context.createGain();
    this.end.connect(output);
    if(Number.isFinite(seconds)){
      const until=start+seconds;
      this.end.gain.setValueAtTime(1,Math.max(start,until-.45));
      this.end.gain.linearRampToValueAtTime(0,until);
    }
  }
  update(space?:RecordingSpace){
    const value=usesSpace(space)?space.ambience:undefined;
    this.amount=(value?.level ?? 0)/100;
    const ctx=this.output.context, time=Math.max(ctx.currentTime,this.start);
    if(this.channel && (!this.amount || this.channel.kind!==value?.kind)){
      const {gain,source}=this.channel;
      gain.gain.setTargetAtTime(0,time,.012);
      source.stop(time+.08);
      source.onended=()=>{source.disconnect();gain.disconnect()};
      this.channel=undefined;
    }
    if(!value || !this.amount) return;
    if(!this.channel){
      const source=ctx.createBufferSource(), gain=ctx.createGain();
      const rate=22050;
      const buffer=ctx.createBuffer(2,rate*9,rate);
      for(let c=0;c<2;c++) texture(value.kind,this.seed,c,buffer.getChannelData(c),rate);
      source.buffer=buffer;
      source.loop=true;
      gain.gain.value=0;
      source.connect(gain).connect(this.end);
      source.start(time,(this.offset+time-this.start)%buffer.duration);
      this.channel={source,gain,kind:value.kind};
    }
    this.level(this.volume);
  }
  level(value:number){
    this.volume=value;
    this.channel?.gain.gain.setTargetAtTime(.043*this.amount*this.amount*value/100,
      Math.max(this.start,this.output.context.currentTime),.018);
  }
  close(){
    this.channel?.source.stop();
    this.channel?.source.disconnect();
    this.channel?.gain.disconnect();
    this.end.disconnect();
  }
}
