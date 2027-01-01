import { fitsGesture, gestureAt, gestureTimeline, type Gesture } from './gesture-voice';
import { activeInterpretation } from '../core/intelligence';
import { realizePhrase } from '../core/phrase-performance';
import { supportedSource } from '../core/turn-support';
import { activeTimings } from '../core/string-timing';
import { pianoTrim } from '../core/piano-trim';
import { enhancementFor } from '../core/enhancement';
import { performanceSnapshot } from '../core/interpretation';
import { DEFAULT_ARTICULATION, type ArticulationSettings } from '../core/articulation';
import { appendCompanions, type SamplePartner } from './companion';
import { activeImpact, activeSustained, familyOf } from '../core/modelling';
import { isFretted } from '../core/families';
import type { StruckSettings } from '../core/struck';
import type { Sustained } from '../core/sustained';
import { activeStroke, strokeTone, sustainedStroke, impactStroke, strokeFor, supportsPresetFirst, type Stroke } from './articulation';
import { stringLayout } from './string-layout';
import type { Note } from '../core/project';
import { random01, voiceTouch, blendAttenuation, type Touch } from './feel';
import { musicianPlan, timedNote, timingGates } from './musicians';
export { random01 } from './feel';
import { MAX_VOLUME, straight } from '../core/mix';
import { alternateTrack, chooseAlternate } from './variation';
import { sampledAutomation, hasAutomation, wheelFromPitch, MAX_AUTOMATION_EVENTS, type AutomationPoint } from '../core/automation';
import { audibleTracks, patchId, songTicks, clamp, type Project, type Track } from '../core/project';
import { TempoMap } from '../core/tempo';
import { renderTrackSections } from '../core/arrangement-render';

export type ListeningMode = 'track' | 'ghosts' | 'all';

// Audition is a playback-only snapshot; never write these flags back to a
// saved project or use the snapshot for MIDI, MusicXML or WAV export.
export function listeningProject(project: Project, mode: ListeningMode, selectedId: string, ghosts: ReadonlySet<string>): Project {
  if (mode === 'all')
    return project;

  return {
    ...project,
    ...(project.audioTracks ? { audioTracks: [] } : {}),
    tracks: project.tracks.map(track => ({
      ...track,
      muted: track.id !== selectedId && !(mode === 'ghosts' && ghosts.has(track.id)),
      solo: false
    }))
  };
}

export interface Lane {
  track: Track;
  sourceTrackId?: string;
  sectionIds?: string[];
  soundOverride?: boolean;
  voice: number;
  lane: number;
}

// Source references survive time-window copies, repeated placements and
// monitor isolation. Only the transport owns these mutable velocity cells.
interface Attack { value: number }

import { isolatedPart, type Stem } from './stem';

export interface Event {
  stem?:Stem;
  attack?: Attack;
  touch?: Touch;
  sampleTail?: number;
  // Transport only. A plain attack shares a queue with a shaped repeat.
  reserveShape?: true;
  stroke?: Stroke;
  companion?: SamplePartner;
  fade?: { threshold: number; width: number; alternate: boolean };
  minVelocity?: number;
  maxVelocity?: number;
  time: number;
  lane: number;
  key: number;
  velocity: number;
  on: boolean;
  control?: AutomationPoint;
}

export function attackVelocity(event: Event) {
  const velocity = event.attack?.value ?? event.velocity;
  if (!velocity || velocity < (event.minVelocity ?? 1) || velocity > (event.maxVelocity ?? 127)) return 0;
  if (event.fade && !Number.isFinite(attackAttenuation(event))) return 0;
  // Keep the intended preset split, silence and hard accents intact.
  return event.touch ? clamp(velocity + event.touch.velocity, 1, 127) : velocity;
}

export function attackAttenuation(event: Event) {
  const f = event.fade;
  return f ? blendAttenuation(event.attack?.value ?? event.velocity, f.threshold, f.width, f.alternate) : 0;
}

export interface PlaybackPlan {
  sustained?: Map<string,Sustained>;
  impacts?: Map<string, StruckSettings>;
  articulations?: Map<string, ArticulationSettings>;
  attacks?: Map<string, Map<string, Attack>>;
  lanes: Lane[];
  events: Event[];
  end: number;
}

// Preview validation can follow a connected stroke back to the exact rendered
// occurrence, even when two placements share a note ID. Keep that identity
// out of serialized plans, transport events and the audio worklet.
type AttackObserver = (event: Event, note: Note, from: Note | undefined, voice: number) => void;

export function buildPlan(project: Project, editable = false, bundledDigest?:string,
    observeAttack?: AttackObserver, rate?:number): PlaybackPlan {
  const attacks = editable ? new Map<string, Map<string, Attack>>() : undefined;
  const lanes: Lane[] = [];
  const events: Event[] = [];
  const shapedKeys = new Set<number>();
  let hasPlainAttack = false;
  const partnerTouches = new Map<Stroke, Touch | undefined>();
  const tempo = new TempoMap(project);
  const voices=new Map<string,Sustained>();
  const impacts = new Map<string, StruckSettings>();
  const articulations = new Map<string, ArticulationSettings>();
  const controls = new Map<string, AutomationPoint[]>();

  let end = tempo.duration;
  const perform=musicianPlan(project, tempo);

  const audioSolo = project.audioTracks?.some(track => track.solo && !track.muted);
  for (const written of audibleTracks(project)) {
    if (audioSolo && !written.solo) continue;
    // Interpret in source order. Later placements can reuse a written note ID.
    // Once scheduled, a stroke belongs to this plan, never the live editor.
    const performed = (activeInterpretation(written) || (written.reconstruction && !written.autoPerformance?.enabled))
      ? realizePhrase(project,written,bundledDigest,rate)
      : performanceSnapshot(written,project);
    const source = supportedSource(project, written, performed, bundledDigest);
    const runs = renderTrackSections(source);
    const family=familyOf(source);
    const profile=activeSustained(source);
    const sustained=profile?.enabled?{...profile}:undefined;
    if(sustained) voices.set(source.id,sustained);
    const impact = activeImpact(source);
    const struck = impact?.enabled ? { ...impact } : undefined;
    if (struck) impacts.set(source.id,struck);
    const strings = isFretted(family);
    const articulated = strings && (source.articulation?.physical?.enabled ||
      source.notes.some(note => !note.inferredAction && ((note.actions && !note.actions.expression?.family) || (note.articulation && note.articulation !== 'normal'))));
    // Keep an editable settings cell, separate from immutable project history.
    // Time windows, monitor isolation and loop cursors share the same cell.
    const settings = { ...(source.articulation ?? DEFAULT_ARTICULATION) };
    const colourProfile = family + (sustained?.blend ? ':sustained' : struck?.blend ? ':impact' :
      strings && settings.enabled && settings.blend && settings.physical?.enabled ? ':material' : ':sound');
    const positions = articulated ? stringLayout(source, runs.flatMap(r => r.track.notes), tempo) : undefined;
    const gestures=source.notes.some(n=>fitsGesture(n,family))
      ? gestureTimeline(runs.flatMap(r=>r.track.notes),family,tempo,positions) : undefined;
    const decisions = written.stringTiming && activeTimings(project,written,bundledDigest);
    const presetAttack = !!settings.physical?.presetFirst && supportsPresetFirst(source);
    // Only a new, automatic voice can authorise a hybrid hammer or pull.
    // Authored and legacy physical gestures retain their original routing.
    const automaticStrings=presetAttack && !written.articulation &&
      activeInterpretation(written) && !!performed.articulation?.physical?.presetFirst;
    const part=perform?.(source,runs,positions);
    const timingGate=timingGates(project.ensemble,source);
    // Link to the closest sounding predecessor of a distinct attack group.
    // Avoid quadratic pair searches in large sustained parts.
    const links=new Map<Note,Note>();
    if(sustained?.enabled) {
      const timeline=runs.flatMap(r=>r.track.notes).filter(n=>n.velocity).sort((a,b)=>a.start-b.start);
      let prev=-1;
      for(let i=0;i<timeline.length;i++) {
        const n=timeline[i];
        if(i && timeline[i-1].start<n.start) prev=i-1;
        if(n.inferredAction && gestures?.get(n)?.from===undefined)continue;
        if(prev<0 || n.actions?.expression?.family!==family ||
          !(n.actions.expression.legato || n.actions.transition==='slide')) continue;
        let best:Note|undefined;
        for(let j=prev;j>=0 && j>prev-128 && timeline[j].start===timeline[prev].start;j--){
          const p=timeline[j];
          if(tempo.secondsAt(p.start+p.duration)+.04>=tempo.secondsAt(n.start) &&
              (!best || Math.abs(n.key-p.key)<Math.abs(n.key-best.key))) best=p;
        }
        if(best) links.set(n,best);
      }
    }
    if (positions) articulations.set(source.id, settings);
    const timings = new Map<Note, { start: number; offs: Event[] }[]>();
    const cells = new Map<string, Attack>();
    if (attacks) {
      attacks.set(source.id, cells);
      for (const note of source.notes) cells.set(note.id, { value: note.velocity });
    }
    const fade = source.variation?.mode === 'velocity' ? source.variation.fade ?? 0 : 0;
    const split = (editable || fade) && source.variation?.mode === 'velocity' ? source.variation.threshold : 0;
    // Runs can coalesce disjoint sections. Assign takes in arrangement order,
    // before distributing events to runs, repetition voices and overlap lanes.
    const alternates = new Set<Track['notes'][number]>();
    if (source.variation && !split) {
      const next = new Set<number>();
      const ordered = runs.flatMap(run => run.track.notes).sort((a, b) => a.start - b.start);
      for (const note of ordered)
        if (chooseAlternate(source, note.key, note.velocity, next)) alternates.add(note);
    }
    for (const run of runs) {
      const track = run.track;
      if (!track.notes.length)
        continue;

      const points = sampledAutomation(track, tempo, songTicks(project));
      controls.set(track.id, points);
      // Keep attacks on their intended side of MIDI controller changes.
      const boundaries = source.feel?.timing || part?.size ? points.map(point => tempo.secondsAt(point.tick)) : [];
      const repetition = track.sound.repetition;
      const alternate = alternateTrack(track);
      // Shapes are queued per channel and pitch. If a later strike has a
      // private filter change, earlier plain strikes need a neutral entry
      // so they cannot consume its shape during scheduler lookahead.
      const contourKeys = new Set(track.notes.filter(n=>n.swell||n.contour||n.excitation||n.fingerprint).map(n=>n.key));
      const toneKeys = new Set<number>();
      if (colourProfile.endsWith(':sound') && !hasAutomation(track, 'tone')) {
        for (const note of track.notes)
          if (note.noteColour?.profile === colourProfile && note.noteColour.offsets.tone) toneKeys.add(note.key);
      }

      for (let voice = 0; voice < repetition.voices; voice++) {
        // A lane can host different pitches, but not overlapping instances of the same pitch.
        const available: {
          index: number;
          alternate: boolean;
          keyEnd: Map<number, number>;
        }[] = [];
        // A zero-velocity note remains editable, but must never trigger the synth.
        const notes = track.notes.filter(note => editable || note.velocity > 0).map(note => {
          const spread = voice === 0
            ? 0
            : repetition.random
              ? random01(project.seed, note.id, voice) * repetition.offsetMs
              : repetition.offsetMs * voice / Math.max(1, repetition.voices - 1);

          return timedNote(project, tempo, source, note, voice, spread, boundaries, part);
        })
          .sort((left, right) => left.start - right.start || left.note.id.localeCompare(right.note.id));

        let previousMotion:Gesture|undefined;
        for (const [i,{ note, start, finish, touch: performance }] of notes.entries()) {
          const planned=gestures?.get(note), prev=notes[i-1];
          // Humanize, ensemble response and doubled players can move attacks
          // after the score-level decision. Advance each actual player's clock.
          const motion=planned && (planned.from!==undefined && prev?.note.key===planned.from && start>prev.start
            ? gestureAt(note,finish-start,planned.from,previousMotion,start-prev.start)
            : {...planned,seconds:finish-start});
          previousMotion=motion;
          const position = note.inferredAction&&!settings.physical?.enabled ? undefined : positions?.get(note);
          const stroke = sustained?.enabled ? sustainedStroke(source,note,voice,sustained,project.seed,finish-start,links.get(note)) : struck ? impactStroke(source,note,voice,struck,project.seed,finish-start) : position && strokeFor(
            source, note, voice, position, settings, project.seed, finish - start, tempo,
            // A hammer, pull or slide needs the original launch as well as
            // the destination. Compare occurrences rather than reused IDs.
            presetAttack && (automaticStrings || !position.next || positions?.get(position.next)?.from !== note));
          if(automaticStrings && stroke?.from!==undefined && (stroke.kind==='hammer'||stroke.kind==='pull')) {
            // A plain link on the measured voice has its own authorisation.
            // Retain that routing and its explicit fallback if the link is
            // invalidated. The sample still receives the evolving gesture.
            if(stroke.inferred && stroke.strike==='finger' && !stroke.expression && !stroke.mute) {
              delete stroke.strike;
              delete stroke.transition;
              delete stroke.inferred;
            }
            stroke.phraseLink=true;
          }
          const timing=decisions?.get(note.id);
          if (timing && stroke?.presetEligible && !performance &&
              stroke.duration>=.8 && stroke.duration<=3 && !position?.from) {
            stroke.supportDelay48=timing.frames48;
            stroke.supportRate=timing.rate;
            stroke.supportVelocity=note.velocity;
          }
          const offsets = note.noteColour?.profile === colourProfile ? note.noteColour.offsets : undefined;
          if (offsets && stroke && !colourProfile.endsWith(':sound')) stroke.noteOffsets = offsets;
          const baseTouch = toneKeys.has(note.key)
            ? { ...(performance ?? { ...straight, seed: 0 }), noteTone: offsets?.tone ?? 0 } : performance;
          const touchFor = (sounding: Track) => {
            if (!motion && note.pianoBalance && family==='piano' && !stroke && !project.ensemble?.enabled && !source.variation && !source.sections) {
              const contour=pianoTrim(note,sounding,patchId(sounding.instrument),bundledDigest);
              if(contour) return voiceTouch(baseTouch,source,{...note,contour});
            }
            const gesture = strokeTone(sounding,stroke,note);
            const auto=sounding.enhancement && enhancementFor(sounding,note,gesture?.contour,
              random01(project.seed,note.id,voice)*2-1,bundledDigest,stroke);
            const touch=motion || auto || gesture || source.contour || source.excitation || source.fingerprint || contourKeys.has(note.key)
              ? voiceTouch(baseTouch,source,note,gesture,auto,finish-start) : baseTouch;
            if(touch&&motion)touch.gesture=motion;
            return touch;
          };
          // A separately sampled course has its own preset too. Keep the
          // note offsets even when the main string's gesture does not apply.
          const partner = stroke?.settings.physical?.companion?.alternate;
          if (stroke && partner && (source.gestureTones||source.enhancement))
            partnerTouches.set(stroke, touchFor({ ...track, instrument: { ...track.instrument, ...partner } }));
          const release=motion?.actions.expression;
          const tail=release?.release==='gradual'?(release.releaseMs??420)/1000:release?.release==='ring'?2.4:0;
          const offs: Event[] = [];
          if (position) {
            const voices = timings.get(note) ?? [];
            voices[voice] = { start, offs };
            timings.set(note, voices);
          }
          // A live edit can cross a velocity split. Prepare both channels
          // so switching presets never interrupts a different held pitch.
          for (let side = 0; side < (split ? 2 : 1); side++) {
            const useAlternate = split ? side === 1 : alternates.has(note);
            // Each branch of a velocity crossfade can use a different preset.
            const sounding = useAlternate ? alternate : track;
            const touch = touchFor(sounding);
            let lane = available.find(candidate => candidate.alternate === useAlternate && (candidate.keyEnd.get(note.key) ?? -1) <= start + 1e-9);

            if (!lane) {
              if (lanes.length >= 256)
                throw Error('Too many configured playback channels (limit 256). Reduce distinct section settings, layering or overlapping notes.');

              lane = { index: lanes.length, alternate: useAlternate, keyEnd: new Map() };

              lanes.push({ track: sounding, sourceTrackId: source.id, sectionIds: run.sectionIds,
                soundOverride: run.soundOverride, voice, lane: available.length });
              available.push(lane);
            }

            // The same-string cutoff below already shortens this approved
            // gate. Account for it before reserving a second lane on a repeat.
            const next = notes[i+1];
            const clips = next && settings.enabled && settings.blend && position?.next === next.note &&
              next.note.key === note.key && next.start > start && timingGate?.(note) !== undefined &&
              (note.articulation === 'slap' || note.articulation === 'pop' ||
                (note.autoKept?.heldLink === true && (note.articulation === 'hammer' || note.articulation === 'pull')));
            lane.keyEnd.set(note.key, clips ? Math.min(finish,next.start) : finish);
            if (touch || stroke || fade) shapedKeys.add(lane.index * 128 + note.key);
            else hasPlainAttack = true;
            if (events.length + 2 > MAX_AUTOMATION_EVENTS)
              throw Error('Playback event limit exceeded. Reduce repeated source placements or layering.');
            events.push({
              time: start,
              lane: lane.index,
              key: note.key,
              velocity: note.velocity,
              ...(editable && { attack: cells.get(note.id) }),
              ...(touch && { touch }),
              ...(stroke && { stroke }),
              ...(fade ? { fade: { threshold: split, width: fade, alternate: useAlternate } } : split && { minVelocity: useAlternate ? split : 1, maxVelocity: useAlternate ? 127 : split - 1 }),
              on: true
            }, {
              time: finish,
              lane: lane.index,
              key: note.key,
              velocity: 0,
              on: false,
              ...(tail && {sampleTail:tail}),
              ...(stroke && { stroke })
            });
            observeAttack?.(events[events.length - 2], note, position?.from, voice);
            if (position) offs.push(events[events.length - 1]);

          }
          end = Math.max(end, finish);
        }
      }
    }
    // Cut at the next actual attack (after timing variation and layer
    // offsets), never at a quantized beat. A linked pull can bridge a small gap.
    if (positions && settings.enabled && settings.blend) {
      for (const [note, pos] of positions) {
        const next = pos.next;
        if (!next || (!settings.physical?.enabled && !note.actions && !next.actions && (!note.articulation || note.articulation === 'normal') &&
            (!next.articulation || next.articulation === 'normal'))) continue;
        const linked = positions.get(next)?.from === note;
        timings.get(note)?.forEach(({start, offs}, voice) => {
          const at = timings.get(next)?.[voice]?.start;
          if (at === undefined || at <= start) return;
          for (const off of offs) {
            off.time = linked ? at : Math.min(off.time, at);
            if (off.stroke) off.stroke.duration = off.time - start;
          }
        });
      }
    }
  }

  // A shape is posted immediately but consumed only when the sampler starts
  // the note. Reserve one slot per sounded repeat of a mixed lane and key,
  // including the last plain note before a loop wraps to a shaped attack.
  // Keep the protected note's touch absent. Companion lanes always send a
  // shape and are appended separately below.
  if (hasPlainAttack && shapedKeys.size) {
    for (const event of events) {
      if (event.on && !event.touch && !event.stroke && !event.fade &&
          shapedKeys.has(event.lane * 128 + event.key)) event.reserveShape = true;
    }
  }
  if (articulations.size) appendCompanions(lanes, events, partnerTouches);
  // The actual blend is kept intact up to note dispatch, including seed,
  // touch, gesture, partner and generator selection.
  if(lanes.some(l=>isolatedPart(l.track))){
    for(const event of events)if(event.on)event.stem=isolatedPart(lanes[event.lane].track);
  }
  // Compile one automation timeline per instrument, then replicate it over
  // its leased overlap/repetition channels. No extra synth voices are needed.
  for (const [index, lane] of lanes.entries()) {
    const points = controls.get(lane.track.id)!;
    if (events.length + points.length > MAX_AUTOMATION_EVENTS)
      throw Error('Playback event limit exceeded. Reduce automation density or layering.');
    for (const control of points)
      events.push({ time: tempo.secondsAt(control.tick), lane: index, key: 0, velocity: 0, on: false, control });
  }

  // At equal timestamps, note-off precedes control changes and note-on.
  events.sort((left, right) =>
    left.time - right.time ||
    eventOrder(left) - eventOrder(right) ||
    left.lane - right.lane ||
    left.key - right.key
  );

  if (lanes.length > 256)
    throw Error('Too many configured playback channels (limit 256). Reduce distinct section settings, layering or overlapping notes.');

  if (events.length > 640000)
    throw Error('Playback event limit exceeded.');

  return { lanes, events, end, ...(voices.size && {sustained:voices}), ...(impacts.size && { impacts }), ...(articulations.size && { articulations }), ...(attacks && { attacks }) };
}

// The written gate can end while the resonator is still audible. Don't
// change arrangement lengths or move the loop boundary to accommodate a tail.
export function expressionTail(plan:PlaybackPlan) {
  let extra=0;
  for(const event of plan.events) {
    if(!event.on && event.sampleTail)extra=Math.max(extra,event.time+event.sampleTail-plan.end);
    if(event.on || !event.stroke?.expression || !activeStroke(event.stroke)) continue;
    const e=event.stroke.expression;
    const seconds=e.release==='ring' ? (event.stroke.sustained?3.5:7) : e.release==='gradual' ? (e.releaseMs??420)/1000 : 0;
    if(seconds) extra=Math.max(extra,event.time+seconds-plan.end);
  }
  return extra;
}

export function eventOrder(event: Event): number {
  return event.control ? 1 : event.on ? 2 : 0;
}

export function voiceSettings(track: Track, voice: number) {
  const sound = track.sound;
  const voiceCount = sound.repetition.voices;

  const spread = voiceCount > 1 ? voice / (voiceCount - 1) * 2 - 1 : 0;

  return {
    volume: clamp(sound.volume / Math.sqrt(voiceCount), 0, MAX_VOLUME),
    pan: clamp(sound.pan + spread * 12, -100, 100),
    pitch: clamp(sound.pitch + (track.instrument.isDrum ? 0 : spread * .055), -12, 12)
  };
}

// Use one absolute pitch-wheel path for pitched instruments. A zero value
// explicitly returns the wheel to its center; it is not an incremental tune.
// Automation owns the wheel while a lane is playing, so knob edits cannot
// overwrite scheduled bends. Preserve the small repetition detune separately.
export function channelPitch(track: Track, voice: number, preview = false) {
  const pitch = preview ? track.sound.pitch : voiceSettings(track, voice).pitch;
  if (!preview && hasAutomation(track, 'pitch'))
    return { fineTune: (pitch - track.sound.pitch) * 100, wheel: null };

  // Drum presets may not respond to the default pitch-wheel modulator.
  // Retain the existing direct tuning path for percussion.
  if (track.instrument.isDrum)
    return { fineTune: pitch * 100, wheel: 8192 };

  return { fineTune: 0, wheel: wheelFromPitch(pitch) };
}
