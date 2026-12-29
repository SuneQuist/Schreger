import { isFretted } from '../core/families';
import { activeImpact, activeSustained, familyOf, withImpact } from '../core/modelling';
import { impactId, stringKnobs, sustainId } from '../core/note-colour';
import type { Track } from '../core/project';
import { impactControls, impactFor } from '../core/struck';
import { timbreKeys, withSustained } from '../core/sustained';
import { panelNames } from '../ui/sound-search';
import { sustainedControls } from '../ui/sustained-controls';
import type { MatchField } from './match-fields';

const percent = { min:0, max:100, step:1, unit:'%', note:true };
const excitationFirst = (a:MatchField,b:MatchField)=>Number(b.stage==='excitation')-Number(a.stage==='excitation');
function blend(panel:string, value:number, set:MatchField['set'], label='Simulation blend'):MatchField {
  // Crossing zero would disable the model and invalidate the rest of the search.
  return { ...percent, panel, label, value, set, id:'model.blend', stage:'excitation', min:1, note:false };
}

export function physicalControls(track:Track): MatchField[] {
  const family=familyOf(track), names=panelNames(family);
  const a=track.articulation, p=a?.physical;
  const hit=activeImpact(track), sustaining=activeSustained(track);
  if (isFretted(family) && a?.enabled && a.blend && p?.enabled) {
    const electric=family==='bass' || family==='electric';
    const shared=blend('Articulation',a.blend,(t,blend)=>({...t,articulation:{...t.articulation!,blend}}));
    const fields:MatchField[]=[{...shared,alsoIn:'Material'}];
    for (const knob of stringKnobs) {
      const { id, section, stage, min, max, step, unit }=knob;
      if (section==='electronics' && !electric) continue;
      if (id==='vibration.body' && !p.vibration?.coupling) continue;
      const value=knob.get(a);
      if (value===undefined) continue;
      const panel=section==='material' ? 'Material' :
        section==='articulation' || section==='contact' ? 'Articulation' : 'Strings';
      const alsoIn=section==='articulation' && ['position','buzz','damping'].includes(knob.key) ? 'Strings' : undefined;
      const label=id==='pickup' && !electric ? 'Listening point' : knob.label;
      // Sampled partners are scheduled separately before the note is sent.
      const note=section!=='companion' || !p.companion.alternate;
      fields.push({id,label,panel,alsoIn,stage,min,max,step,unit,value,note,
        set:(t,n)=>({...t,articulation:knob.set(t.articulation!,n)})});
    }
    return fields;
  }
  if (hit?.enabled && hit.blend) {
    const panel=names.impact!;
    const fields=[blend(panel,hit.blend,(t,blend)=>withImpact(t,{...activeImpact(t)!,blend}))];
    for (const [key,label] of impactControls(hit.family)) fields.push({
      ...percent, id:impactId(key), panel, label, value:hit[key],
      stage:['hardness','mass','position','noise','variation'].includes(key) ? 'excitation' : 'vibration',
      noteBase:n=>impactFor(hit,n.key)[key],
      set:(t,n)=>withImpact(t,{...activeImpact(t)!,[key]:n})
    });
    return fields.sort(excitationFirst);
  }
  if (sustaining?.enabled && sustaining.blend) {
    const panel=names.sustain!, labels=sustainedControls(sustaining.family);
    const fields=[blend(panel,sustaining.blend,(t,blend)=>withSustained(t,{...activeSustained(t)!,blend}),'Model blend')];
    timbreKeys.forEach((key,i)=>fields.push({
      ...percent, id:sustainId(key), panel, label:labels[i][0], value:sustaining[key],
      stage:['drive','colour','noise'].includes(key) ? 'excitation' : 'vibration',
      set:(t,n)=>withSustained(t,{...activeSustained(t)!,[key]:n})
    }));
    return fields.sort(excitationFirst);
  }
  return [];
}
