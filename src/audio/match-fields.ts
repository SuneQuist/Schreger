import { DEFAULT_ARTICULATION, fallbackTechnique } from '../core/articulation';
import { isFretted } from '../core/families';
import { familyOf } from '../core/modelling';
import { characterFields } from './match-character';
import { contourKnobs, contourValue, setContour } from '../core/contour';
import type { Note, Track } from '../core/project';
import { colour } from './reference';
import { physicalControls } from './match-physical';
import { effectControls } from './match-effects';

export const matchStages = ['excitation','vibration','pickup','shaping','effects','mix'] as const;
export type MatchDepth = 'quick' | 'detailed' | 'deep';
export type MatchScope = 'notes' | 'instrument' | 'combined';
export interface MatchField {
  id:string;
  label:string;
  panel:string;
  alsoIn?:string;
  stage:typeof matchStages[number];
  value:number;
  min:number;
  max:number;
  step:number;
  unit?:string;
  log?:boolean;
  note:boolean;
  set:(t:Track,value:number)=>Track;
  noteBase?:(n:Note)=>number;
}

export const panelLock = (panel:string) => 'panel:'+panel;
export function isLocked(field:MatchField, locked:readonly string[]) {
  return locked.includes(field.id) || locked.includes(panelLock(field.panel))
    || (!!field.alsoIn && locked.includes(panelLock(field.alsoIn)));
}

// Only offer knobs on the active path. Keep the four original string controls
// in their original order for a Quick search. Shared sends never create note data.
export function matchFields(track:Track, depth:MatchDepth, scope:MatchScope, modelOnly=false):MatchField[] {
  const profile=colour(track);
  const fields=[...physicalControls(track),...effectControls(track)];
  const sound=profile.id.endsWith(':sound');
  if(sound){
    const tone=fields.find(f=>f.id==='tone');
    if(tone)tone.note=true;
  }
  const eligible = fields.filter(f=>(scope!=='notes'||f.note) && !(modelOnly && (f.id==='model.blend' || f.stage==='shaping' ||
    ['effects.noise','effects.brightness','effects.tail'].includes(f.id))));
  if(depth==='quick') {
    return profile.fields.flatMap(knob=>{
      const field=eligible.find(f=>f.id===knob.id);
      return field ? [{...field,label:knob.label}] : [];
    });
  }
  const blend=fields.find(f=>f.id==='model.blend')?.value??0;
  // Older fretted tracks can play selected techniques through a model
  // even without a Material panel. Their normal notes still use samples.
  const a=track.articulation??DEFAULT_ARTICULATION;
  const legacy=depth==='deep' && !blend && a.enabled && a.blend && isFretted(familyOf(track)) &&
    track.notes.some(n=>(n.actions && !n.actions.expression?.family
      ? fallbackTechnique(n.actions) : n.articulation??'normal')!=='normal');
  const contours:MatchField[]=contourKnobs.filter(k=>{
    // Test the moving filters only for an existing spread. Always keep
    // sideband isolation manual, including on projects without a model.
    if(k.key==='ringSidebands')return false;
    if(k.key==='ringMotion'){
      const spread=track.contour?.ringSpread??0;
      return depth==='deep'&&!track.instrument.isDrum&&
        (scope==='instrument'?spread>0:track.notes.some(n=>spread+(n.contour?.ringSpread??0)>0));
    }
    if(k.group==='String modes'||k.group==='Late modes'){
      if(depth!=='deep'||!isFretted(familyOf(track))||!a.physical?.enabled||
        !a.physical.vibration?.enabled||!(modelOnly||blend>0||legacy))return false;
      return !k.key.startsWith('partner')||!!(a.physical.companion?.enabled&&!a.physical.companion.alternate);
    }
    if(k.group==='Recovery'||k.group==='Contact edge')return depth==='deep';
    if(k.group.endsWith(' reflections')||k.group==='Bridge'||k.group.endsWith(' path'))return depth==='deep'&&!track.instrument.isDrum;
    if(k.group==='Contact'||k.group==='Development'||k.group==='Mid pulse'||k.group==='Treble pulse'||k.group==='Treble evolution')return depth==='deep';
    if(k.group==='Ring texture'||k.group==='Body'||k.group==='Peaks'||k.group==='Phase timing')return depth==='deep'&&!track.instrument.isDrum;
    if(k.group==='Layers') return depth==='deep' && (k.key.startsWith('sample')
      ? !modelOnly && blend<100 : modelOnly || blend>0 || !!legacy);
    return k.group!=='Motion'||(depth==='deep'&&!track.instrument.isDrum);
  }).map(k=>({
    id:'contour.'+k.key,label:k.label,panel:'Shaping',stage:'vibration',unit:' '+k.unit,
    value:contourValue(k,track.contour), min:k.min,max:k.max,step:k.step,note:true,
    set:(t,value)=>({...t,contour:setContour(t.contour,k,value)})
  }));
  return eligible.filter(f=>depth==='deep' || (sound ? f.stage==='shaping' : matchStages.indexOf(f.stage)<3))
    .sort((a,b)=>matchStages.indexOf(a.stage)-matchStages.indexOf(b.stage)).concat(contours,depth==='deep'?characterFields(track,scope):[]);
}

export function adjustField(field:MatchField,value:number,fraction:number) {
  const {min,max,step}=field;
  const raw=field.log ? value*(max/min)**fraction : value+(max-min)*fraction;
  // Snap only trials. Preserve precise untouched values (e.g. Q 0.707).
  const snapped = Math.min(max,Math.max(min,Number((Math.round(raw/step)*step).toFixed(6))));
  // Keep the sampled layer in an existing hybrid. Model-only is a manual choice.
  return field.id==='model.blend' && value<100 ? Math.min(99,snapped) : snapped;
}
