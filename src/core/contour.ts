// The same voice controls apply to sampled, modelled and blended instruments.
// Store only changed settings and note offsets, independent of model family.
export type Contour = Record<string,number>;
function knob(key:string,label:string,min:number,max:number,initial:number,unit:string,help:string,group='Brightness',step=1) {
  return {key,label,min,max,initial,unit,help,group,step};
}
export const contactRatios=[0,1/128,1/64,1/32,1/16,1/8,1/4,3/8,1/2];
export const partials = [1,2,3,4,5,6,7,8];
export const trebleBands=[
  {id:'presence',hz:4000,q:5,label:'4 kHz'},
  {id:'brilliance',hz:6300,q:3.5,label:'6.3 kHz'},
  {id:'sheen',hz:8000,q:3.4,label:'8 kHz'},
  {id:'airBand',hz:12500,q:1.9,label:'12.5 kHz'}
] as const;
export const contourKnobs = [
  knob('strike','Attack treble',-15,15,0,'dB','Treble on the first instant of each note. Fades at the attack decay rate.'),
  knob('ring','Ring treble',-18,18,0,'dB','Brightness above about 2 kHz after the initial strike.'),
  knob('air','Ring air',-20,20,0,'dB','Extra shimmer above 4 kHz as the note rings.'),
  knob('transition','Ring onset',2,160,29,'ms','Time for the sustained brightness and partial changes to emerge.'),
  knob('fast','Attack decay',2,150,22,'ms','How quickly the initial brightness fades.'),
  knob('slow','Ring decay',25,2400,480,'ms','How long the second stage of brightness lingers.'),
  knob('sampleAttack','SoundFont attack trim',-9,9,0,'dB','Level of the sampled attack during the first 40 ms.','Layers',.1),
  knob('sampleSustain','SoundFont sustain trim',-9,9,0,'dB','Level of the ringing sample after 80 ms.','Layers',.1),
  knob('sampleRise','Sample contact rise',0,18,0,'ms','Gradually couple the sample before its main attack. Zero bypasses the entire rise.','Layers',.05),
  knob('samplePress','Sample pressure time',0,10,0,'ms','Time spent in very light contact before the rise. The note stays on its tick.','Layers',.05),
  knob('sampleShoulder','Sample contact level',3,90,20,'%','Level reached at the end of the contact rise, before full release.','Layers',.5),
  knob('sampleOpen','Sample release rise',.5,8,2,'ms','Time from light contact to full strength. The sustain and note-off stay in place.','Layers',.1),
  knob('sampleLeak','Contact treble bleed',0,3.2,0,'%','Let a small amount of high-frequency string vibration through before the damped contact opens.','Layers',.1),
  knob('sampleGrip','Damped contact level',0,100,0,'%','Hold the muted string at a fraction of its contact level. Zero keeps the original unfiltered rise.','Layers',1),
  knob('sampleKnee','Contact release position',15,85,55,'%','Where the muted contact starts to clear, as a fraction of the contact rise.','Layers',1),
  knob('sampleSettle','Release damping',-12,0,0,'dB','Briefly damp the sampled string as contact opens. Requires a damped contact.','Layers',.1),
  knob('sampleSettleWidth','Damping duration',1,10,5,'ms','Length of the brief dip and return to full level after contact.','Layers',.1),
  knob('modelAttack','Model attack trim',-9,9,0,'dB','Level of the physical attack during the first 40 ms.','Layers',.1),
  knob('modelSustain','Model sustain trim',-9,9,0,'dB','Level of the ringing physical model after 80 ms.','Layers',.1),
  knob('h2Body','H2 body',-6,6,0,'dB','Level near twice the played pitch as the attack settles.','Body',.1),
  knob('h2Late','H2 late',-6,6,0,'dB','Level near the second harmonic after the handover.','Body',.1),
  knob('h2Time','H2 handover',60,480,160,'ms','Center of the crossfade from the body to the late second harmonic.','Body'),
  knob('impactTrim','Impact level',-9,6,0,'dB','Gain of the initial contact, fading back to unity by 13 ms.','Contact',.1),
  knob('impactAir','Impact air',-12,9,0,'dB','Upper treble of the first contact near 8.5 kHz.','Contact',.1),
  knob('attackPresence','Attack presence',-9,9,0,'dB','Upper midrange near 3.2 kHz during the developing attack, fading by 36 ms.','Contact',.1),
  knob('midFront','Mid timing',-6,6,0,'dB','Positive lifts the earlier part and softens the later part of the 40 ms attack near 3.2 kHz. Negative reverses the balance.','Development',.1),
  knob('airFront','Treble timing',-6,6,0,'dB','Redistribute the attack near 9 kHz. Positive brings the treble forward, negative emphasizes the later attack.','Development',.1),
  knob('contactShape','Contact blend',0,100,0,'%','At 0% use the original lead and timing. At 100% use a short pulse for Low attack lead and bring in Mid and Treble timing later. This has no effect with all three at zero.','Development'),
  knob('lowStart','Low attack lead',-1,1,0,'ms','Positive leads and negative lags. At higher Contact blend this scales the release pulse. Allow peak headroom. The note stays on its tick.','Phase timing',.01),
  knob('lowBody','Low body lead',-.6,.6,0,'ms','Rotate the low partials after 40 ms, with a gentler opposite swing before settling. Positive leads. Phase range narrows at higher pitches.','Phase timing',.01),
  knob('midPulse','Early mids',-9,9,0,'dB','Emphasize the first part of the midrange strike and reduce the later part.','Development',.1),
  knob('airPulse','Early treble',-9,9,0,'dB','Adjust the initial treble pulse independently of the mids.','Development',.1),
  knob('lowPulseTime','Low pulse timing',-1,1,0,'ms','Delay or advance low punch and transient phase. Also shifts the release when Contact blend and Low attack lead are active.','Phase timing',.01),
  ...['mid','air'].flatMap(id=>{
    const label=id==='mid'?'Mid':'Treble';
    const panel=label+' pulse';
    return [
      knob(id+'Onset',label+' onset',0,10,1.5,'ms','Time from the strike to the start of the pulse.',panel,.05),
      knob(id+'Rise',label+' rise',.25,8,1.2,'ms','Time from onset to the peak of the accent.',panel,.05),
      knob(id+'Hold',label+' hold',0,12,2.8,'ms','How long the main accent stays at full strength.',panel,.05),
      knob(id+'Fall',label+' fall',.25,10,1.5,'ms','Time to move from the accent to its compensating cut.',panel,.05),
      knob(id+'Comp',label+' compensation',0,50,10,'%','Fraction of the pulse gain reversed after the accent.',panel),
      knob(id+'Angle',label+' transient phase',-120,120,0,'°','Rotate this part of the strike without moving the note.',panel)
    ];
  }),
  knob('lowPunch','Low punch',-6,6,0,'dB','Briefly change the level of the low attack.','Phase timing',.1),
  knob('lowAngle','Low transient phase',-60,60,0,'°','Rotate the low attack independently of its level.','Phase timing'),
  knob('strikeLift','Second accent',-6,6,0,'dB','Shape a second burst of energy after contact.','Recovery',.1),
  knob('strikeTime','Accent centre',6,25,13.5,'ms','Centre time shared by the second accent and both band controls.','Recovery',.1),
  knob('strikeWidth','Accent width',2,16,6,'ms','Total length of the second accent including its ramps.','Recovery',.1),
  knob('recovery','Recovery level',-6,6,0,'dB','Adjust the level after the second accent. Fades back by 40 ms.','Recovery',.1),
  knob('recoveryTime','Recovery start',14,39,24,'ms','When the independent recovery begins.','Recovery',.1),
  ...['mid','air'].flatMap((b,i)=>[
    knob(b+'Second',(i?'Treble':'Mid')+' second accent',-6,6,0,'dB','Emphasize or soften this band at the second accent.','Recovery',.1),
    knob(b+'Return',(i?'Treble':'Mid')+' return',11,34,18,'ms','Release the pulse compensation after this time and after its fall.','Recovery',.1)
  ]),
  ...['touchReturn','freeReturn'].flatMap((key,zone)=>contactRatios.slice(0,zone?9:7).map((_,i)=>
    knob(key+i,(zone?'Release ':'Contact ')+(i?['','1/128','1/64','1/32','1/16','1/8','1/4','3/8','1/2'][i]+' cycle':'direct')+' trim',
      -38,38,0,'%','Mix a brief reflection of this voice at a fraction of its period. Negative values reverse polarity.',
      zone?'Release reflections':'Contact reflections'))),
  knob('tip','Contact weight',-6,6,0,'dB','Change the very first touch and release it before the second accent.','Contact edge',.1),
  ...['wood','wire','pick'].flatMap((b,i)=>[
    knob(b+'Tip',['Low partials','String body','Pick edge'][i],-6,6,0,'dB','Change one part of the initial string contact.','Contact edge',.1),
    knob(b+'Turn',['Low partial','Body','Pick'][i]+' rotation',-110,110,0,'°','Rotate this band during contact without moving the note.','Contact edge')
  ]),
  knob('bridgeMotion','Coupled motion',0,100,0,'%','Move energy among neighbouring vibration frequencies as the string rings.','Bridge'),
  knob('bridgeRatio','Coupling centre',2,80,15,'×','Centre of the driven band in multiples of the note frequency.','Bridge',.05),
  knob('gapDepth','Valley depth',-18,0,0,'dB','Reduce energy between two resolved peaks after the attack.','Bridge',.1),
  knob('gapRatio','Valley centre',1,128,32,'×','Centre of the valley in multiples of the played pitch.','Bridge',.01),
  knob('gapWidth','Valley width',.1,3,.55,'×','Bandwidth relative to the played pitch.','Bridge',.01),
  ...[1,2,3,4,5,6].flatMap(h=>['Start','Body','End'].flatMap((part,i)=>[
    knob('arc'+part+h,'H'+h+' '+part.toLowerCase()+' trim',-9,9,0,'dB','Adjust this partial near '+[35,100,180][i]+' ms.','H'+h+' path',.1),
    knob('turn'+part+h,'H'+h+' '+part.toLowerCase()+' angle',-150,150,0,'°','Rotate this partial near '+[35,100,180][i]+' ms.','H'+h+' path')
  ])),
  knob('trebleQuick','Short treble curve',0,1,0,'','Use 1 for the attack, early ringing and sustain of a short note. Zero restores the longer curves.','Treble evolution'),
  ...trebleBands.flatMap(({id,label})=>['Early','Body','Late'].map((part,i)=>
    knob(id+part,label+' '+part.toLowerCase(),-8,8,0,'dB',
      'Adjust this region near '+[55,120,185][i]+' ms or near '+[25,55,115][i]+' ms with the short curve.','Treble evolution',.1))),
  knob('modeRatio','Mode number',1,128,16,'×','Choose a harmonic of the played note. The companion uses its nearest corresponding mode.','String modes'),
  knob('mainTune','Main tuning',-60,60,0,'ct','Detune the selected main-string mode in cents.','String modes'),
  knob('partnerTune','Companion tuning',-60,60,0,'ct','Detune the selected companion mode in cents.','String modes'),
  knob('mainLevel','Main mode level',-12,12,0,'dB','Adjust the selected mode in the main pickup, fading in from 12 to 35 ms.','String modes',.1),
  knob('partnerLevel','Companion mode level',-12,12,0,'dB','Adjust the corresponding mode in the companion pickup, fading in from 12 to 35 ms.','String modes',.1),
  knob('mainDecay','Main mode decay',-60,100,0,'%','Positive values extend the selected main mode.','String modes'),
  knob('partnerDecay','Companion mode decay',-60,100,0,'%','Positive values extend the corresponding companion mode.','String modes'),
  knob('lateRatio','Late mode number',1,128,32,'×','Choose a second pitch-relative group to shape as the note rings.','Late modes'),
  knob('lateTune','Late tuning',-60,60,0,'ct','Tune this group on both strings. The first mode tuning has priority where the groups coincide.','Late modes'),
  knob('mainLate','Late main level',-18,18,0,'dB','Fade in a change to the late main mode as the attack settles.','Late modes',.1),
  knob('partnerLate','Late companion level',-18,18,0,'dB','Independently change the late companion mode.','Late modes',.1),
  knob('ringMotion','Moving phase',0,100,100,'%','Amount of the sweeping all-pass filters within Ring spread. At zero only the sidebands remain.','Ring texture'),
  knob('ringSidebands','Spread sidebands',0,100,100,'%','Amount of beating and irregular modulation within Ring spread. At zero only the moving filters remain.','Ring texture'),
  knob('ringSpread','Ring spread',0,100,0,'%','Add pitch-related beating and spread the upper partials as they ring. Starts after contact.','Ring texture'),
  knob('ringRatio','Ring ratio',1,160,16,'×','The centre of the resonant group as a multiple of the played pitch.','Ring texture',.01),
  knob('ringFocus','Ring focus',-6,6,0,'dB','Raise the centre and soften neighbouring peaks. Negative values reverse the balance.','Ring texture',.1),
  knob('lateRingRatio','Late ring ratio',1,160,40,'×','The second measured resonance in multiples of the note frequency.','Ring texture',.01),
  knob('lateRingGain','Late ring transfer',0,15,0,'dB','Transfer some focus to a weaker partial after the attack. Requires positive Ring focus.','Ring texture',.1),
  knob('ridgeRatio','Peak A ratio',1,160,16,'×','First peak frequency as a multiple of the played pitch.','Peaks',.01),
  knob('ridgeGain','Peak A gain',-10,8,0,'dB','Sustained narrow adjustment at the first ratio.','Peaks',.1),
  knob('peakRatio','Peak B ratio',1,160,20,'×','Second peak frequency as a multiple of the played pitch.','Peaks',.01),
  knob('peakGain','Peak B gain',-10,8,0,'dB','Sustained narrow adjustment at the second ratio.','Peaks',.1),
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
    if(k.key==='sampleRise'||(!k.key.endsWith('Comp') && k.key!=='ringMotion' && k.key!=='ringSidebands' && !['trebleQuick','sampleShoulder','sampleLeak','sampleGrip','sampleKnee','sampleSettle'].includes(k.key) && (k.group==='Phase timing' || (k.unit!=='ms' && k.unit!=='×')))) active=true;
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
