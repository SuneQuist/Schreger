// The same voice controls apply to sampled, modelled and blended instruments.
// Store only changed settings and note offsets, independent of model family.
export type Contour = Record<string,number>;
function knob(key:string,label:string,min:number,max:number,initial:number,unit:string,help:string,group='Brightness',step=1) {
  return {key,label,min,max,initial,unit,help,group,step};
}
export const partials = [1,2,3,4,5,6,7,8];
export const contourKnobs = [
  knob('strike','Attack treble',-15,15,0,'dB','Treble on the first instant of each note. Fades at the attack decay rate.'),
  knob('ring','Ring treble',-18,18,0,'dB','Brightness above about 2 kHz after the initial strike.'),
  knob('air','Ring air',-20,20,0,'dB','Extra shimmer above 4 kHz as the note rings.'),
  knob('transition','Ring onset',2,160,29,'ms','Time for the sustained brightness and partial changes to emerge.'),
  knob('fast','Attack decay',2,150,22,'ms','How quickly the initial brightness fades.'),
  knob('slow','Ring decay',25,2400,480,'ms','How long the second stage of brightness lingers.'),
  knob('transfer','Energy transfer',0,100,0,'%','Move some energy from the fundamental to the second harmonic as the note settles.','Partials'),
  ...partials.flatMap(h=>{
    const name=h===1?'fundamental':'harmonic '+h;
    return [
      knob('phase'+h,'H'+h+' phase',-180,180,0,'°','Rotate the '+name+' relative to the other harmonics. The note stays on the same tick.','Motion'),
      knob('settle'+h,'H'+h+' phase drift',-120,120,0,'°','Extra phase rotation of the '+name+' as it settles. The rotation slows down over time.','Motion'),
      knob('tail'+h,'H'+h+' tail',-12,12,0,'dB','Additional level change of the '+name+' after the attack. Negative values damp its tail.','Motion',.1),
      knob('gain'+h,'H'+h+' gain',-12,12,0,'dB','Level of the '+name+' from the start of the note.','Partials'),
      knob('bloom'+h,'H'+h+' drift',-18,18,0,'dB','Additional gain or damping of the '+name+' as the note settles.','Partials'),
      knob('tune'+h,'H'+h+' tuning',-12,12,0,'ct','Detune only the '+name+' in cents. The MIDI pitch stays unchanged.','Partials',.1)
    ];
  })
];
export type ContourKnob = typeof contourKnobs[number];
export function readContour(raw:unknown, offsets=false):Contour|undefined {
  if (!raw || typeof raw!=='object' || Array.isArray(raw)) throw Error('Invalid harmonic settings.');
  const result:Contour={};
  for (const {key,initial,min,max} of contourKnobs) {
    if (!Object.hasOwn(raw,key)) continue;
    const value=(raw as Contour)[key];
    if (!Number.isFinite(value) || value<(offsets?min-max:min) || value>(offsets?max-min:max))
      throw Error('Invalid harmonic setting for '+key+'.');
    if (value!==(offsets?0:initial)) result[key]=value;
  }
  return Object.keys(result).length ? result : undefined;
}
export function contourValue(k:ContourKnob,settings?:Contour,delta?:Contour) {
  return Math.min(k.max,Math.max(k.min,(settings?.[k.key]??k.initial)+(delta?.[k.key]??0)));
}
export function resolvedContour(settings?:Contour,delta?:Contour):Contour|undefined {
  if (!settings && !delta) return;
  const values:Contour={};
  let active=false;
  for (const k of contourKnobs) {
    const value=contourValue(k,settings,delta);
    if(value===k.initial) continue;
    values[k.key]=value;
    if (k.unit!=='ms') active=true;
  }
  return active?values:undefined;
}
export function setContour(settings:Contour|undefined,k:ContourKnob,value:number,base?:number):Contour|undefined {
  const values={...settings};
  const v=Number((Math.max(k.min,Math.min(k.max,value))-(base??0)).toFixed(6));
  if(v===(base===undefined?k.initial:0)) delete values[k.key];
  else values[k.key]=v;
  return Object.keys(values).length?values:undefined;
}
