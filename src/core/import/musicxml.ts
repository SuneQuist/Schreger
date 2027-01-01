import { projectField, withEmbeddedProject } from '../embedded-project';
import { importedControls, limitValue, MAX_AUTOMATION_POINTS, sortedPoints, type AutomationPoint, type ImportedSound } from '../automation';
import { importedMeterMap, clamp, makeNote, PPQ, MIN_BPM, MAX_BPM, MAX_PROJECT_BARS, MAX_PROJECT_TICKS, type Note, type TempoChange } from '../project';
import { pitchFromSpelling, signatureFromFifths } from '../notation/pitch';
import { repeatOrder, type RepeatMeasure } from './repeats';
import { MAX_IMPORT_NOTES, MAX_IMPORT_PARTS, MAX_XML_BYTES, type ImportedScore, type ImportedPart } from './types';

function children(element: Element, name: string): Element[] {
  return Array.from(element.childNodes)
    .filter((child): child is Element => child.nodeType === 1 && (child as Element).localName === name);
}

function child(element: Element, name: string): Element | undefined {
  return children(element, name)[0];
}

function text(element: Element | undefined): string {
  return element?.textContent?.trim() ?? '';
}

function readNumber(element: Element | undefined, fallback: number): number {
  const value = text(element);

  if (!value)
    return fallback;

  const parsed = Number(value);

  if (!Number.isFinite(parsed))
    throw Error(`Invalid MusicXML number: ${value.slice(0, 40)}`);

  return parsed;
}

export function parseXml(xml: string): Document {
  if (xml.length > MAX_XML_BYTES)
    throw Error('MusicXML exceeds the import size limit.');

  // Do not process external or internal entity declarations. Standard
  // MusicXML DOCTYPE declarations are harmless after removing the declaration.
  if (/<!ENTITY\b|<!DOCTYPE[^>]*\[/i.test(xml))
    throw Error('XML entity declarations are not supported.');

  const safeXml = xml.replace(/<!DOCTYPE[^>]*>/gi, '');
  const document = new DOMParser().parseFromString(safeXml, 'application/xml');

  if (!document.documentElement || document.getElementsByTagName('parsererror').length)
    throw Error('Invalid XML document.');

  return document;
}

function pitch(element: Element): { key: number; spelling: string } | null {
  const letter = text(child(element, 'step')).toLowerCase();
  const octave = readNumber(child(element, 'octave'), NaN);
  const alteration = readNumber(child(element, 'alter'), 0);

  if (!/^[a-g]$/.test(letter) || !Number.isInteger(octave) ||
      !Number.isInteger(alteration) || Math.abs(alteration) > 2)
    return null;

  const accidental = alteration < 0 ? 'b'.repeat(-alteration) : '#'.repeat(alteration);
  const spelling = `${letter}${accidental}/${octave}`;
  const key = pitchFromSpelling(spelling);

  return key !== null && key >= 0 && key <= 127 ? { key, spelling } : null;
}

interface PartDefinition {
  name: string;
  drumKeys: Map<string, number>;
  program?: number;
  bankMSB?: number;
  bankLSB?: number;
  percussion: boolean;
  sound?: ImportedSound;
}

function instrumentSound(instrument: Element): ImportedSound {
  const result: ImportedSound = {};
  const volume = child(instrument, 'volume');
  const pan = child(instrument, 'pan');
  if (volume && text(volume) && Number.isFinite(Number(text(volume))))
    result.volume = limitValue('volume', Number(text(volume)));
  if (pan && text(pan) && Number.isFinite(Number(text(pan))))
    result.pan = limitValue('pan', Number(text(pan)) * 100 / 90);
  return result;
}

function readDefinitions(root: Element): Map<string, PartDefinition> {
  const definitions = new Map<string, PartDefinition>();
  const partList = child(root, 'part-list');

  if (!partList)
    return definitions;

  for (const part of children(partList, 'score-part')) {
    const id = part.getAttribute('id') ?? '';
    const definition: PartDefinition = {
      name: text(child(part, 'part-name')).slice(0, 200) || id || 'Part',
      drumKeys: new Map(),
      percussion: false
    };

    for (const instrument of children(part, 'midi-instrument')) {
      const settings = instrumentSound(instrument);
      definition.sound = { ...settings, ...definition.sound };
      const key = readNumber(child(instrument, 'midi-unpitched'), 0) - 1;
      const channel = readNumber(child(instrument, 'midi-channel'), 0);
      const program = readNumber(child(instrument, 'midi-program'), 0) - 1;

      if (Number.isInteger(key) && key >= 0 && key <= 127) {
        definition.drumKeys.set(instrument.getAttribute('id') ?? '', key);
        definition.percussion = true;
      }

      if (channel === 10)
        definition.percussion = true;

      if (definition.program === undefined && Number.isInteger(program) && program >= 0 && program <= 127) {
        definition.program = program;
        const bank = readNumber(child(instrument, 'midi-bank'), 0) - 1;
        if (Number.isInteger(bank) && bank >= 0 && bank <= 16383) {
          definition.bankMSB = bank >> 7;
          definition.bankLSB = bank & 127;
        }
      }
    }

    definitions.set(id, definition);
  }

  return definitions;
}

type Meter = [number, number];

function readMeter(time: Element): Meter | undefined {
  // Additive meters with a common denominator can use the same total length.
  const beats = children(time, 'beats').flatMap(element => text(element).split('+').map(Number));
  const types = children(time, 'beat-type').map(element => readNumber(element, 0));
  const numerator = beats.reduce((sum, value) => sum + value, 0);
  const denominator = types[0];

  if (!beats.length || !beats.every(value => Number.isInteger(value) && value > 0) ||
    numerator > 12 || ![2, 4, 8, 16].includes(denominator) || types.some(value => value !== denominator))
    return undefined;

  return [numerator, denominator];
}

function measureLength(furthest: number, meter: Meter | undefined, pickup: boolean): number {
  const expected = meter ? PPQ * 4 * meter[0] / meter[1] : 0;

  return pickup ? furthest : Math.max(expected, furthest);
}

interface WrittenState {
  divisions: number;
  meter?: Meter;
  transpose: number;
  staffTranspose: Map<string, number>;
}

function readAttributes(element: Element, state: WrittenState) {
  state.divisions = readNumber(child(element, 'divisions'), state.divisions);

  if (!Number.isInteger(state.divisions) || state.divisions <= 0 || state.divisions > 1000000)
    throw Error('Invalid MusicXML divisions.');

  const time = child(element, 'time');

  if (time)
    state.meter = readMeter(time);

  for (const transposition of children(element, 'transpose')) {
    const shift = readNumber(child(transposition, 'chromatic'), 0) +
      12 * readNumber(child(transposition, 'octave-change'), 0);

    if (!Number.isInteger(shift))
      throw Error('Microtonal transposition is not supported.');

    const staff = transposition.getAttribute('number');

    if (staff) {
      state.staffTranspose.set(staff, shift);
    } else {
      state.transpose = shift;
      state.staffTranspose.clear();
    }
  }
}

// Read notation state in written order, not playback order. A skipped volta
// may contain a divisions or transpose change inherited by the next measure.
function writtenMeasures(measures: readonly Element[]) {
  const state: WrittenState = { divisions: 1, transpose: 0, staffTranspose: new Map() };

  return measures.map((measure, index) => {
    const initial = { ...state, staffTranspose: new Map(state.staffTranspose) };
    let meterAtStart = state.meter;
    let cursor = 0;
    let chordStart = 0;
    let furthest = 0;

    for (const element of Array.from(measure.childNodes).filter((node): node is Element => node.nodeType === 1)) {
      const tag = element.localName;

      if (tag === 'attributes') {
        readAttributes(element, state);
        if (cursor === 0 && furthest === 0) meterAtStart = state.meter;
      } else if (tag === 'backup' || tag === 'forward') {
        const duration = readNumber(child(element, 'duration'), 0) * PPQ / state.divisions;
        cursor = Math.max(0, cursor + (tag === 'backup' ? -duration : duration));
        furthest = Math.max(furthest, cursor);
      } else if (tag === 'note' && !child(element, 'grace')) {
        const duration = readNumber(child(element, 'duration'), 0) * PPQ / state.divisions;
        const chord = Boolean(child(element, 'chord'));
        const start = chord ? chordStart : cursor;

        if (!chord) {
          chordStart = cursor;
          cursor += duration;
        }

        furthest = Math.max(furthest, start + duration, cursor);
      }
    }

    const expected = state.meter ? PPQ * 4 * state.meter[0] / state.meter[1] : 0;
    const pickup = measure.getAttribute('implicit') === 'yes' ||
      (index === 0 && furthest > 0 && furthest < expected);

    return { initial, meterAtStart, length: measureLength(furthest, state.meter, pickup) };
  });
}

function playbackOrder(parts: readonly Element[][], warnings: Set<string>, expand: boolean): number[] | undefined {
  const count = parts[0].length;
  const aligned = parts.every(part => part.length === count);
  const marks: RepeatMeasure[] = Array.from({ length: count }, () => ({}));
  let found = false;
  let unsupported = false;

  for (const part of parts) {
    for (const [index, measure] of part.entries()) {
      for (const barline of children(measure, 'barline')) {
        const repeat = child(barline, 'repeat');
        const ending = child(barline, 'ending');
        const location = barline.getAttribute('location') || 'right';

        if (!repeat && !ending)
          continue;

        found = true;
        if (!aligned || location === 'middle') {
          unsupported = true;
          continue;
        }

        const mark = marks[index];
        if (repeat?.getAttribute('direction') === 'forward') {
          if (location !== 'left') unsupported = true;
          mark.forward = true;
        }
        if (repeat?.getAttribute('direction') === 'backward') {
          const times = Number(repeat.getAttribute('times') || 2);
          if (location !== 'right' || (mark.backward !== undefined && mark.backward !== times)) unsupported = true;
          mark.backward = times;
        }
        if (ending?.getAttribute('type') === 'start') {
          const number = ending.getAttribute('number') ?? '';
          const passes = number.split(',').map(value => Number(value.trim()));
          if (location !== 'left' || !passes.every(value => Number.isInteger(value) && value >= 1 && value <= 64) ||
            (mark.endingStart && mark.endingStart.join(',') !== passes.join(','))) unsupported = true;
          mark.endingStart = passes;
        }
        if (ending && ['stop', 'discontinue'].includes(ending.getAttribute('type') ?? '')) {
          if (location !== 'right') unsupported = true;
          mark.endingEnd = true;
        }
      }
    }
  }

  if (!found)
    return undefined;

  if (!expand) {
    warnings.add('Repeat expansion is disabled; the written measures are imported once.');
    return undefined;
  }

  const order = unsupported ? null : repeatOrder(marks);

  if (!order) {
    warnings.add('Complex or inconsistent repeat/ending navigation was not expanded. Written measures are imported once.');
    return undefined;
  }

  warnings.add(`Repeat signs expanded: ${count} written measures → ${order.length} played measures.`);
  return order;
}

const BEAT_UNITS: Record<string, number> = {
  whole: 4, half: 2, quarter: 1, eighth: .5,
  '16th': .25, '32nd': .125, '64th': .0625, breve: 8
};

function tempoFromDirection(direction: Element, sound?: Element): number | undefined {
  const explicit = sound?.getAttribute('tempo');

  if (explicit && Number(explicit) > 0)
    return Number(explicit);

  for (const type of children(direction, 'direction-type')) {
    const metronome = child(type, 'metronome');
    if (!metronome) continue;

    const unit = BEAT_UNITS[text(child(metronome, 'beat-unit'))];
    const bpm = Number(text(child(metronome, 'per-minute')));
    const dots = children(metronome, 'beat-unit-dot').length;

    if (unit && Number.isFinite(bpm) && bpm > 0)
      return bpm * unit * (2 - 2 ** -dots);
  }

  return undefined;
}

const DYNAMICS: Record<string, number> = {
  pppppp: 12, ppppp: 18, pppp: 24, ppp: 32, pp: 44, p: 56,
  mp: 68, mf: 80, f: 90, ff: 105, fff: 116, ffff: 122,
  fffff: 126, ffffff: 127, sf: 105, sfz: 110, rfz: 110, fp: 90
};

function dynamicVelocity(raw: string | null | undefined): number | undefined {
  if (raw === null || raw === undefined || !raw.trim())
    return undefined;

  const percent = Number(raw);
  return Number.isFinite(percent) && percent >= 0 ? clamp(Math.round(percent * .9), 0, 127) : undefined;
}

function markedVelocity(element: Element): number | undefined {
  const marks = child(element, 'dynamics');
  return marks ? Array.from(marks.childNodes).filter((node): node is Element => node.nodeType === 1).map(mark => DYNAMICS[mark.localName]).find(value => value !== undefined) : undefined;
}

interface DynamicMark { tick: number; staff: string; velocity: number; fallback?: boolean }

function applyDynamics(notes: Note[], metadata: Map<string, { staff: string; velocity?: number }>, marks: DynamicMark[]) {
  marks.sort((left, right) => left.tick - right.tick);
  let cursor = 0;
  let global = { velocity: 90, index: -1, marked:false };
  const staff = new Map<string, typeof global>();

  for (const note of [...notes].sort((left, right) => left.start - right.start)) {
    while (cursor < marks.length && marks[cursor].tick <= note.start) {
      const mark = marks[cursor];
      const value = { velocity: mark.velocity, index: cursor++, marked: !mark.fallback };
      if (mark.staff) staff.set(mark.staff, value);
      else global = value;
    }

    const info = metadata.get(note.id);
    const local = staff.get(info?.staff ?? '1');
    const region = local && local.index > global.index ? local : global;
    note.velocity = info?.velocity ?? region.velocity;
    if(info?.velocity!==undefined || region.marked)note.writtenDynamic=true;
  }
}

function signatureAt(fifths: number, transpose: number): string | undefined {
  if (!signatureFromFifths(fifths)) return undefined;
  if (transpose % 12 === 0) return signatureFromFifths(fifths);

  const tonic = ((7 * fifths + transpose) % 12 + 12) % 12;
  const candidates = Array.from({ length: 15 }, (_, index) => index - 7)
    .filter(value => ((7 * value) % 12 + 12) % 12 === tonic)
    .sort((left, right) => Math.abs(left) - Math.abs(right));

  return signatureFromFifths(candidates[0]);
}

export interface MusicXmlOptions { expandRepeats?: boolean }

export function parseMusicXml(xml: string, options: MusicXmlOptions = {}): ImportedScore {
  const root = parseXml(xml).documentElement;

  if (root.localName !== 'score-partwise')
    throw Error('Expected partwise MusicXML (score-partwise).');

  const fields = children(root, 'identification')
    .flatMap(element => children(element, 'miscellaneous'))
    .flatMap(element => children(element, 'miscellaneous-field'))
    .filter(field => field.getAttribute('name') === projectField);
  const payload = fields.length > 1 ? '' : fields[0]?.textContent?.trim();
  return withEmbeddedProject(payload, () => readMusicXmlParts(root, options));
}

function readMusicXmlParts(root: Element, options: MusicXmlOptions): ImportedScore {
  const definitions = readDefinitions(root);
  const warnings = new Set<string>();
  const parts: ImportedPart[] = [];
  const tempoByTick = new Map<number, number>();
  const meterByTick = new Map<number, Meter>();
  const keyByTick = new Map<number, string>();
  const scoreParts = children(root, 'part');
  let noteCount = 0;

  if (!scoreParts.length || scoreParts.length > MAX_IMPORT_PARTS)
    throw Error('Score must contain between 1 and 64 parts.');

  const measuresByPart = scoreParts.map(part => children(part, 'measure'));
  if (measuresByPart.some(measures => measures.length > MAX_PROJECT_BARS))
    throw Error(`The score exceeds the ${MAX_PROJECT_BARS}-measure safety limit.`);

  const order = playbackOrder(measuresByPart, warnings, options.expandRepeats !== false);
  const written = measuresByPart.map(writtenMeasures);
  const lengths = written.map(part => part.map(measure => measure.length));
  const sharedLengths = lengths.every(part => part.length === lengths[0].length)
    ? lengths[0].map((_, index) => Math.max(...lengths.map(part => part[index]))) : undefined;

  if (!sharedLengths)
    warnings.add('Part measure counts differ; verify alignment against the original score.');
  else if (lengths.some(part => part.some((length, index) => Math.abs(length - sharedLengths[index]) > 1)))
    warnings.add('Parts with short measures were aligned to the longest matching written measure.');

  let sourceDuration = 0;
  let automationCount = 0;

  for (const [partIndex, scorePart] of scoreParts.entries()) {
    const id = scorePart.getAttribute('id') ?? '';
    const definition: PartDefinition = definitions.get(id) ?? { name: id || 'Part', drumKeys: new Map<string, number>(), percussion: false, program: undefined };
    const notes: Note[] = [];
    const activeTies = new Map<string, Note>();
    let measureStart = 0;
    const tempos: TempoChange[] = [];
    const dynamics: DynamicMark[] = [];
    const automation: AutomationPoint[] = [];
    const noteDynamics = new Map<string, { staff: string; velocity?: number }>();
    const snapshots = new Map<number, number>();
    let previousIndex = -1;
    let pitched = false;
    let unpitched = false;
    let overfullMeasures = 0;

    const measures = measuresByPart[partIndex];
    const sequence = order ?? measures.map((_, index) => index);

    for (const measureIndex of sequence) {
      const measure = measures[measureIndex];
      const snapshot = snapshots.get(measureIndex);

      if (snapshot !== undefined && measureIndex <= previousIndex) {
        activeTies.clear();

        // Restore the tempo and dynamics at the start of a repeated passage.
        if (tempos.length) {
          const previous = [...tempos].filter(change => change.tick <= snapshot).sort((a, b) => a.tick - b.tick).at(-1);
          tempos.push({ tick: Math.round(measureStart), bpm: previous?.bpm ?? 120 });
        }

        for (const parameter of ['volume', 'pan'] as const) {
          const previous = automation.filter(point => point.parameter === parameter && point.tick <= snapshot).at(-1);
          if (automation.some(point => point.parameter === parameter)) {
            if (++automationCount > MAX_AUTOMATION_POINTS) throw Error('MusicXML exceeds the automation point limit (20,000).');
            automation.push({ parameter, tick: Math.round(measureStart), value: previous?.value ?? definition.sound?.[parameter] ?? (parameter === 'volume' ? 80 : 0), curve: 'step' });
          }
        }
        const before = dynamics.filter(mark => mark.tick <= snapshot).sort((a, b) => a.tick - b.tick);
        const current = new Map<string, DynamicMark>();
        for (const mark of before) {
          if (!mark.staff) current.clear();
          current.set(mark.staff, mark);
        }
        const root=current.get('');
        dynamics.push({ tick: Math.round(measureStart), staff: '', velocity: root?.velocity ?? 90, fallback: !root || root.fallback });
        for (const [staff, mark] of current) {
          if (staff) dynamics.push({ ...mark, tick: Math.round(measureStart) });
        }
      } else if (snapshot === undefined) {
        snapshots.set(measureIndex, Math.round(measureStart));
      }

      const jumped = previousIndex >= 0 && measureIndex !== previousIndex + 1;
      previousIndex = measureIndex;
      const writtenMeasure = written[partIndex][measureIndex];
      const initial = writtenMeasure.initial;
      const startTick = Math.round(measureStart);
      if (jumped && writtenMeasure.meterAtStart && !meterByTick.has(startTick))
        meterByTick.set(startTick, writtenMeasure.meterAtStart);
      const state = { ...initial, staffTranspose: new Map(initial.staffTranspose) };
      let cursor = 0;
      let furthest = 0;
      let chordStart = 0;

      for (const element of Array.from(measure.childNodes).filter((node): node is Element => node.nodeType === 1)) {
        const tag = element.localName;

        if (tag === 'attributes') {
          readAttributes(element, state);

          if (child(element, 'time')) {
            if (state.meter) {
              const tick = Math.round(measureStart + cursor);
              if (!meterByTick.has(tick))
                meterByTick.set(tick, state.meter);
            } else {
              warnings.add('Unsupported time signature; measure length inferred from notes.');
            }
          }

          const key = child(element, 'key');
          if (key) {
            const fifths = readNumber(child(key, 'fifths'), NaN);
            const signature = signatureAt(fifths, state.staffTranspose.get(key.getAttribute('number') || '1') ?? state.transpose);
            const tick = Math.round(measureStart + cursor);
            if (signature && !definition.percussion && !keyByTick.has(tick))
              keyByTick.set(tick, signature);
            else if (!signature)
              warnings.add('A nonstandard key signature was not imported.');
          }

          continue;
        }

        const toTicks = (value: number) => value * PPQ / state.divisions;

        if (tag === 'backup' || tag === 'forward') {
          const duration = toTicks(readNumber(child(element, 'duration'), 0));

          if (duration < 0)
            throw Error('Negative MusicXML duration.');

          cursor += tag === 'backup' ? -duration : duration;

          if (cursor < -0.01)
            throw Error('MusicXML backup moves before the measure start.');

          cursor = Math.max(0, cursor);
          furthest = Math.max(furthest, cursor);
          continue;
        }

        if (tag === 'direction' || tag === 'sound') {
          const sound = tag === 'sound' ? element : child(element, 'sound');
          const offset = toTicks(readNumber(sound ? child(sound, 'offset') ?? child(element, 'offset') : child(element, 'offset'), 0));
          const tick = Math.max(0, Math.round(measureStart + cursor + offset));
          const bpm = tempoFromDirection(element, sound);

          if (bpm !== undefined) {
            if (bpm >= MIN_BPM && bpm <= MAX_BPM) tempos.push({ tick, bpm });
            else warnings.add(`Tempo outside ${MIN_BPM}–${MAX_BPM} BPM was ignored.`);
          }

          const velocity = dynamicVelocity(sound?.getAttribute('dynamics')) ??
            children(element, 'direction-type').map(markedVelocity).find(value => value !== undefined);
          if (velocity !== undefined)
            dynamics.push({ tick, staff: text(child(element, 'staff')), velocity });

          if (sound) {
            // Playback changes declared on a part's MIDI instrument. Multiple
            // independent instruments inside one part remain a track-level approximation.
            const instruments = children(sound, 'midi-instrument');
            const change: ImportedSound = instruments.length ? instrumentSound(instruments[0]) : {};
            const legacyPan = sound.getAttribute('pan');
            if (change.pan === undefined && legacyPan !== null && legacyPan.trim() && Number.isFinite(Number(legacyPan)))
              change.pan = limitValue('pan', Number(legacyPan) * 100 / 90);
            for (const parameter of ['volume', 'pan'] as const) {
              const value = change[parameter];
              if (value !== undefined) {
                automation.push({ parameter, tick, value, curve: 'step' });
                if (++automationCount > MAX_AUTOMATION_POINTS)
                  throw Error('MusicXML exceeds the automation point limit (20,000).');
              }
            }
            if (instruments.length > 1)
              warnings.add('Multiple MIDI-instrument sound changes in one part use the first instrument.');
          }

          if (sound && ['dacapo', 'dalsegno', 'tocoda', 'fine'].some(name => sound.hasAttribute(name)))
            warnings.add('Da capo, dal segno, coda and fine jumps are not expanded.');
          if (sound?.hasAttribute('time-only'))
            warnings.add('Pass-specific sound instructions are not interpreted.');

          continue;
        }

        if (tag !== 'note')
          continue;

        if (child(element, 'grace')) {
          warnings.add('Grace notes were skipped.');
          continue;
        }

        const duration = toTicks(readNumber(child(element, 'duration'), 0));
        const chord = Boolean(child(element, 'chord'));
        const start = chord ? chordStart : cursor;

        if (duration <= 0)
          throw Error('A MusicXML note or rest has no positive duration.');

        if (!chord) {
          chordStart = cursor;
          cursor += duration;
        }

        furthest = Math.max(furthest, start + duration, cursor);

        if (child(element, 'rest'))
          continue;

        if (child(element, 'cue')) {
          warnings.add('Cue notes are silent and were not imported as sounding notes.');
          continue;
        }

        const pitchElement = child(element, 'pitch');
        const unpitchedElement = child(element, 'unpitched');
        const instrument = child(element, 'instrument');
        const drumKey = definition.drumKeys.get(instrument?.getAttribute('id') ?? '');
        const written = pitchElement ? pitch(pitchElement) : null;
        const staff = text(child(element, 'staff')) || '1';
        const shift = state.staffTranspose.get(staff) ?? state.transpose;
        const key = unpitchedElement ? drumKey : written ? written.key + shift : undefined;

        if (key === undefined || !Number.isInteger(key) || key < 0 || key > 127) {
          warnings.add('Notes with unsupported pitch or unmapped percussion were skipped.');
          continue;
        }

        pitched ||= Boolean(pitchElement);
        unpitched ||= Boolean(unpitchedElement);

        const absoluteStart = Math.round(measureStart + start);
        const absoluteEnd = Math.round(measureStart + start + duration);
        const note = makeNote(key, absoluteStart, Math.max(1, absoluteEnd - absoluteStart), 90);
        const voiceName = text(child(element, 'voice')) || '1';
        const voice = Number(voiceName);
        note.notation = {};

        if (written && !shift)
          note.notation.spelling = written.spelling;

        if (Number.isInteger(voice) && voice >= 0 && voice <= 32)
          note.notation.voice = voice;

        const notation = child(element, 'notations');
        const velocity = dynamicVelocity(element.getAttribute('dynamics')) ?? (notation ? markedVelocity(notation) : undefined);
        noteDynamics.set(note.id, { staff, velocity });
        if (element.hasAttribute('time-only'))
          warnings.add('Pass-specific note instructions are not interpreted.');
        if (element.hasAttribute('attack') || element.hasAttribute('release') || notation && child(notation, 'articulations'))
          warnings.add('Articulations and performance attack/release offsets are not interpreted; written note timing is retained.');
        const ties = [...children(element, 'tie'), ...(notation ? children(notation, 'tied') : [])];
        const tieStart = ties.some(tie => tie.getAttribute('type') === 'start');
        const tieStop = ties.some(tie => tie.getAttribute('type') === 'stop');
        const tieId = `${staff}:${voiceName}:${key}`;
        const previous = activeTies.get(tieId);

        if (tieStop && previous && Math.abs(previous.start + previous.duration - note.start) <= 1) {
          previous.duration = note.start + note.duration - previous.start;

          if (!tieStart)
            activeTies.delete(tieId);
        } else {
          notes.push(note);
          noteCount++;

          if (noteCount > MAX_IMPORT_NOTES)
            throw Error('Imported score exceeds 20,000 notes.');

          if (tieStop)
            warnings.add('Some tie endings could not be matched.');

          if (tieStart)
            activeTies.set(tieId, note);
        }
      }

      const expected = state.meter ? PPQ * 4 * state.meter[0] / state.meter[1] : 0;
      const pickup = measure.getAttribute('implicit') === 'yes' ||
        (measureIndex === 0 && furthest > 0 && furthest < expected);

      if (expected > 0 && furthest > expected + 1)
        overfullMeasures++;

      measureStart += Math.max(sharedLengths?.[measureIndex] ?? 0, measureLength(furthest, state.meter, pickup));
      if (measureStart > MAX_PROJECT_TICKS)
        throw Error('The score timeline exceeds the project timing limit.');
    }

    if (overfullMeasures)
      warnings.add(`${definition.name}: ${overfullMeasures} measure(s) exceed their written time signature. Check rhythm and timing against the source.`);

    if (activeTies.size)
      warnings.add('Some ties have no ending in the imported score.');

    if (pitched && unpitched)
      throw Error('Mixed pitched and unpitched notes in a single MusicXML part are not supported.');

    // Earlier parts take precedence when the same conductor marking is
    // repeated in several staves. Within one part the last event wins.
    const localTempos = new Map(tempos.map(change => [change.tick, change.bpm]));
    for (const [tick, bpm] of localTempos) {
      if (!tempoByTick.has(tick)) tempoByTick.set(tick, bpm);
      else if (tempoByTick.get(tick) !== bpm) warnings.add('Conflicting tempo marks at the same tick; the first part takes precedence.');
    }

    sourceDuration = Math.max(sourceDuration, Math.round(measureStart));
    applyDynamics(notes, noteDynamics, dynamics);
    notes.sort((left, right) => left.start - right.start);

    if (notes.length) {
      const settings = importedControls(sortedPoints(automation), definition.sound);
      parts.push({
        ...settings,
        name: definition.name,
        notes,
        percussion: unpitched || (!pitched && definition.percussion),
        program: definition.program,
        ...(definition.bankMSB !== undefined ? { bankMSB: definition.bankMSB, bankLSB: definition.bankLSB } : {}),
        duration: Math.max(Math.round(measureStart), ...settings.automation.map(point => point.tick + 1))
      });
    }
  }

  if (!parts.length)
    throw Error('No supported notes were found in the MusicXML.');

  const work = child(root, 'work');
  const title = text(work ? child(work, 'work-title') : undefined) || text(child(root, 'movement-title')) || 'Imported score';

  const meter = meterByTick.get(0);
  const keySignature = keyByTick.get(0);
  if (meter && (sharedLengths?.[0] ?? 0) > 0 && (sharedLengths?.[0] ?? 0) < PPQ * 4 * meter[0] / meter[1])
    warnings.add('The score starts with a pickup. Its sounding timing is retained, but the project uses full-length bars.');
  const { meterChanges, ignored } = importedMeterMap(meter ?? [4, 4], [...meterByTick].map(([tick, timeSignature]) => ({ tick, timeSignature })), sourceDuration);
  if (ignored)
    warnings.add('Some time signatures do not align with supported full-measure boundaries. Their note timing is preserved; verify the bar lines.');
  if ([...keyByTick.values()].some(value => value !== keySignature))
    warnings.add('Later key signature changes are not displayed; sounding pitches are preserved.');

  return {
    title,
    parts,
    warnings: [...warnings],
    meter,
    meterChanges,
    keySignature,
    tempos: [...tempoByTick].map(([tick, bpm]) => ({ tick, bpm })).sort((left, right) => left.tick - right.tick),
    duration: sourceDuration
  };
}
