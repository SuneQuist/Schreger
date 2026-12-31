// Adapted from the supplied Experiment W. All search runs on completed
// sample-aligned offline probes. Nothing here runs on the render thread.
type Stereo={left:Float32Array;right:Float32Array;rate:number};
const db=(p:number)=>10*Math.log10(Math.max(1e-14,p));
const seconds=(x:Stereo,time:number)=>Math.round(x.rate*time);
export const offsets=[0,25,50,75,100,125,150,175,200] as const;
export type Cost={offset:number;cross:number;delta:number;peak:number;tail:number;floor:number;cost:number};
export function supportScores(sample:Stereo,model:Stereo,start:number,duration:number,actual?:Stereo) {
  const rate=sample.rate;
  const at=seconds(sample,start),gate=seconds(sample,duration),end=at+gate+seconds(sample,.2);
  if(!Number.isInteger(rate)||rate<8000||rate>192000||!(at>=0 && duration>=.8&&duration<=3)||
    [sample,model,...(actual?[actual]:[])].some(x=>x.rate!==rate||Math.min(x.left.length,x.right.length)<end))return;
  function range(a:number,b:number,d:number){
    let dry=0,wet=0,sum=0;
    for(let i=at+a;i<at+b;i++) {
      const l=sample.left[i],r=sample.right[i],u=model.left[i-d],v=model.right[i-d];
      const x=actual?actual.left[i]:l+u,y=actual?actual.right[i]:r+v;
      dry+=l*l+r*r; wet+=u*u+v*v;sum+=x*x+y*y;
    }
    const n=2*(b-a);
    return {delta:db(sum/n)-db(dry/n),cross:db(sum/n)-db((dry+wet)/n),power:db(dry/n)};
  }
  const scores:Cost[]=[];
  // Avoid the crossfade even for an 800 ms gate. Extrapolating the body
  // grid into the release would prefer a large shift on a fading sample.
  const count=Math.min(7,Math.floor((duration+1e-7)*10)-2);
  for(const offset of actual?[0]:offsets){
    const shift=Math.round(offset*rate/48000);
    let cross=0,delta=0,peak=0,floor=0;
    for(let i=1;i<=count;i++){
      const v=range(Math.round(i*rate/10),Math.round((i+1)*rate/10),shift);
      cross+=Math.abs(v.cross)/count;
      delta+=Math.abs(v.delta)/count;
      peak=Math.max(peak,Math.abs(v.delta));
      floor=Math.min(floor,v.power);
    }
    const tail=range(gate,gate+seconds(sample,.2),shift);
    const cost=(cross+delta)/2+peak/4;
    floor=Math.min(floor,tail.power);
    if(floor < -85 || !Number.isFinite(cost+floor+tail.delta))return;
    scores.push({offset,cross,delta,peak,tail:Math.abs(tail.delta),floor,cost});
  }
  return scores;
}
export function supported(x:Cost,a:Cost) {
  return x.tail<=Math.max(1,a.tail)&&x.peak<=a.peak+.001&&x.cross<=a.cross+.001;
}
export function pickOffset(rows:Cost[][]) {
  if(!rows.length||rows.some(r=>r.length!==offsets.length))return 0;
  const [a,...others]=rows[0];
  let best=a;
  for(const x of others){
    if(x.offset>100||!supported(x,a)||x.cost>=best.cost||a.cost-x.cost<.25)continue;
    // The target must benefit. Repeated and neighbouring same-zone
    // attacks must corroborate it without sacrificing a weaker note.
    if(!rows.slice(1).every(row=>{
      const y=row.find(v=>v.offset===x.offset);
      return y&&y.cost<=row[0].cost+.02&&y.cross<=row[0].cross+.02&&y.peak<=row[0].peak+.1;
    }))continue;
    best=x;
  }
  return best.offset;
}
export function verifySupport(sample:Stereo,plain:Stereo,proposed:Stereo,start:number,duration:number){
  const at=seconds(plain,start),gate=seconds(plain,duration),limit=at+gate+seconds(plain,.2);
  if([sample,proposed,plain].some(x=>x.rate!==plain.rate||x.left.length!==plain.left.length||
    x.right.length!==plain.left.length||x.left.length<limit))return;
  // Recover the shaped layer on the real phrase. Require stable protected
  // samples, a measurable benefit and a clean return through the key lift.
  const layer=(x:Stereo)=>({rate:x.rate,left:x.left.map((v,i)=>v-sample.left[i]),right:x.right.map((v,i)=>v-sample.right[i])});
  const before=supportScores(sample,layer(plain),start,duration,plain)?.[0];
  const after=supportScores(sample,layer(proposed),start,duration,proposed)?.[0];
  if(!before||!after||before.cost-after.cost<.20||after.peak>before.peak+.01||
    after.cross>=before.cross-.025||after.tail>before.tail+.01)return;
  const stop=at+gate-seconds(plain,.02),attack=at+seconds(plain,.04);
  for(let i=0;i<plain.left.length;i++){
    if(i<attack||i>=stop){
      if(plain.left[i]!==proposed.left[i]||plain.right[i]!==proposed.right[i])return;
    }else if(!(Math.max(Math.abs(proposed.left[i]),Math.abs(proposed.right[i]))<.98))return;
  }
  return {before,after};
}
