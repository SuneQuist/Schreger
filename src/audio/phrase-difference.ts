import type { Comparison } from './phrase-comparison';

// The waveforms display both ears together. Take the peak on either side of
// each stereo frame rather than cancelling out-of-phase samples by summing.
// Compare the signals after applying the player's two full-phrase gains.
export function phraseDifference(pair:Comparison){
  const [a,b]=pair.takes,[ga,gb]=pair.gains,n=a.left.length;
  if(!n||!(a.rate>0)||a.rate!==b.rate||[a.right,b.left,b.right].some(x=>x.length!==n)||
    !(ga>0&&gb>0&&Number.isFinite(ga+gb)))throw Error('Both takes need the same playback clock and valid levels.');
  const size=Math.min(n,256), peaks=[new Float64Array(size),new Float64Array(size),new Float64Array(size)];
  const step=Math.max(1,Math.round(a.rate*.1));
  let energy=0,delta=0,block=0,best=0,from=0,to=0;
  for(let i=0;i<n;i++){
    const col=Math.floor(i*size/n);
    const l=a.left[i]*ga,r=a.right[i]*ga,x=b.left[i]*gb,y=b.right[i]*gb;
    const dl=x-l,dr=y-r;
    peaks[0][col]=Math.max(peaks[0][col],Math.abs(l),Math.abs(r));
    peaks[1][col]=Math.max(peaks[1][col],Math.abs(x),Math.abs(y));
    peaks[2][col]=Math.max(peaks[2][col],Math.abs(dl),Math.abs(dr));
    energy+=l*l+r*r;
    block+=dl*dl+dr*dr;
    if((i+1)%step===0||i+1===n){
      if(block>best){best=block;from=Math.floor(i/step)*step;to=i+1;}
      delta+=block;
      block=0;
    }
  }
  if(!(energy>0&&Number.isFinite(energy+delta)))throw Error('No usable sound in this phrase.');
  // A uniform level change can disappear after matching. Do not amplify
  // floating-point residue or invent a region of interest for equal takes.
  const equal=delta<=energy*1e-20;
  const scale=Math.max(...peaks[0],...peaks[1],...peaks[2]);
  const zoom=equal ? 1 : Math.min(256,2**Math.floor(Math.log2(scale/Math.max(...peaks[2]))));
  const rows=peaks.map((v,row)=>Array.from(v,(peak,i)=>{
    const y=row===2&&equal?0:peak/scale*(row===2?zoom:1)*18;
    return 'M'+(i+.5)+' '+(18-y).toFixed(3)+'V'+(18+y).toFixed(3);
  }).join(''));
  return {rows,size,zoom,duration:n/a.rate,identical:pair.identical,
    change:equal?undefined:{db:10*Math.log10(delta/energy),from:from/a.rate,to:to/a.rate}};
}
