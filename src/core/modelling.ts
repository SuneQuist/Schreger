import { isSustained, readSustained, type Sustained, type SustainedFamily } from './sustained';
import { FAMILIES, isFretted, suggestedFamily, type Family } from './families';
import { readStruck, STRUCK_FAMILIES, type StruckFamily, type StruckSettings } from './struck';
import { bassTuning, type FingeringPatch } from './instruments';
import type { ArticulationSettings } from './articulation';
import type { EditorLayout, Patch, Project, Track } from './project';

// Keep the active string settings in the existing field so RC23 and the
// performance editor still see them. Park inactive profiles on their track.
export interface Modelling {
  override?: Family;
  sustained?: Partial<Record<SustainedFamily,Sustained>>;
  strings?: Partial<Record<Family, ArticulationSettings>>;
  impacts?: Partial<Record<StruckFamily, StruckSettings>>;
}

export const isStruck = (family:Family):family is StruckFamily => STRUCK_FAMILIES.some(id=>id===family);
export function familyOf(t: Track): Family {
  if (t.modelling?.override) return t.modelling.override;
  const auto = suggestedFamily(t.instrument);
  // A legacy user could put a bass model on a piano or a custom patch.
  if (!t.modelling && !t.instrument.isDrum && !isFretted(auto) &&
      (t.articulation || t.notes.some(n=>!n.inferredAction&&((n.actions && !n.actions.expression?.family) || n.articulation && n.articulation!=='normal')))) return 'bass';
  return auto;
}
export function activeSustained(t:Track) {
  if(!t.modelling?.sustained) return;
  const family=familyOf(t);
  return isSustained(family)?t.modelling.sustained[family]:undefined;
}
export function activeImpact(t:Track) {
  if (!t.modelling?.impacts) return;
  const family = familyOf(t);
  return isStruck(family) ? t.modelling.impacts[family] : undefined;
}
export function modelTuning(t: Track): number[] {
  if (!t.modelling || t.instrument.tuning?.length) return bassTuning(t.instrument);
  const family = familyOf(t);
  return family === 'bass' ? [43,38,33,28] : isFretted(family) ? [64,59,55,50,45,40] : bassTuning(t.instrument);
}

// On the first edit of an imported guitar use guitar tuning, while an
// existing RC23 performance keeps its original pitch-to-string mapping.
export function beginStrings(t:Track):Track {
  if (t.modelling || t.articulation || !isFretted(suggestedFamily(t.instrument)) ||
    t.notes.some(n=>!n.inferredAction&&((n.actions && !n.actions.expression?.family) || n.articulation && n.articulation!=='normal'))) return t;
  return { ...t, modelling:{} };
}

export function changeLayout(t:Track, layout?:EditorLayout):Track {
  const instrument={...t.instrument,layout};
  // On unnamed custom presets the layout can be the only family hint.
  if (t.modelling && !t.modelling.override && familyOf(t)!==suggestedFamily(instrument))
    return changeFamily(t,undefined,instrument);
  return {...t,instrument};
}

export function fingeringPatch(track:Track):FingeringPatch {
  if (!track.modelling || !isFretted(familyOf(track))) return track.instrument;
  return { ...track.instrument, modelStrings:modelTuning(track) };
}

function removeAlternate(value?: ArticulationSettings) {
  const p=value?.physical;
  if (!value || !p?.companion.alternate) return value;
  const { alternate: _removed, ...companion }=p.companion;
  return { ...value, physical:{ ...p, companion } };
}

export function changeFamily(track: Track, override?: Family, instrument:Patch=track.instrument): Track {
  const current = familyOf(track), next = override ?? suggestedFamily(instrument);
  const modelling = { ...track.modelling };
  if (override) modelling.override=override;
  else delete modelling.override;
  const strings = { ...modelling.strings };
  let articulation=track.articulation;
  if (current !== next) {
    if (isFretted(current) && articulation) strings[current] = articulation;
    articulation = strings[next];
    delete strings[next];
  }
  if (track.instrument.bankId !== instrument.bankId) {
    articulation = removeAlternate(articulation);
    for (const id of Object.keys(strings) as Family[]) strings[id]=removeAlternate(strings[id]);
  }
  if (Object.keys(strings).length) modelling.strings = strings;
  else delete modelling.strings;
  return { ...track, instrument, modelling, articulation };
}
export function withImpact(track:Track, value:StruckSettings):Track {
  return { ...track, modelling:{ ...track.modelling, impacts:{ ...track.modelling?.impacts, [value.family]:value } } };
}

export function readModelling(raw:unknown, readStringProfile:(raw:unknown)=>ArticulationSettings):Modelling {
  const object = (v:unknown) => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw Error('Invalid instrument model.');
    return v as Record<string,unknown>;
  };
  const id = (v:unknown) => {
    const found=FAMILIES.find(f=>f.id===v);
    if (!found) throw Error('Unknown instrument family.');
    return found.id;
  };
  const data=object(raw), result:Modelling={};
  if (data.override!==undefined) result.override=id(data.override);
  if (data.strings!==undefined) {
    result.strings={};
    for (const [k,v] of Object.entries(object(data.strings))) {
      const family=id(k);
      if (!isFretted(family)) throw Error('Invalid string profile.');
      result.strings[family]=readStringProfile(v);
    }
  }
  if (data.sustained!==undefined) {
    result.sustained={};
    for (const [k,v] of Object.entries(object(data.sustained))) {
      const family=id(k);
      if(!isSustained(family)) throw Error('Invalid sustained profile.');
      result.sustained[family]=readSustained(family,v);
    }
  }
  if (data.impacts!==undefined) {
    result.impacts={};
    for (const [k,v] of Object.entries(object(data.impacts))) {
      const family=id(k), value=readStruck(v);
      if (!isStruck(family) || family!==value.family) throw Error('Invalid impact profile.');
      result.impacts[family]=value;
    }
  }
  return result;
}

// The high-quality export switch is transient. Do not write to the timeline,
// mutate a profile, or change the project's real-time CPU budget.
export function highQualityRender(project:Project):Project {
  return { ...project, tracks:project.tracks.map(track=>{
    const impact=activeImpact(track), s=track.articulation;
    if (impact?.enabled) return withImpact(track,{...impact,quality:'high'});
    if (s?.physical?.enabled) return {...track,articulation:{...s,physical:{...s.physical,quality:'high'}}};
    return track;
  }) };
}

// Factory voicings are only loaded by an explicit action. Keep old projects
// and reference renders on their original loss and contact equations.
import { DEFAULT_PHYSICAL, defaultFrets, defaultVibration, materialPreset, type PhysicalSettings } from './physical';
export function frettedPreset(family:Family):PhysicalSettings {
  const bass=family==='bass', acoustic=family==='acoustic', nylon=family==='nylon';
  return { ...DEFAULT_PHYSICAL, enabled:true,
    frets:{ ...defaultFrets(), ...(nylon && { hardness:42, friction:48, direction:54 }) },
    material:materialPreset(bass?'plated':nylon?'nylon':acoustic?'bronze':'steel'),
    strings:{...DEFAULT_PHYSICAL.strings, gauge:bass?50:nylon?36:acoustic?32:25, scale:bass?34:nylon?25.6:25.5,
      action:nylon?65:acoustic?55:bass?43:36, winding:nylon?'plain':'round', pickup:acoustic||nylon?70:39 },
    contact:{ ...DEFAULT_PHYSICAL.contact, hardness:nylon?36:acoustic?58:50 },
    companion:{ ...DEFAULT_PHYSICAL.companion }
  };
}

// Apply only on first setup, explicit factory loads and temporary auditions.
// An existing physical profile without a vibration field always means Classic.
export function newStringModel(family: Family): PhysicalSettings {
  return { ...frettedPreset(family), vibration:defaultVibration() };
}
