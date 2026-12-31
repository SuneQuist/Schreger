// Estimate playable contour settings from the response of the same causal
// partial filters used in playback. The post-mix approximation only proposes
// controls. Every result still has to pass a complete native Deep render.
import { ContourVoice } from './contour-voice';
import { partials } from '../core/contour';
import type { Clip, Colour } from './reference';

type Pair={target:Clip;played:Clip;key:number; synchronous?:boolean};
type Basis={x:Float64Array;y:Float64Array};
const wrap=(angle:number)=>angle-360*Math.round(angle/360);
const cap=(value:number,limit:number)=>Math.max(-limit,Math.min(value,limit));

// Find the best positive alignment for proposals. Keep the actual signed
// stereo meter (strongest absolute peak) untouched for trial verification.
function align({target:a,played:b,key,synchronous}:Pair){
  const hz=440*2**((key-69)/12);
  const duration=Math.min(.32,a.left.length/a.rate,b.left.length/b.rate);
  if(duration<.06||duration*hz<4)return;
  const n=Math.floor(duration*b.rate),limit=Math.floor(b.rate*Math.min(.008,.1*duration));
  const target=new Float64Array(2*n),played=new Float64Array(2*n);
  let aa=0,bb=0;
  for(let i=0;i<n;i++){
    const t=i*a.rate/b.rate,j=Math.floor(t);
    for(const side of [0,1]){
      const channel=side?a.right:a.left;
      const x=channel[j]+(t-j)*((channel[j+1]??channel[j])-channel[j]);
      const y=side?b.right[i]:b.left[i];
      target[2*i+side]=x;played[2*i+side]=y;
      aa+=x*x;bb+=y*y;
    }
  }
  if(!(aa>1e-10&&bb>1e-10))return;
  let lag=0,best=-Infinity;
  const stride=Math.max(1,Math.floor(b.rate/12000));
  const check=(l:number,step:number)=>{
    let dot=0;
    for(let i=Math.max(0,l);i<Math.min(n,n+l);i+=step){
      dot+=played[2*i]*target[2*(i-l)]+played[2*i+1]*target[2*(i-l)+1];
    }
    if(dot>best){best=dot;lag=l;}
  };
  for(let l=-limit;l<=limit;l+=stride)check(l,stride);
  const center=lag;best=-Infinity;
  for(let l=Math.max(-limit,center-stride);l<=Math.min(limit,center+stride);l++)check(l,1);
  if(synchronous)lag=0;
  const gain=1/Math.sqrt(aa),normal=1/Math.sqrt(bb);
  for(let i=0;i<2*n;i++)played[i]*=normal;
  const residual=new Float64Array(2*n);
  for(let i=0;i<2*n;i++)residual[i]=gain*(target[i-2*lag]??0)-played[i];
  return {residual,played,rate:b.rate,hz,key};
}

function basis(played:Float64Array,rate:number,key:number,h:number):Basis{
  const x=new Float64Array(played.length),y=new Float64Array(played.length);
  for(let ch=0;ch<2;ch++){
    // The changes for 180° and 90° recover the in-phase and quadrature
    // contributions without duplicating any filter coefficients.
    const flip=new ContourVoice(rate,key,{['phase'+h]:180});
    const turn=new ContourVoice(rate,key,{['phase'+h]:90});
    for(let i=ch;i<played.length;i+=2){
      const v=played[i];
      x[i]=(v-flip.process(v))*.5;
      y[i]=turn.process(v)-v+x[i];
    }
  }
  return {x,y};
}

// Regularized least squares for the complex gain of each coherent partial.
// Both channels and all training gestures share a single response. A second
// pair of coefficients follows the existing 70 ms settling curve.
export function presetPhasePlans(pairs:Pair[],open:Set<string>):Colour[]{
  const ids=partials.filter(h=>['phase','settle','gain','tail'].some(k=>open.has('contour.'+k+h)));
  if(!ids.length)return [];
  const columns=ids.length*4;
  const gram=Array.from({length:columns},()=>new Float64Array(columns));
  const rhs=new Float64Array(columns);
  let used=0;
  for(const pair of pairs){
    const row=align(pair);
    if(!row)continue;
    const {played,residual,rate,hz,key}=row;
    const bands=ids.map(h=>h*hz<.46*Math.min(rate,pair.target.rate)?basis(played,rate,key,h):undefined);
    const v=new Float64Array(columns);
    for(let i=0;i<played.length;i++){
      const time=(i>>1)/(.07*rate),late=time*time/(1+time*time);
      for(let j=0;j<bands.length;j++){
        const b=bands[j];if(!b)continue;
        v[j*4]=b.x[i];v[j*4+1]=b.y[i];
        v[j*4+2]=b.x[i]*late;v[j*4+3]=b.y[i]*late;
      }
      for(let j=0;j<columns;j++){
        const g=gram[j],w=v[j];
        rhs[j]+=w*residual[i];
        for(let k=0;k<=j;k++)g[k]+=w*v[k];
      }
    }
    used++;
  }
  if(!used)return [];
  for(let i=0;i<columns;i++){
    for(let j=0;j<i;j++)gram[j][i]=gram[i][j];
    gram[i][i]+=used*(i%4<2 ? .0015 : .0035);
  }
  // Symmetric positive definite after the identity prior above.
  for(let i=0;i<columns;i++){
    const pivot=gram[i][i];
    for(let j=i+1;j<columns;j++){
      const f=gram[j][i]/pivot;
      rhs[j]-=f*rhs[i];
      for(let k=i+1;k<columns;k++)gram[j][k]-=f*gram[i][k];
    }
  }
  for(let i=columns-1;i>=0;i--){
    for(let j=i+1;j<columns;j++)rhs[i]-=gram[i][j]*rhs[j];
    rhs[i]/=gram[i][i];
  }
  const motion:Colour={},level:Colour={},steady:Colour={};
  ids.forEach((h,i)=>{
    const [dx,dy,tx,ty]=rhs.subarray(i*4,i*4+4);
    const polar=(t:number)=>{
      const x=1+dx+t*tx,y=dy+t*ty;
      return {angle:Math.atan2(y,x)*180/Math.PI,db:20*Math.log10(Math.max(.25,Math.hypot(x,y)))};
    };
    const start=polar(.1),end=polar(.9),body=polar(.55);
    motion['phase'+h]=start.angle;
    motion['settle'+h]=cap(wrap(end.angle-start.angle),110);
    level['gain'+h]=cap(start.db,9);
    level['tail'+h]=cap(end.db-start.db,8);
    steady['phase'+h]=body.angle;
    steady['gain'+h]=cap(body.db,9);
  });
  const joint={...motion,...level};
  const scale=(m:Colour,x:number)=>Object.fromEntries(Object.entries(m).map(([k,v])=>[k,x*v]));
  return [joint,steady,scale(joint,.6),motion,scale(motion,.5),level,scale(joint,1.22),
    Object.fromEntries(Object.entries(joint).filter(([id])=>/[123]$/.test(id)))];
}
