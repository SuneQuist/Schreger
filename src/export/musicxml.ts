import { projectField, projectPayload } from '../core/embedded-project';
import { MAX_XML_BYTES } from '../core/import/types';
import { baseValue, DEFAULT_VOLUME_CONTROL, exportMidiVolume, hasAutomation, sampledAutomation } from '../core/automation';
import { PPQ, barTicks, barBoundaries, meterForBar, type Note, type Project, type Track } from '../core/project';
import { buildScore, DURATIONS, type ScoreSegment } from '../core/notation/measure';
import { clefFor, drumSpelling, KEY_SIGNATURES, spellPitch } from '../core/notation/pitch';
import { TempoMap } from '../core/tempo';
import { arrangedNotes, renderTrackSections } from '../core/arrangement-render';

function escapeXml(value: string): string {
  return value.replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;'
  })[character] ?? character);
}

function fifths(signature: string): number {
  const index = KEY_SIGNATURES.findIndex(key => key === signature);

  return index < 0 ? 0 : index < 8 ? index : 7 - index;
}

function clefXml(track: Track): string {
  const clef = clefFor(track.instrument);

  if (clef === 'bass') return '<sign>F</sign><line>4</line>';
  if (clef === 'alto') return '<sign>C</sign><line>3</line>';
  if (clef === 'percussion') return '<sign>percussion</sign>';

  return '<sign>G</sign><line>2</line>';
}

function drumId(partId: string, key: number): string {
  return `${partId}-D${key}`;
}

function partDefinition(track: Track, partId: string, index: number): string {
  const name = escapeXml(track.name);
  const patch = track.instrument;
  const instruments: string[] = [];
  const midi: string[] = [];
  const volume = exportMidiVolume(track.sound, hasAutomation(track, 'volume') ? baseValue(track.sound, 'volume') : DEFAULT_VOLUME_CONTROL);
  const sound = `<volume>${volume}</volume><pan>${track.sound.pan * .9}</pan>`;

  if (patch.isDrum) {
    const keys = [...new Set(track.notes.map(note => note.key))];

    for (const key of keys) {
      const id = drumId(partId, key);

      instruments.push(`<score-instrument id="${id}"><instrument-name>Drum ${key}</instrument-name></score-instrument>`);
      midi.push(`<midi-instrument id="${id}"><midi-channel>10</midi-channel><midi-unpitched>${key + 1}</midi-unpitched>${sound}</midi-instrument>`);
    }
  } else {
    const id = `${partId}-I1`;
    const channel = [1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 12, 13, 14, 15, 16][index % 15];
    const bank = patch.bankMSB * 128 + patch.bankLSB + 1;

    instruments.push(`<score-instrument id="${id}"><instrument-name>${escapeXml(patch.name)}</instrument-name></score-instrument>`);
    midi.push(`<midi-instrument id="${id}"><midi-channel>${channel}</midi-channel><midi-bank>${bank}</midi-bank><midi-program>${patch.program + 1}</midi-program>${sound}</midi-instrument>`);
  }

  return `<score-part id="${partId}"><part-name>${name}</part-name>${instruments.join('')}${midi.join('')}</score-part>`;
}

function pitchXml(note: Note, signature: string): string {
  const [pitch, octave] = spellPitch(note, signature).split('/');
  if (Number(octave) < 0 || Number(octave) > 9)
    throw Error(`MusicXML cannot represent pitch ${pitch}${octave} in its octave range (0–9).`);

  const accidental = pitch.slice(1);
  const alter = accidental.startsWith('#') ? accidental.length : accidental.startsWith('b') ? -accidental.length : 0;

  return `<pitch><step>${pitch[0].toUpperCase()}</step>${alter ? `<alter>${alter}</alter>` : ''}<octave>${octave}</octave></pitch>`;
}

function drumPitchXml(note: Note): string {
  const [pitch, octave] = drumSpelling(note.key).split('/');

  return `<unpitched><display-step>${pitch[0].toUpperCase()}</display-step><display-octave>${octave}</display-octave></unpitched>`;
}

function segmentXml(segment: ScoreSegment, voice: number, track: Track, partId: string, signature: string): string {
  const duration = DURATIONS.find(option => option.ticks === segment.duration);
  const types: Record<string, string> = { w: 'whole', h: 'half', q: 'quarter', '8': 'eighth', '16': '16th', '32': '32nd' };

  if (!duration)
    throw Error('Unsupported notation duration.');

  const rhythm = `<voice>${voice}</voice><type>${types[duration.glyph]}</type>${'<dot/>'.repeat(duration.dots)}`;
  const ticks = `<duration>${segment.duration}</duration>`;

  if (!segment.notes.length)
    return `<note><rest/>${ticks}${rhythm}</note>`;

  const tieTypes = [segment.tieFrom ? 'stop' : '', segment.tieTo ? 'start' : ''].filter(Boolean);
  const ties = tieTypes.map(type => `<tie type="${type}"/>`).join('');
  const notation = tieTypes.length ? `<notations>${tieTypes.map(type => `<tied type="${type}"/>`).join('')}</notations>` : '';

  return segment.notes.map((note, index) => {
    const pitch = track.instrument.isDrum ? drumPitchXml(note) : pitchXml(note, signature);
    const instrument = track.instrument.isDrum ? `<instrument id="${drumId(partId, note.key)}"/>` : '';
    const chord = index ? '<chord/>' : '';

    const dynamics = Number((note.velocity / .9).toFixed(4));

    return `<note dynamics="${dynamics}">${chord}${pitch}${ticks}${ties}${instrument}${rhythm}${notation}</note>`;
  }).join('');
}

export function exportMusicXml(project: Project, includeProject = false): string {
  const tempo = new TempoMap(project);
  const measureTicks = barTicks(project);
  const signature = project.keySignature ?? 'C';
  const boundaries = barBoundaries(project, project.bars);
  const meterBars = new Set((project.meterChanges ?? []).map(change => change.bar));
  const parts: string[] = [];
  const definitions: string[] = [];

  project.tracks.forEach((source, index) => {
    const track = { ...source, notes: arrangedNotes(source) };
    const partId = `P${index + 1}`;
    const score = buildScore(track.notes, measureTicks, project.bars, boundaries);
    const measures: string[] = [];

    definitions.push(partDefinition(track, partId, index));

    const runs = renderTrackSections(source, false);
    const controls = runs.flatMap(run => {
      const effective = run.track;
      const points = sampledAutomation({ ...effective, automation: effective.automation?.filter(point => point.parameter === 'volume' || point.parameter === 'pan') }, tempo, boundaries.at(-1) ?? 0);
      // Each placed section restores its own mixer values at its first tick.
      const initial = [
        { parameter: 'volume' as const, tick: run.start, value: exportMidiVolume(effective.sound, hasAutomation(effective, 'volume') ? baseValue(effective.sound, 'volume') : DEFAULT_VOLUME_CONTROL), curve: 'step' as const },
        { parameter: 'pan' as const, tick: run.start, value: effective.sound.pan, curve: 'step' as const }
      ];
      return [...initial, ...points.filter(point => point.tick >= run.start && point.tick < run.end).map(point => ({
        ...point, value: point.parameter === 'volume' ? exportMidiVolume(effective.sound, point.value) : point.value
      }))];
    }).sort((left, right) => left.tick - right.tick);
    let controlIndex = 0;
    const instrumentIds = track.instrument.isDrum
      ? [...new Set(track.notes.map(note => drumId(partId, note.key)))]
      : [`${partId}-I1`];

    for (const measure of score.measures) {
      const contents: string[] = [];

      const [numerator, denominator] = meterForBar(project, measure.index);

      if (measure.index === 0) {
        contents.push(`<attributes><divisions>${PPQ}</divisions><key><fifths>${fifths(signature)}</fifths></key><time><beats>${numerator}</beats><beat-type>${denominator}</beat-type></time><clef>${clefXml(track)}</clef></attributes>`);
      }

      else if (meterBars.has(measure.index)) {
        contents.push(`<attributes><time><beats>${numerator}</beats><beat-type>${denominator}</beat-type></time></attributes>`);
      }

      // Tempo directions are measured from the beginning of each measure.
      if (index === 0) {
        for (const point of tempo.points.filter(point => point.tick >= measure.start && point.tick < measure.start + measure.duration)) {
          const offset = point.tick - measure.start;

          contents.push(`<direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${point.bpm}</per-minute></metronome></direction-type><offset>${offset}</offset><sound tempo="${point.bpm}"/></direction>`);
        }
      }

      while (controlIndex < controls.length && controls[controlIndex].tick < measure.start + measure.duration) {
        const point = controls[controlIndex++];
        if (point.tick < measure.start || !instrumentIds.length)
          continue;
        const tag = point.parameter === 'volume' ? 'volume' : 'pan';
        const value = point.parameter === 'volume' ? point.value : point.value * .9;
        const instruments = instrumentIds.map(id => `<midi-instrument id="${id}"><${tag}>${Number(value.toFixed(5))}</${tag}></midi-instrument>`).join('');
        contents.push(`<sound>${instruments}<offset>${point.tick - measure.start}</offset></sound>`);
      }

      measure.voices.forEach((segments, voiceIndex) => {
        if (voiceIndex)
          contents.push(`<backup><duration>${measure.duration}</duration></backup>`);

        for (const segment of segments)
          contents.push(segmentXml(segment, measure.voiceNumbers[voiceIndex], track, partId, signature));
      });

      measures.push(`<measure number="${measure.index + 1}">\n${contents.join('\n')}\n</measure>`);
    }

    parts.push(`<part id="${partId}">\n${measures.join('\n')}\n</part>`);
  });

  // MusicXML permits application metadata in identification/miscellaneous.
  // Escape only XML text delimiters to avoid inflating JSON punctuation.
  const metadata = includeProject ? `<identification><miscellaneous><miscellaneous-field name="${projectField}">${projectPayload(project)
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</miscellaneous-field></miscellaneous></identification>\n` : '';
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<score-partwise version="4.0">\n<work><work-title>${escapeXml(project.name)}</work-title></work>\n${metadata}<part-list>${definitions.join('\n')}</part-list>\n${parts.join('\n')}\n</score-partwise>\n`;
  if (includeProject && new TextEncoder().encode(xml).length > MAX_XML_BYTES)
    throw Error('Combined MusicXML exceeds 16 MB. Save the project separately or use MIDI.');
  return xml;
}
