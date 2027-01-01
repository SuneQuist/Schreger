class CompatProbe extends AudioWorkletProcessor {
  age=0;
  process(_inputs, outputs){
    for(let i=0;i<outputs[0][0].length;i++,this.age++){
      const t=this.age/sampleRate;
      const sample=t<1 ? .15*Math.sin(2*Math.PI*440*t)*Math.min(1,t/.01,(1-t)/.03):0;
      for(const channel of outputs[0])channel[i]=sample;
    }
    return this.age<sampleRate*1.1;
  }
}
registerProcessor('schreger-compat-probe',CompatProbe);
