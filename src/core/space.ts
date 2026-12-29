import type { Track } from './project';

// This only changes the path after the inserts. Preserve intentional pan,
// stereo samples, automation and the saved position for an optional room mic.
export const directKit = (track: Track) => track.instrument.isDrum && !track.drumInRoom;

// Device-independent control data and geometry. X/Y are percentages of the
// floor plan, Z is metres above the floor, angles run clockwise from up.
export const SPACE_PRESETS = [
  {id:'dry',label:'Dry / Direct'}, {id:'booth',label:'Vocal booth'}, {id:'studio',label:'Professional studio'},
  {id:'live',label:'Live recording room'}, {id:'bedroom',label:'Bedroom'}, {id:'living',label:'Living room'},
  {id:'bathroom',label:'Bathroom'}, {id:'garage',label:'Garage'}, {id:'basement',label:'Basement'},
  {id:'rehearsal',label:'Rehearsal room'}, {id:'jazz',label:'Jazz club'}, {id:'bar',label:'Small bar'},
  {id:'hall',label:'Concert hall'}, {id:'theatre',label:'Theatre'}, {id:'church',label:'Church'},
  {id:'arena',label:'Arena'}, {id:'stadium',label:'Stadium'}, {id:'field',label:'Open field'},
  {id:'street',label:'Outdoor street'}, {id:'forest',label:'Forest'}, {id:'tunnel',label:'Tunnel'},
  {id:'custom',label:'Custom'}
] as const;
export type SpacePreset = typeof SPACE_PRESETS[number]['id'];
// Relative energy absorption in the mid/high bands and the amount of diffuse
// scatter. These are voicing parameters, not measured construction ratings.
export const SURFACES = [
  {id:'concrete',label:'Concrete',mid:.06,high:.09,scatter:.14},
  {id:'brick',label:'Brick',mid:.12,high:.23,scatter:.43},
  {id:'glass',label:'Glass',mid:.07,high:.05,scatter:.03},
  {id:'hardwood',label:'Hardwood',mid:.16,high:.20,scatter:.23},
  {id:'softwood',label:'Softwood',mid:.24,high:.29,scatter:.31},
  {id:'metal',label:'Metal',mid:.045,high:.035,scatter:.09},
  {id:'carpet',label:'Carpet',mid:.43,high:.78,scatter:.32},
  {id:'curtains',label:'Curtains',mid:.57,high:.84,scatter:.49},
  {id:'foam',label:'Acoustic foam',mid:.67,high:.93,scatter:.43},
  {id:'panels',label:'Acoustic panels',mid:.58,high:.76,scatter:.57},
  {id:'plaster',label:'Plaster',mid:.10,high:.15,scatter:.18},
  {id:'soil',label:'Soil',mid:.36,high:.61,scatter:.44},
  {id:'grass',label:'Grass',mid:.48,high:.84,scatter:.73},
  {id:'water',label:'Water',mid:.015,high:.035,scatter:.15}
] as const;
export type Surface = typeof SURFACES[number]['id'];
export const PERSPECTIVES = [
  {id:'direct',label:'Direct studio mix'}, {id:'close',label:'Close microphones'},
  {id:'stereo',label:'Stereo room recording'}, {id:'musician',label:'Musician’s perspective'},
  {id:'front',label:'Front row'}, {id:'middle',label:'Middle of venue'}, {id:'rear',label:'Rear of venue'},
  {id:'soundboard',label:'Live soundboard'}, {id:'custom',label:'Custom microphones'}
] as const;
export type Perspective = typeof PERSPECTIVES[number]['id'];
export const GEOMETRIES = ['room','open','street','forest','tunnel','stadium'] as const;
export type Geometry = typeof GEOMETRIES[number];

interface Point { x:number; y:number; height:number; angle:number; }
export interface Placement extends Point {
  directionality:number;
  width:number;
  send:number;
}
export interface Receiver extends Point {
  kind:'neutral'|'dynamic'|'condenser'|'ribbon';
  pattern:'omni'|'cardioid'|'eight';
  gain:number;
}
export interface RecordingSpace {
  enabled:boolean;
  preset:SpacePreset;
  width:number;
  length:number;
  height:number;
  walls:Surface;
  floor:Surface;
  ceiling:Surface;
  geometry:Geometry;
  occupancy:number;
  scattering:number;
  early:number;
  late:number;
  preDelay:number;
  decay:number;
  air:number;
  stereo:number;
  compensate:boolean;
  perspective:Perspective;
  listener:Receiver;
  mic:Receiver;
  micBlend:number;
  sources:Record<string,Placement>;
  ambience?:{ kind:'tone'|'ac'|'crowd'|'wind'|'traffic'|'rain'|'hum'|'birds'|'stage'; level:number };
}

// Floor dimensions, materials, occupancy, scattering, early/late levels,
// added tail pre-delay, decay trim and environment topology.
type Scene = [number,number,number,Surface,Surface,Surface,number,number,number,number,number,number,Geometry?];
const scenes: Record<Exclude<SpacePreset,'dry'|'custom'>,Scene> = {
  booth:      [2.4,3,2.4,'foam','carpet','panels',25,20,19,12,0,31],
  studio:     [8,10,3.8,'panels','hardwood','panels',20,49,32,28,5,50],
  live:       [10,14,5,'softwood','hardwood','panels',17,58,50,45,9,47],
  bedroom:    [3.7,4.6,2.5,'plaster','carpet','plaster',60,38,32,27,1,39],
  living:     [5,7,2.8,'plaster','hardwood','softwood',58,57,38,34,2,43],
  bathroom:   [2.7,3.6,2.5,'glass','concrete','plaster',0,22,66,54,0,49],
  garage:     [5.7,7.9,3.2,'concrete','concrete','metal',15,30,62,54,4,43],
  basement:   [8,11,2.3,'brick','concrete','concrete',23,24,48,48,2,42],
  rehearsal:  [7.3,9.5,3.2,'curtains','concrete','softwood',35,50,46,39,4,48],
  jazz:       [9,16,4,'brick','hardwood','curtains',83,74,44,41,9,52],
  bar:        [6,10,3.3,'brick','hardwood','plaster',68,63,53,43,3,45],
  hall:       [23,38,13,'softwood','hardwood','panels',67,77,43,61,24,50],
  theatre:    [22,30,11,'curtains','hardwood','panels',75,64,40,52,16,51],
  church:     [19,48,20,'brick','concrete','plaster',24,68,49,80,30,39],
  arena:      [63,90,25,'concrete','concrete','metal',82,64,50,59,46,26],
  stadium:    [105,150,38,'concrete','grass','metal',87,57,58,49,72,41,'stadium'],
  field:      [36,56,12,'grass','grass','grass',0,14,25,3,4,27,'open'],
  street:     [14,44,14,'brick','concrete','glass',21,31,66,28,9,59,'street'],
  forest:     [22,32,15,'softwood','soil','grass',15,98,36,32,13,48,'forest'],
  tunnel:     [6,64,5,'concrete','concrete','concrete',8,27,68,64,17,76,'tunnel']
};

export function withPerspective(s:RecordingSpace, perspective:Perspective): RecordingSpace {
  if (perspective==='custom' || perspective==='direct') return {...s,perspective};
  const y={close:32,stereo:58,musician:25,front:38,middle:63,rear:91,soundboard:78}[perspective];
  const listener:Receiver={
    x:50,y,height:perspective==='musician'?1.68:1.5,angle:0,kind:'neutral',pattern:'omni',gain:0
  };
  if (perspective==='stereo') Object.assign(listener,{kind:'condenser',pattern:'cardioid'});
  if (perspective==='close') Object.assign(listener,{kind:'dynamic',pattern:'cardioid'});
  return {...s,perspective,listener,micBlend:0};
}

export function spacePreset(preset:SpacePreset='studio', previous?:RecordingSpace):RecordingSpace {
  if (preset==='custom' && previous) return {...previous,enabled:true,preset,
    perspective:previous.perspective==='direct'?'stereo':previous.perspective};
  const [width,length,height,walls,floor,ceiling,occupancy,scattering,early,late,preDelay,decay,geometry='room'] =
    scenes[preset==='dry' || preset==='custom' ? 'studio' : preset];
  const mic:Receiver={x:78,y:79,height:1.8,angle:330,kind:'condenser',pattern:'cardioid',gain:0};
  const next=withPerspective({
    enabled:preset!=='dry',preset,width,length,height,walls,floor,ceiling,geometry,occupancy,scattering,
    early,late,preDelay,decay,air:45,stereo:80,compensate:previous?.compensate ?? false,
    perspective:'stereo',listener:{...mic},mic,micBlend:0,sources:previous?.sources ?? {},
    ...(previous?.ambience && {ambience:{...previous.ambience}})
  },'stereo');
  if (previous && previous.perspective!=='direct') {
    next.perspective=previous.perspective;
    next.listener={...previous.listener};
    next.mic={...previous.mic};
    next.micBlend=previous.micBlend;
  }
  return next;
}

export function usesSpace(s?:RecordingSpace):s is RecordingSpace {
  return !!s?.enabled && s.preset!=='dry' && s.perspective!=='direct';
}

export function placementFor(s:RecordingSpace,id:string,index=0,count=1):Placement {
  if (Object.hasOwn(s.sources,id)) return s.sources[id];
  const columns=Math.min(9,Math.max(1,count)), row=Math.floor(index/columns);
  const x=columns===1?50:Math.round(18+64*(index%columns)/(columns-1));
  return {x,y:Math.round(18+(row%11)*2.8),height:1.15,angle:180,directionality:32,width:80,send:65};
}

export function readSpace(raw:unknown):RecordingSpace {
  const invalid=():never=>{throw Error('Invalid recording space.');};
  function object(v:unknown) {
    return v && typeof v==='object' && !Array.isArray(v)?v as Record<string,unknown>:invalid();
  }
  function num(v:unknown,min=0,max=100) {
    return typeof v==='number' && Number.isFinite(v) && v>=min && v<=max ? v : invalid();
  }
  function option<T extends string>(v:unknown,choices:readonly T[]) {
    return choices.find(c=>c===v) ?? invalid();
  }
  function pos(p:Record<string,unknown>) {
    return {x:num(p.x),y:num(p.y),height:num(p.height,0,5),angle:num(p.angle,0,360)};
  }
  function receiver(value:unknown):Receiver {
    const p=object(value);
    return {...pos(p),kind:option(p.kind,['neutral','dynamic','condenser','ribbon']),
      pattern:option(p.pattern,['omni','cardioid','eight']), gain:num(p.gain,-12,12)};
  }
  const p=object(raw), materials=SURFACES.map(m=>m.id);
  const fields=Object.entries(object(p.sources));
  if (fields.length>4096 || typeof p.enabled!=='boolean' || typeof p.compensate!=='boolean') return invalid();
  const sources=Object.fromEntries(fields.map(([id,value])=>{
    if (!id.trim() || id.length>200) return invalid();
    const t=object(value);
    return [id,{...pos(t),directionality:num(t.directionality),width:num(t.width),send:num(t.send)}];
  }));
  const s:RecordingSpace={
    enabled:p.enabled, preset:option(p.preset,SPACE_PRESETS.map(s=>s.id)),
    width:num(p.width,2,160),length:num(p.length,2,200),height:num(p.height,2,50),
    walls:option(p.walls,materials),floor:option(p.floor,materials),ceiling:option(p.ceiling,materials),
    geometry:option(p.geometry,GEOMETRIES),occupancy:num(p.occupancy),scattering:num(p.scattering),
    early:num(p.early),late:num(p.late),preDelay:num(p.preDelay),decay:num(p.decay),air:num(p.air),
    stereo:num(p.stereo),compensate:p.compensate,perspective:option(p.perspective,PERSPECTIVES.map(x=>x.id)),
    listener:receiver(p.listener),mic:receiver(p.mic),micBlend:num(p.micBlend),sources
  };
  if (p.ambience!==undefined) {
    const a=object(p.ambience);
    if (!Number.isInteger(a.level)) return invalid();
    s.ambience={kind:option(a.kind,['tone','ac','crowd','wind','traffic','rain','hum','birds','stage']),level:num(a.level)};
  }
  return s;
}

const clamp=(n:number,lo:number,hi:number)=>Math.max(lo,Math.min(n,hi));
const material=(id:Surface)=>SURFACES.find(m=>m.id===id)!;
// Left/right, front/rear and ceiling coverage. Energy incident on an open
// surface escapes. The ground remains present even in an empty field.
const coverage:Record<Geometry,[number,number,number]>={
  room:[1,1,1],open:[0,0,0],street:[1,0,0],forest:[.38,.46,.24],tunnel:[1,0,1],stadium:[.67,.67,0]
};

export function acoustics(s:RecordingSpace) {
  const {width:w,length:l,height:h}=s;
  const [side,end,roof]=coverage[s.geometry];
  const area=2*(w*l+w*h+l*h), volume=w*l*h;
  const walls=2*(side*l+end*w)*h/area,floor=w*l/area,ceiling=floor*roof;
  const wall=material(s.walls), ground=material(s.floor), top=material(s.ceiling);
  const mean=(key:'mid'|'high'|'scatter')=>walls*wall[key]+floor*ground[key]+ceiling*top[key];
  const scattering=clamp(mean('scatter')*.6+s.scattering*.006,0,1);
  // Eyring-style estimate. Missing walls lose energy, occupants absorb a
  // fraction of the energy reaching the furnishing and audience area.
  const decay=(band:'mid'|'high')=>{
    const high=band==='high';
    const reflection=clamp(walls+floor+ceiling-mean(band)-floor*s.occupancy*(high ? .009 : .006),.008,.998);
    const loss=-area*Math.log(reflection)+volume*s.air*(high ? .00042 : .000052);
    return clamp(.161*volume/loss*2**((s.decay-50)/30),.09,6);
  };
  const rt60=decay('mid'),highRT=Math.min(rt60,decay('high'));
  const transit=4*volume/(area*343);
  return {rt60,highRT,scattering,transit};
}

export function spaceTail(s?:RecordingSpace) {
  if (!usesSpace(s)) return 0;
  const traverse=Math.hypot(s.width,s.length,s.height)/343;
  return Math.max(traverse*(s.early?2:1),s.late?traverse+s.preDelay/1000+acoustics(s).rt60+.14:0);
}

function vector(s:RecordingSpace,p:Point) {
  return [s.width*p.x/100,s.length*p.y/100,Math.min(s.height,p.height)];
}
export function sourceDistance(s:RecordingSpace,source:Placement,r=s.listener) {
  const a=vector(s,source), b=vector(s,r);
  if (r===s.listener && s.perspective==='close') return .18;
  if (r===s.listener && s.perspective==='soundboard') return 0;
  return Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]);
}

export interface AcousticPath {
  face:'direct'|'left'|'right'|'front'|'rear'|'floor'|'ceiling';
  delay:number;    // Seconds since excitation
  gain:number;     // Figure-eight capsules can reverse polarity
  pan:number;
  treble:number;   // dB shelf above 3 kHz
  bass:number;     // dB from directional proximity
}

// First-order image sources. Angles at the source use the mirrored receiver,
// angles at the receiver use the mirrored source. Real and mirrored points
// are clamped vertically when a low ceiling is chosen after placing a source.
export function acousticPaths(s:RecordingSpace,p:Placement,r=s.listener):AcousticPath[] {
  const [x,y,z]=vector(s,p);
  const angle=p.angle*Math.PI/180;
  const close=r===s.listener && s.perspective==='close';
  const line=r===s.listener && s.perspective==='soundboard';
  const [rx,ry,rz]=close?[x+.18*Math.sin(angle),y-.18*Math.cos(angle),z]:vector(s,r);
  const theta=close?angle+Math.PI:r.angle*Math.PI/180;
  const sin=Math.sin(theta),cos=Math.cos(theta);
  const axisX=Math.sin(angle),axisY=-Math.cos(angle);
  const direct=Math.hypot(x-rx,y-ry,z-rz);
  const rolloff=(distance:number)=>1/(1+.43*Math.max(0,distance-1))**.72;
  const compensate=s.compensate?1/rolloff(direct):1;
  const [side,end,roof]=coverage[s.geometry];
  const paths:AcousticPath[]=[];
  function tap(face:AcousticPath['face'],px:number,py:number,pz:number,cover=1,surface?:Surface) {
    if (cover===0 || (surface && (!s.early || !p.send))) return;
    if (line && !surface) {
      paths.push({face,delay:0,pan:0,gain:.9,bass:0,treble:0});
      return;
    }
    const dx=px-rx,dy=py-ry,dz=pz-rz;
    const d=Math.hypot(dx,dy,dz), denom=Math.max(.001,d);
    const sx=px===x?-dx:dx,sy=py===y?-dy:dy;
    const forward=d<.001?1:(axisX*sx+axisY*sy)/denom;
    const axial=d<.001?1:(dx*sin-dy*cos)/denom;
    const pattern=r.pattern==='omni'?1:r.pattern==='cardioid' ? .5+.5*axial : axial;
    const focus=p.directionality/100*(1-forward)*.5;
    const pan=close && !surface ? 0 : (dx*cos+dy*sin)/denom;
    let gain=rolloff(d)*compensate*(1-.8*focus)*pattern*10**(r.gain/20);
    const offAxis=r.pattern==='omni' ? 0 : 1-Math.abs(pattern);
    const colour={neutral:0,dynamic:-2.8,condenser:1.6,ribbon:-5.5}[r.kind];
    let treble=colour-5*focus-4*offAxis-s.air*.0038*d;
    const bass=surface || r.pattern==='omni'?0:4*Math.max(0,1-d/.65);
    if (surface) {
      const mat=material(surface);
      const scatter=clamp(.65*mat.scatter+.005*s.scattering,0,1);
      const obstacles=1-s.occupancy*.003;
      gain*=.36*Math.sqrt(cover*(1-mat.mid)*(1-.82*scatter))*obstacles*(s.early/100)*(p.send/65);
      if (close || line) gain*=.22;
      treble+=10*Math.log10((1-mat.high)/(1-mat.mid))-3*scatter-s.occupancy*.035;
    }
    paths.push({face,delay:d/343,gain,pan:clamp(pan*s.stereo/100,-1,1),bass,treble:clamp(treble,-36,3)});
  }
  tap('direct',x,y,z);
  tap('left',-x,y,z,side,s.walls);
  tap('right',2*s.width-x,y,z,side,s.walls);
  tap('front',x,-y,z,end,s.walls);
  tap('rear',x,2*s.length-y,z,end,s.walls);
  tap('floor',x,y,-z,1,s.floor);
  tap('ceiling',x,y,2*s.height-z,roof,s.ceiling);
  return paths;
}
