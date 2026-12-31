import { adjustField, type MatchField } from './match-fields';
import { compareWave } from './match-wave';
import { PartialPath } from './partial-path';
import type { Clip, Colour } from './reference';

type Pair={target:Clip;played:Clip;key:number;delay:number};
type Axis={field:MatchField;key:string;h:number;step:number;scale:number};
const pathKey=/^contour\.((arc|turn)(Start|Body|End)([1-6]))$/;

// A second pass on an already rotated partial must predict the change of
// the existing path, not a second copy of the path in series. Estimate its
// input from this take only. Run the exact causal path on the estimate,
// gently subtract the error and stop once its residual falls below -40 dB.
// This runs only during fitting, never inside the audio processor.
function pathInput(y:Float32Array,start:number,end:number,rate:number,root:number,
  current:Colour,signal:AbortSignal){
  let energy=0;
  for(let i=start;i<end;i++)energy+=y[i]*y[i];
  if(!(energy>1e-10))return y;
  const dry=y.slice(0,end);
  let error=Infinity;
  for(let pass=0;pass<12;pass++){
    signal.throwIfAborted();
    const voice=PartialPath.create(rate,root,current);
    if(!voice)return y;
    let loss=0,power=0;
    for(let i=start;i<end;i++){
      const difference=y[i]-voice.process(dry[i],i-start);
      loss+=difference**2;
      dry[i]+=.65*difference;
      power+=dry[i]**2;
    }
    // A dense or near-cancelling path may have no stable estimate.
    // Avoid fitting a large hidden signal or amplifying numerical noise.
    if(!(power<4*energy&&loss<error))return y;
    error=loss;
    if(loss<1e-4*energy)break;
  }
  return error<.01*energy?dry:y;
}

// First pass uses the knots after 35 ms. The optional refinement
// also fits the earlier knot, whose weight rises from zero after 10 ms. Use each take's whole-note alignment for every column.
// This is a local model of the rendered stereo mix, so any proposal still
// needs a native audition with the original attack and threshold guards.
export function sustainFit(pairs:Pair[],fields:MatchField[],signal:AbortSignal,settings:Colour={},refine=false,refit=false):Colour{
  signal.throwIfAborted();
  const current={...settings};
  const axes:Axis[]=[];
  for(const field of fields){
    if(!field.id.startsWith('contour.'))continue;
    current[field.id.slice(8)]=field.value;
    const match=pathKey.exec(field.id);
    if(!match||(!refine&&match[3]==='Start'))continue;
    const turn=match[2]==='turn',step=turn?2:.2;
    axes.push({field,key:match[1],h:Number(match[4]),step:field.value+step>field.max?-step:step,scale:turn?90:6});
  }
  const n=axes.length;
  if(!n)return {};
  const gram=axes.map(()=>new Float64Array(n)),rhs=new Float64Array(n);
  let jobs=0;
  for(const {target,played,key,delay} of pairs){
    signal.throwIfAborted();
    const rate=played.rate,root=440*2**((key-69)/12);
    if(rate!==target.rate||!Number.isFinite(root)||root<=0||!Number.isFinite(delay))continue;
    const start=Math.max(0,Math.round(delay)),end=Math.min(played.left.length,start+Math.ceil(.3*rate));
    if(end-start<.09*rate||target.left.length<.09*rate)continue;
    const wave=compareWave(target,played);
    if(wave.correlation<.1||wave.correlation>=.99999)continue;
    const lag=Math.round(wave.lagMs*rate/1000);
    const stride=Math.max(1,Math.floor(rate/12000)),size=Math.ceil((end-start)/stride);
    let xx=0,yy=0;
    for(const side of ['left','right'] as const){
      const x=target[side],y=played[side];
      for(let i=0;i<end;i++){
        xx+=(x[i-lag]??0)**2;
        yy+=y[i]*y[i];
      }
    }
    if(!(xx>1e-10&&yy>1e-10))continue;
    const gain=Math.sqrt(yy/xx),weight=stride/yy;
    // Isolate each partial before differencing. This keeps the derivative
    // cost linear in the number of open controls, even on a dense path.
    const paths=Array.from({length:6},(_,j)=>{
      const s:Colour={};
      for(const id of ['turnStart','turnBody','turnEnd','arcStart','arcBody','arcEnd'])
        s[id+(j+1)]=current[id+(j+1)]??0;
      return s;
    });
    for(const side of ['left','right'] as const){
      const x=target[side],y=played[side];
      const residual=new Float64Array(size);
      for(let i=start,j=0;i<end;i+=stride,j++)residual[j]=(x[i-lag]??0)*gain-y[i];
      const dry=refit?pathInput(y,start,end,rate,root,current,signal):y;
      function path(s:Colour){
        const voice=PartialPath.create(rate,root,s);
        const row=new Float64Array(size);
        if(voice)for(let i=start,j=0;i<end;i++){
          const delta=voice.process(dry[i],i-start)-dry[i];
          if((i-start)%stride===0)row[j++]=delta;
        }
        return row;
      }
      const base=paths.map(path);
      const columns=axes.map(a=>{
        signal.throwIfAborted();
        const s=paths[a.h-1],values=path({...s,[a.key]:s[a.key]+a.step});
        for(let i=0;i<size;i++)values[i]=(values[i]-base[a.h-1][i])*a.scale/a.step;
        return values;
      });
      const dot=(a:Float64Array,b:Float64Array)=>{
        let r=0;
        for(let i=0;i<size;i++)r+=a[i]*b[i];
        return weight*r;
      };
      for(let i=0;i<n;i++){
        rhs[i]+=dot(columns[i],residual);
        for(let j=0;j<=i;j++)gram[i][j]+=dot(columns[i],columns[j]);
      }
    }
    jobs++;
  }
  if(!jobs)return {};
  // A ridge prior bounds the influence of nearly silent or overlapping
  // partials. The symmetric matrix is positive definite after this step.
  for(let i=0;i<n;i++){
    gram[i][i]+=.0008*jobs;
    for(let j=0;j<i;j++)gram[j][i]=gram[i][j];
  }
  const original=rhs.slice();
  for(let i=0;i<n;i++)for(let j=i+1;j<n;j++){
    const f=gram[j][i]/gram[i][i];
    for(let k=i+1;k<n;k++)gram[j][k]-=f*gram[i][k];
    rhs[j]-=f*rhs[i];
  }
  const move:Colour={};
  let improvement=0;
  for(let i=n-1;i>=0;i--){
    for(let j=i+1;j<n;j++)rhs[i]-=gram[i][j]*rhs[j];
    rhs[i]/=gram[i][i];
    const {field,key,scale}=axes[i];
    const step=Math.max(-1,Math.min(1,rhs[i]))*scale;
    const d=adjustField(field,field.value,step/(field.max-field.min))-field.value;
    if(d){move[key]=d;improvement+=original[i]*d/scale;}
  }
  return improvement>.001*jobs?move:{};
}
