import { bandPower } from './inspection-analysis';
import { spectrumFrames } from './spectrum';
import { fineEdges, phaseEdges, type PhaseClip } from './rc37-phase';

// A hard cut through a loud low-frequency signal leaks energy into higher
// bands. Keep the reading, but flag weak evidence as in Signal inspection.
function reliable(slice:PhaseClip,high:number) {
  const edge=(x:Float32Array)=>x[0]**2+x[x.length-1]**2;
  const power=(edge(slice.left)+edge(slice.right))/2;
  const cot=(hz:number)=>1/Math.tan(Math.PI*hz/slice.rate);
  return high>0&&slice.rate>=40000&&high>=10*power*(cot(5000)-cot(20000))/(2*Math.PI*slice.left.length);
}

// A local maximum gives a frequency estimate, not the identity of a mode.
// Reject flat spectra, weak peaks and maxima at an edge of the search band.
function upperPeak(power:Float64Array,step:number,mid:number,total:number) {
  const first=Math.ceil(2000/step),last=Math.floor(5000/step);
  if(!(mid>total*1e-5)||last>=power.length)return;
  let k=first;
  for(let i=first+1;i<=last;i++)if(power[i]>power[k])k=i;
  if(k===first||k===last||power[k]<4*mid/(last-first+1))return;
  // Interpolate the top three log powers. Precision is limited by the
  // original Hann window, independent of the amount of zero padding.
  const a=Math.log(Math.max(Number.MIN_VALUE,power[k-1]));
  const b=Math.log(power[k]);
  const c=Math.log(Math.max(Number.MIN_VALUE,power[k+1]));
  if(b<=a||b<=c)return;
  return step*(k+.5*(a-c)/(a-2*b+c));
}

// Use the same stereo windows, padding and fractional band integration
// as inspection. All powers below are linear, before level normalization.
export function measurePhase(clip:PhaseClip,pitchHz?:number) {
  const {rate,left,right}=clip;
  if(!Number.isFinite(rate)||rate<8000||rate>192000||left.length!==right.length||!left.length)
    throw Error('Invalid phase meter input.');
  const {power,step,frameMs}=spectrumFrames(left,right,rate);
  const upper=Math.min(rate/2,20000);
  const powers=phaseEdges.slice(1).map((edge,i)=>bandPower(power,step,phaseEdges[i],edge));
  const finePowers=fineEdges.slice(1).map((edge,i)=>bandPower(power,step,fineEdges[i],edge));
  const total=powers.reduce((a,b)=>a+b,0);
  const peakHz=upper>=5000&&frameMs>=40?upperPeak(power,step,powers[5],total):undefined;
  let weighted=0,cumulative=0,rolloffHz=0;
  for(let i=1;i<power.length;i++) {
    const low=Math.max((i-.5)*step,20),high=Math.min((i+.5)*step,upper);
    if(high<=low)continue;
    const value=(high-low)/step*power[i];
    weighted+=i*step*value;
    if(!rolloffHz&&value>0&&cumulative+value>=.95*total)
      rolloffHz=low+(high-low)*Math.max(0,.95*total-cumulative)/value;
    cumulative+=value;
  }
  const pitch=pitchHz&&pitchHz>=20&&pitchHz<upper&&pitchHz*frameMs>=4000?pitchHz:0;
  let harmonics:number[]|undefined,offGridPower:number|undefined;
  if(pitch) {
    harmonics=[];
    let onGrid=0;
    for(let n=1;n*pitch<=upper;n++) {
      const centre=n*pitch;
      const radius=Math.min(.32*pitch,Math.max(1.5*step,.12*pitch,.002*centre));
      const value=bandPower(power,step,Math.max(20,centre-radius),Math.min(upper,centre+radius));
      onGrid+=value;
      if(n<=160)harmonics.push(value);
    }
    // A shifted string mode also lands outside the ideal harmonic grid.
    // Residual power cannot by itself identify a mechanical or noise source.
    offGridPower=Math.max(0,total-onGrid);
  }
  const highReliable=reliable(clip,powers[6]+powers[7]+powers[8]);
  // Use the same midway boundaries as the inspection tool. Neither a
  // stronger fundamental nor the neighbouring third partial owns this band.
  const h2Power=pitch&&2.5*pitch<=upper?bandPower(power,step,1.5*pitch,2.5*pitch):undefined;
  return {powers,finePowers,peakHz,h2Power,centroidHz:total?weighted/total:0,rolloffHz,highReliable,harmonics,offGridPower,noisePower:offGridPower};
}
