import { PPQ, barTicks, type Note, type Project, type Track } from '../core/project';
import { buildScore, DURATIONS, type ScoreSegment } from '../core/notation/measure';
import { clefFor, drumSpelling, KEY_SIGNATURES, spellPitch } from '../core/notation/pitch';
import { TempoMap } from '../core/tempo';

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

  if (patch.isDrum) {
    const keys = [...new Set(track.notes.map(note => note.key))];

    for (const key of keys) {
      const id = drumId(partId, key);

      instruments.push(`<score-instrument id="${id}"><instrument-name>Drum ${key}</instrument-name></score-instrument>`);
      midi.push(`<midi-instrument id="${id}"><midi-channel>10</midi-channel><midi-unpitched>${key + 1}</midi-unpitched></midi-instrument>`);
    }
  } else {
    const id = `${partId}-I1`;
    const channel = [1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 12, 13, 14, 15, 16][index % 15];
    const bank = patch.bankMSB * 128 + patch.bankLSB + 1;

    instruments.push(`<score-instrument id="${id}"><instrument-name>${escapeXml(patch.name)}</instrument-name></score-instrument>`);
    midi.push(`<midi-instrument id="${id}"><midi-channel>${channel}</midi-channel><midi-bank>${bank}</midi-bank><midi-program>${patch.program + 1}</midi-program></midi-instrument>`);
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

export function exportMusicXml(project: Project): string {
  const tempo = new TempoMap(project);
  const measureTicks = barTicks(project);
  const signature = project.keySignature ?? 'C';
  const [numerator, denominator] = project.timeSignature;
  const parts: string[] = [];
  const definitions: string[] = [];

  project.tracks.forEach((track, index) => {
    const partId = `P${index + 1}`;
    const score = buildScore(track.notes, measureTicks, project.bars);
    const measures: string[] = [];

    definitions.push(partDefinition(track, partId, index));

    for (const measure of score.measures) {
      const contents: string[] = [];

      if (measure.index === 0) {
        contents.push(`<attributes><divisions>${PPQ}</divisions><key><fifths>${fifths(signature)}</fifths></key><time><beats>${numerator}</beats><beat-type>${denominator}</beat-type></time><clef>${clefXml(track)}</clef></attributes>`);
      }

      // Tempo directions are measured from the beginning of each measure.
      if (index === 0) {
        for (const point of tempo.points.filter(point => point.tick >= measure.start && point.tick < measure.start + measure.duration)) {
          const offset = point.tick - measure.start;

          contents.push(`<direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${point.bpm}</per-minute></metronome></direction-type><offset>${offset}</offset><sound tempo="${point.bpm}"/></direction>`);
        }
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

  return `<?xml version="1.0" encoding="UTF-8"?>\n<score-partwise version="4.0">\n<work><work-title>${escapeXml(project.name)}</work-title></work>\n<part-list>${definitions.join('\n')}</part-list>\n${parts.join('\n')}\n</score-partwise>\n`;
}
