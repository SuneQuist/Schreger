import { MAX_AUTOMATION_EVENTS } from '../core/automation';
import { activeStroke, type Stroke } from './articulation';
import type { Event, Lane } from './plan';

export interface SamplePartner { parent: Stroke; index: number }

// Only explicit alternate presets lease additional MIDI channels. Retain the
// source track ID, section and voice so the insert, bends, live velocity edits
// and controller timeline remain shared with the main string.
export function appendCompanions(lanes: Lane[], events: Event[], touches: ReadonlyMap<Stroke, Event['touch']>) {
  const channels = new Map<number, number[]>();
  const length = events.length;
  for (let n = 0; n < length; n++) {
    const event = events[n];
    const parent = event.stroke;
    if (!event.on || !activeStroke(parent) || parent.companionSample || parent.expression?.delay || parent.expression?.fade || parent.kind === 'dead' ||
        parent.from !== undefined || parent.transition === 'bend') continue;
    const physical = parent.settings.physical;
    const c = physical?.companion;
    if (!physical?.enabled || !c?.enabled || !c.alternate || !c.volume) continue;
    const key = event.key + c.interval;
    // Use the physical partner for out-of-range keys and very short grace notes.
    if (key < 0 || key > 127 || (c.offset + (c.count - 1) * .45) / 1000 >= parent.duration) continue;
    parent.companionSample = true; // one course, including at a velocity crossfade
    let ids = channels.get(event.lane);
    if (!ids) {
      ids = [];
      const source = lanes[event.lane];
      const track = { ...source.track, instrument: { ...source.track.instrument, ...c.alternate } };
      if (lanes.length + c.count > 256)
        throw Error('Too many configured playback channels (limit 256). Use a modelled companion or reduce layering.');
      for (let i = 0; i < c.count; i++) ids.push(lanes.push({ ...source, track }) - 1);
      channels.set(event.lane, ids);
    }
    const touch = touches.has(parent) ? touches.get(parent) : event.touch;
    for (const [index,lane] of ids.entries()) {
      if (events.length + 2 > MAX_AUTOMATION_EVENTS) throw Error('Playback event limit exceeded. Reduce companion layers.');
      const time = event.time + (c.offset + index * .45) / 1000;
      const end = Math.min(event.time + parent.duration, time + parent.duration * c.duration / 100);
      const companion = { parent, index };
      events.push({ time, lane, key, companion, velocity:event.velocity, attack:event.attack, touch, on:true },
        { time:end, lane, key, companion, velocity:0, on:false });
    }
  }
}
