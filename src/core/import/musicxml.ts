import { makeNote, PPQ, type Note, type TempoChange } from '../project';
import { pitchFromSpelling } from '../notation/pitch';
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
  percussion: boolean;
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
      const key = readNumber(child(instrument, 'midi-unpitched'), 0) - 1;
      const channel = readNumber(child(instrument, 'midi-channel'), 0);
      const program = readNumber(child(instrument, 'midi-program'), 0) - 1;

      if (Number.isInteger(key) && key >= 0 && key <= 127) {
        definition.drumKeys.set(instrument.getAttribute('id') ?? '', key);
        definition.percussion = true;
      }

      if (channel === 10)
        definition.percussion = true;

      if (Number.isInteger(program) && program >= 0 && program <= 127)
        definition.program ??= program;
    }

    definitions.set(id, definition);
  }

  return definitions;
}

export function parseMusicXml(xml: string): ImportedScore {
  const root = parseXml(xml).documentElement;

  if (root.localName !== 'score-partwise')
    throw Error('Expected partwise MusicXML (score-partwise).');

  const definitions = readDefinitions(root);
  const warnings = new Set<string>();
  const parts: ImportedPart[] = [];
  const tempos: TempoChange[] = [];
  const scoreParts = children(root, 'part');
  let meter: [number, number] | undefined;
  let noteCount = 0;

  if (!scoreParts.length || scoreParts.length > MAX_IMPORT_PARTS)
    throw Error('Score must contain between 1 and 64 parts.');

  for (const scorePart of scoreParts) {
    const id = scorePart.getAttribute('id') ?? '';
    const definition = definitions.get(id) ?? { name: id || 'Part', drumKeys: new Map<string, number>(), percussion: false, program: undefined };
    const notes: Note[] = [];
    const activeTies = new Map<string, Note>();
    let divisions = 1;
    let measureStart = 0;
    let currentMeter: [number, number] | undefined;
    let transpose = 0;
    let pitched = false;
    let unpitched = false;
    let overfullMeasures = 0;

    for (const measure of children(scorePart, 'measure')) {
      let cursor = 0;
      let furthest = 0;
      let chordStart = 0;

      for (const element of Array.from(measure.childNodes).filter((node): node is Element => node.nodeType === 1)) {
        const tag = element.localName;

        if (tag === 'attributes') {
          divisions = readNumber(child(element, 'divisions'), divisions);

          if (!Number.isInteger(divisions) || divisions <= 0 || divisions > 1000000)
            throw Error('Invalid MusicXML divisions.');

          const time = child(element, 'time');

          if (time) {
            const beats = readNumber(child(time, 'beats'), 0);
            const beatType = readNumber(child(time, 'beat-type'), 0);

            if (Number.isInteger(beats) && beats >= 1 && beats <= 12 && [2, 4, 8, 16].includes(beatType)) {
              currentMeter = [beats, beatType];
              meter ??= currentMeter;

              if (meter[0] !== beats || meter[1] !== beatType)
                warnings.add('Meter changes are retained as absolute musical ticks, not project meter changes.');
            } else {
              warnings.add('Unsupported time signature; measure length inferred from notes.');
              currentMeter = undefined;
            }
          }

          const transposition = child(element, 'transpose');

          if (transposition) {
            transpose = readNumber(child(transposition, 'chromatic'), 0) + 12 * readNumber(child(transposition, 'octave-change'), 0);

            if (!Number.isInteger(transpose))
              throw Error('Microtonal transposition is not supported.');
          }

          continue;
        }

        const toTicks = (value: number) => value * PPQ / divisions;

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

        if (tag === 'direction' && parts.length === 0) {
          const sound = child(element, 'sound');
          const bpm = Number(sound?.getAttribute('tempo'));
          const offset = toTicks(readNumber(child(element, 'offset'), 0));

          if (bpm >= 30 && bpm <= 300)
            tempos.push({ tick: Math.max(0, Math.round(measureStart + cursor + offset)), bpm });

          continue;
        }

        if (tag === 'barline' && (child(element, 'repeat') || child(element, 'ending')))
          warnings.add('Repeat signs and alternate endings are not expanded.');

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

        const pitchElement = child(element, 'pitch');
        const unpitchedElement = child(element, 'unpitched');
        const instrument = child(element, 'instrument');
        const drumKey = definition.drumKeys.get(instrument?.getAttribute('id') ?? '');
        const written = pitchElement ? pitch(pitchElement) : null;
        const key = unpitchedElement ? drumKey : written ? written.key + transpose : undefined;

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
        const staff = text(child(element, 'staff')) || '1';

        note.notation = {};

        if (written && !transpose)
          note.notation.spelling = written.spelling;

        if (Number.isInteger(voice) && voice >= 0 && voice <= 32)
          note.notation.voice = voice;

        const notation = child(element, 'notations');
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

      const expected = currentMeter ? PPQ * 4 * currentMeter[0] / currentMeter[1] : 0;
      const pickup = measure.getAttribute('implicit') === 'yes' ||
        (measureStart === 0 && furthest > 0 && furthest < expected);

      if (expected > 0 && furthest > expected + 1)
        overfullMeasures++;

      measureStart += pickup ? furthest : Math.max(expected, furthest);
    }

    if (overfullMeasures)
      warnings.add(`${definition.name}: ${overfullMeasures} measure(s) exceed their written time signature. Check rhythm and timing against the source.`);

    if (activeTies.size)
      warnings.add('Some ties have no ending in the imported score.');

    if (pitched && unpitched)
      throw Error('Mixed pitched and unpitched notes in a single MusicXML part are not supported.');

    if (notes.length) {
      parts.push({
        name: definition.name,
        notes,
        percussion: unpitched || (!pitched && definition.percussion),
        program: definition.program,
        duration: Math.round(measureStart)
      });
    }
  }

  if (!parts.length)
    throw Error('No supported notes were found in the MusicXML.');

  const work = child(root, 'work');
  const title = text(work ? child(work, 'work-title') : undefined) || text(child(root, 'movement-title')) || 'Imported score';

  return {
    title,
    parts,
    warnings: [...warnings],
    meter,
    tempos,
    duration: Math.max(...parts.map(part => part.duration))
  };
}
