import { defaultSound, type Project, type Track, type SoundSettings } from '../core/project';
import { attackVelocity, type PlaybackPlan, type Event } from './plan';
import type { AutomationPoint } from '../core/automation';

// Only the monitor owns this setting. "tuned" keeps the existing control value.
export type PlaybackSound = 'tuned' | 'normal' | 'bare';
export const playbackChoices = [
  {value:'tuned', label:'Toned', detail:'Full performance with your studio sound.'},
  {value:'normal', label:'Normal', detail:'Dry SoundFont with performed timing, dynamics and layers.'},
  {value:'bare', label:'Bare', detail:'Written notes and velocities on the main preset. No extra timing, layers, automation or effects.'}
] as const;

// Rebuild from the score before the interpreter or the musician clock runs.
// A post-render bypass cannot undo a cut, an added repeat or a split preset.
// Keep master/track faders, pan, mute/solo and arrangement windows. Edits
// already committed to the piano roll are part of the written performance.
export function bareSettings({volume,pan}:SoundSettings):SoundSettings {
  return {...defaultSound(),reverb:0,volume,pan};
}
export function bareTrack(track:Track, preview=false):Track {
  const {id,name,instrument,muted,solo,sections}=track;
  return {id,name,instrument,muted,solo,drumClarity:0,sound:bareSettings(track.sound),
    notes:preview?[]:track.notes.map(({id,key,start,duration,velocity})=>({id,key,start,duration,velocity})),
    sections:preview?undefined:sections?.map(({id,name,start,duration,sourceStart,sound})=>
      ({id,name,start,duration,sourceStart,...(sound && {sound:bareSettings(sound)})}))};
}
export function bareProject(project:Project):Project {
  return {...normalMix(project),ensemble:undefined,tracks:project.tracks.map(t=>bareTrack(t))};
}

// Transform the completed performance, never the editable notes. Removing
// articulations before planning would reroll timing, gates and string cuts.
// Keep performed velocities, controller dynamics, pan, pitch and patch splits.
// A normally suppressed attack (e.g. hammer-on) plays its own stock sample.
function musical(c:AutomationPoint) {
  return ['volume','expression','pan','pitch','pressure','modulation','softPedal'].includes(c.parameter);
}
export function normalSettings({volume,volumeControlBase,pan,pitch,repetition}:SoundSettings):SoundSettings {
  return {...defaultSound(),reverb:0,volume,volumeControlBase,pan,pitch,repetition};
}
export function normalTrack(track:Track):Track {
  return {...track,mixEffects:undefined,drumClarity:0,automation:track.automation?.filter(musical),
    sound:normalSettings(track.sound)};
}

export function normalSoundFont(plan:PlaybackPlan):PlaybackPlan {
  const events:Event[]=[];
  for(const e of plan.events) {
    if(e.companion)continue;
    if(e.control){
      if(musical(e.control))events.push(e);
      continue;
    }
    const {time,lane,key,on}=e;
    // Keep live split gates and velocity cells even for the currently silent
    // side of a split. The next edit can bring that layer back into range.
    if(on && (e.fade || e.attack)) {
      const {velocity,attack,fade,minVelocity,maxVelocity}=e;
      events.push({time,lane,key,on,velocity,attack,fade,minVelocity,maxVelocity,
        ...(e.touch?.velocity && {touch:{seed:0,timing:0,velocity:e.touch.velocity,pitch:0,attack:0,decay:0,release:0,tone:0,start:0}})});
    } else events.push({time,lane,key,on,velocity:on?attackVelocity(e):0});
  }
  const lanes=plan.lanes.map(l=>({...l,track:normalTrack(l.track)}));
  return {events,lanes,end:plan.end,...(plan.attacks && {attacks:plan.attacks})};
}
export function normalMix(p:Project):Project {
  return {...p,space:undefined,mixEffects:undefined};
}
