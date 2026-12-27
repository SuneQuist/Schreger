export interface Command {
  keys: string[];
  action: string;
  detail?: string;
}

export interface CommandGroup {
  title: string;
  context: string;
  commands: Command[];
}

// Document existing controls rather than introducing a second shortcut system.
// Keep this reference in sync whenever the corresponding handlers change.
export const COMMAND_GROUPS: readonly CommandGroup[] = [
  {
    title: 'Transport and workspace',
    context: 'Both workspaces. Shortcuts do not apply while typing in text fields; undo and redo require playback to be stopped or paused.',
    commands: [
      {
        keys: ['Space'],
        action: 'Play or pause',
        detail: 'Enable audio first. Works even with a note, section or toolbar button selected. Text entry and modal dialogs retain their own keys; Enter activates a focused button.'
      },
      { keys: ['Ctrl', 'Space'], action: 'Stop and return to the beginning' },
      { keys: ['Voice'], action: 'Record a microphone take', detail: 'Choose Add to arrangement to save a take with the project. On mobile, open Settings → Soundboard.' },
      { keys: ['Panic'], action: 'Silence all audio channels without rewinding', detail: 'Cancels an active WAV export. Find it in View, or Settings → Application → View on mobile.' },
      { keys: ['Ctrl', '←'], action: 'Switch to Arrangement' },
      { keys: ['Ctrl', '→'], action: 'Switch to Instrument' },
      { keys: ['Ctrl', 'Z'], action: 'Undo the last edit', detail: 'Soundboard knob edits undo during playback; changes to notes, timing or automation pause playback.' },
      { keys: ['Ctrl', 'Shift', 'Z'], action: 'Redo the last undone edit', detail: 'Soundboard knob edits redo during playback; changes to notes, timing or automation pause playback.' },
      { keys: ['Loop button'], action: 'Enable or disable looping', detail: 'Works in Arrangement and Instrument on desktop, tablet and phone; the active range is tinted only in the bar ruler.' },
      { keys: ['View', 'Metronome'], action: 'Enable or disable the audible beat reference', detail: 'Desktop only; not part of the project or exported audio.' }
    ]
  },
  {
    title: 'Arrangement',
    context: 'Arrangement workspace. Section editing requires playback to be paused or stopped.',
    commands: [
      { keys: ['Duplicate track button'], action: 'Copy the selected instrument, notes and sound settings', detail: 'The copy is independent and can use another instrument. Available in both workspaces.' },
      { keys: ['Click ruler'], action: 'Seek to the clicked time' },
      { keys: ['Drag ruler'], action: 'Set a loop region', detail: 'Works with mouse or touch; the region snaps to beats.' },
      { keys: ['Ctrl', 'Left-click'], action: 'Set the playback marker without clearing selection' },
      { keys: ['Left-click section'], action: 'Select a section' },
      { keys: ['Shift', 'Left-click section'], action: 'Toggle a section in the selection' },
      { keys: ['Double-click empty lane'], action: 'Create a new section' },
      { keys: ['Double-click section'], action: 'Open its instrument editor' },
      { keys: ['Right-click section or lane'], action: 'Open arrangement actions', detail: 'Set the indicator, select all, clear selection or split at the pointer.' },
      { keys: ['Right-click instrument'], action: 'Duplicate, delete or reorder that instrument', detail: 'Works in either workspace; the last instrument cannot be deleted. Move up and Move down are available on desktop.' },
      { keys: ['Drag instrument handle'], action: 'Reorder instrument tracks', detail: 'Desktop only. Drag the handle in the instrument list; the arrangement lanes follow the same order. Undo restores the previous order.' },
      { keys: ['Alt', '↑ / ↓'], action: 'Move a focused instrument handle up or down', detail: 'Desktop only. Focus the reorder handle first. Enter on the handle opens track actions.' },
      { keys: ['Drag instrument'], action: 'Place its source in its own lane', detail: 'Start from the beginning, or continue after the preceding section when source music remains.' },
      { keys: ['Drag section centre'], action: 'Move a section' },
      {
        keys: ['Drag either section edge'],
        action: 'Shorten or extend a section',
        detail: 'Trimming changes only the played source window. Extend it to reveal the original notes again.'
      },
      { keys: ['Delete / Backspace'], action: 'Remove selected placements', detail: 'The instrument’s source notes remain available in its editor.' },
      {
        keys: ['C'],
        action: 'Split selected sections at the playback marker',
        detail: 'A split can pass through a sustained note. Adjacent sections with unchanged source and settings preserve that note’s attack.'
      },
      { keys: ['Esc'], action: 'Clear section selection' },
      { keys: ['+ Section button'], action: 'Create a section at the marker' },
      { keys: ['Drag tempo marker'], action: 'Move a BPM change', detail: 'Drag or use the arrow keys to move in sixteenths. Hold Shift for individual ticks. The opening tempo stays at the start.' },
      { keys: ['+ Audio'], action: 'Add WAV or MP3 files at the current marker', detail: 'Drop audio onto the timeline to position it. Save includes all original audio in a .schreger file.' },
      { keys: ['Drag waveform'], action: 'Move a clip or trim either edge', detail: 'Hold Shift for free movement. Click the waveform and press C to split. Right-click for precise trims.' },
      { keys: ['Click tempo marker'], action: 'Edit an existing tempo change' },
      { keys: ['Tempo at marker button'], action: 'Add or edit tempo at the playback marker' }
    ]
  },
  {
    title: 'Shared note editing',
    context: 'Instrument workspace, in Simplified and Scoresheet modes. Note editing is locked during playback.',
    commands: [
      { keys: ['Ctrl', 'A'], action: 'Select every note on the current instrument' },
      { keys: ['Ctrl', 'C'], action: 'Copy selected notes' },
      { keys: ['Ctrl', 'X'], action: 'Cut selected notes' },
      {
        keys: ['Ctrl', 'V'],
        action: 'Paste at the playback marker',
        detail: 'Existing notes take priority; very short copies are skipped.'
      },
      { keys: ['Ctrl', 'D'], action: 'Duplicate selected notes' },
      { keys: ['Actions', 'Octave down / Octave up'], action: 'Move selected notes by one octave', detail: 'Pitched instruments only. All selected notes move together by 12 semitones, retaining timing and velocities. A move outside MIDI pitches 0–127 or into another note is rejected.' },
      {
        keys: ['Delete / Backspace'],
        action: 'Delete selected notes',
        detail: 'Deletes all selected IDs in the instrument workspace, including notes outside the viewport.'
      },
      { keys: ['Esc'], action: 'Clear note selection', detail: 'Also cancels an active grid gesture.' },
      {
        keys: ['← / →'],
        action: 'Move the keyboard cursor in time',
        detail: 'Focus the note grid or a score measure first.'
      },
      { keys: ['↑ / ↓'], action: 'Move the cursor between pitches or rows' },
      { keys: ['Enter'], action: 'Create or select a note at the keyboard cursor' },
      { keys: ['Shift', 'Enter'], action: 'Toggle an existing note in the selection' },
      { keys: ['Ctrl', 'Enter'], action: 'Seek to the keyboard cursor' },
      { keys: ['Ctrl', 'Left-click'], action: 'Seek without placing a note' },
      { keys: ['Shift', 'Left-click note'], action: 'Toggle a note in the selection' },
      { keys: ['Shift', 'Drag note or edge'], action: 'Move or resize notes without grid snapping', detail: 'Keep Shift held while dragging. The resulting position is still rounded to one MIDI tick.' },
      { keys: ['Velocity'], action: 'Set an exact velocity for the selection', detail: 'Zero is silent. New notes start at 100. Mixed selections show Mixed.' },
      { keys: ['Drag velocity bar'], action: 'Raise or lower the selected notes together', detail: 'Shift-click bars to add or remove notes. Drag across empty lane space to select a range. Use Up or Down for one step, Shift for ten.' },
      { keys: ['Draw', 'Alt + drag'], action: 'Paint velocity across notes', detail: 'A selection limits painting to its notes. Escape cancels a drag. Changes affect upcoming attacks during playback.' },
      { keys: ['Right-click unselected note'], action: 'Delete the clicked note', detail: 'An unselected note is deleted immediately; other selected notes are preserved.' },
      { keys: ['Right-click a note in a multi-selection'], action: 'Open group note actions', detail: 'Choose Close gaps (backward) to move later simultaneous-onset groups next to the preceding group without changing note durations. Collisions with unselected notes block the move.' },
      { keys: ['Actions', 'Close gaps'], action: 'Remove gaps between selected chords', detail: 'Works with mouse or touch. The first onset stays fixed; later selected chords slide back to the preceding selected chord end.' },
      { keys: ['Right-click empty grid or staff'], action: 'Open navigation and selection actions', detail: 'Set the indicator, select all, clear selection or—when multiple notes are selected—close their gaps.' }
    ]
  },
  {
    title: 'Simplified editor',
    context: 'Piano roll, percussion, tablature, strings, melodic and mallet layouts.',
    commands: [
      { keys: ['Left-click empty grid'], action: 'Clear selection or place a note', detail: 'A blank click after selecting existing notes clears the selection; drawing consecutive new notes still takes one click each.' },
      { keys: ['Left-click note'], action: 'Select or preview a note' },
      { keys: ['Click pitch or row label'], action: 'Preview its sound' },
      { keys: ['Click grid ruler'], action: 'Set the playback marker', detail: 'All and Ghosts follow arrangement time, including gaps. Track uses the selected instrument’s placed source.' },
      { keys: ['Shift', 'Left-drag'], action: 'Add notes inside a selection rectangle' },
      { keys: ['Drag note centre'], action: 'Move a note or selected group', detail: 'Move horizontally or vertically; group intervals stay intact in a pitch grid.' },
      { keys: ['Drag left edge'], action: 'Change the start while preserving the end' },
      { keys: ['Drag right edge'], action: 'Change the end while preserving the start' },
      {
        keys: ['Drag selected edge'],
        action: 'Resize all selected notes',
        detail: 'Explicit edits trim intersecting unselected notes on the same lane.'
      }
    ]
  },
  {
    title: 'Scoresheet',
    context: 'A4 score editor for the selected instrument.',
    commands: [
      { keys: ['Left-click empty staff'], action: 'Clear selection or insert a score note', detail: 'A blank click after selecting existing notes clears the selection; adding consecutive new notes still takes one click each.' },
      { keys: ['Left-click note'], action: 'Select a note' },
      {
        keys: ['Drag note vertically'],
        action: 'Change pitch',
        detail: 'Not available for percussion notation.'
      },
      {
        keys: ['Apply length / velocity / accidental'],
        action: 'Edit the selected note',
        detail: 'Explicit edits use selected-note collision priority.'
      },
      { keys: ['‹ / › page buttons'], action: 'Go to the previous or next page' },
      { keys: ['Page number field'], action: 'Jump directly to a page' },
      { keys: ['Middle-mouse drag'], action: 'Pan the paper horizontally and vertically' }
    ]
  },
  {
    title: 'Zoom and panels',
    context: 'Arrangement and instrument viewports; panel resize handles.',
    commands: [
      { keys: ['Ctrl', 'Mouse wheel'], action: 'Zoom around the mouse pointer' },
      {
        keys: ['+ / ='],
        action: 'Zoom in',
        detail: 'Focus the desired musical viewport first. Numpad + also works.'
      },
      {
        keys: ['−'],
        action: 'Zoom out',
        detail: 'Focus the desired musical viewport first. Numpad − also works.'
      },
      { keys: ['0'], action: 'Reset focused viewport to 100%', detail: 'In Scoresheet, 100% fits the entire A4 page.' },
      { keys: ['Click zoom percentage'], action: 'Reset that view to 100%', detail: 'Scoresheet zoom is independent of the simplified editor.' },
      { keys: ['Drag panel divider'], action: 'Resize the instrument panel' },
      { keys: ['← / →'], action: 'Resize a focused panel divider' }
    ]
  },
  {
    title: 'Timeline overview',
    context: 'The strip below the keyboard/drum grid browses the timeline without changing playback position. Arrangement retains Fit and Follow beside zoom.',
    commands: [
      { keys: ['Drag overview'], action: 'Browse the full timeline' },
      { keys: ['Page Up / Page Down'], action: 'Previous / next distinct note start', detail: 'The bracket keys are alternatives.' },
      { keys: ['Shift', 'Page Up / Page Down'], action: 'Previous / next populated section (skip whole empty bars)' },
      { keys: ['Fit'], action: 'Fit the occupied bar range, including long compositions' },
      { keys: ['Follow'], action: 'Resume following the playback marker after browsing' }
    ]
  },
  {
    title: 'Realistic performance',
    context: 'Open Realistic in the Instrument workspace, or from mobile Instrument settings. Takes are not added automatically.',
    commands: [
      { keys: ['Tap or hold'], action: 'Play a key, string position, mallet bar or drum pad' },
      { keys: ['Labeled computer keys'], action: 'Play keyboard, mallet or drum surfaces' },
      { keys: ['Record'], action: 'Capture a temporary take from the current marker' },
      { keys: ['Count-in'], action: 'Hear one bar of clicks before recording starts' },
      { keys: ['Backing'], action: 'Record alongside Track, Ghosts or All' },
      { keys: ['Connect MIDI'], action: 'Play with available MIDI inputs, including velocity and sustain' },
      { keys: ['Overdub'], action: 'Add another pass to an unaccepted take without modifying the project' },
      { keys: ['Finish recording'], action: 'End the take, including currently held notes' },
      { keys: ['Listen'], action: 'Review the take alone or with the chosen backing tracks' },
      { keys: ['Quantize'], action: 'Optionally align the recorded timing to a musical grid' },
      { keys: ['Keep recording'], action: 'Insert the take as one undoable edit' },
      { keys: ['Discard'], action: 'Remove the temporary take without changing the project' }
    ]
  },
  {
    title: 'Soundboard',
    context: 'Open the Soundboard from Arrangement or instrument settings. Sound is analyzed locally.',
    commands: [
      { keys: ['Space'], action: 'Play or pause the composition inside the Soundboard' },
      { keys: ['Ctrl', 'Space'], action: 'Stop and rewind' },
      { keys: ['Volume'], action: 'Boost an instrument or section up to 200% (+6.02 dB)', detail: '100% is unity gain. The volume automation lane remains independent.' },
      { keys: ['Shaping'], action: 'Choose a second preset for repeated notes or harder attacks', detail: 'Pause to set up variation for the whole instrument. Choose matching recordings in the same SoundFont.' },
      { keys: ['Effects'], action: 'Adjust Tape, Amp and Body on this instrument', detail: 'The settings apply to all its sections before the master effects.' },
      { keys: ['Realism preset'], action: 'Apply an instrument preset in Effects', detail: 'Pause and apply the suggested preset or choose another. Apply suggestions to unset tracks skips tracks with existing effects or performance settings.' },
      { keys: ['Natural'], action: 'Add repeatable performance variation', detail: 'Pause and open Effects. Natural sets small timing, velocity, pitch, tone and envelope changes. Off restores the written notes.' },
      { keys: ['Noise level'], action: 'Add pick, hammer, breath or bow texture', detail: 'In Effects, choose a source and turn up Noise level. Brightness and Noise tail shape the sound.' },
      { keys: ['Recording'], action: 'Add recording character to the mix', detail: 'In Master, adjust tape speed variation, hiss, microphone tone, crosstalk and room reflections.' },
      { keys: ['Master'], action: 'Monitor the whole mix and adjust its gain, saturation and body resonance', detail: 'WAV includes the processed mix. MIDI and MusicXML keep the main preset and limited controller values.' },
      { keys: ['Drag knob'], action: 'Adjust a sound parameter vertically', detail: 'Hear changes during playback for the chosen instrument or section. Automated parameters still follow their lanes; Volume scales its lane.' },
      { keys: ['Shift', 'Drag knob'], action: 'Make a finer sound adjustment' },
      { keys: ['Arrow keys'], action: 'Adjust a focused knob by one step' },
      { keys: ['Double-click knob value'], action: 'Reset that knob to its standard value' },
      { keys: ['Enter on knob value'], action: 'Reset the focused value to its standard value' },
      { keys: ['Click backdrop or X'], action: 'Close the Soundboard without stopping playback' },
      { keys: ['Esc'], action: 'Dismiss the Soundboard' }
    ]
  },
  {
    title: 'Soundboard automation',
    context: 'Edit the selected instrument’s controller points in the Automation tab while paused.',
    commands: [
      { keys: ['Click'], action: 'Select an existing automation point or add one on empty space' },
      { keys: ['Shift', 'Click'], action: 'Toggle a control point in the selection' },
      { keys: ['Shift', 'Drag'], action: 'Add points inside a selection rectangle', detail: 'The Select toggle provides the same selection mode on touchscreens.' },
      { keys: ['Drag selected points'], action: 'Move the selected group without replacing another point' },
      { keys: ['Ctrl', 'A'], action: 'Select all points in the current automation lane' },
      { keys: ['Delete / Backspace'], action: 'Delete selected automation points' },
      { keys: ['Ctrl', 'Y'], action: 'Redo inside the Soundboard' }
    ]
  },
  {
    title: 'Instrument picker',
    context: 'Searchable instrument selectors in the editor and score importer.',
    commands: [
      { keys: ['Click / type'], action: 'Search instruments by name, library or bank/program' },
      { keys: ['↑ / ↓'], action: 'Navigate matching instruments' },
      { keys: ['Enter'], action: 'Choose the highlighted instrument' },
      { keys: ['Esc'], action: 'Close the results' }
    ]
  },
  {
    title: 'Touch editing',
    context: 'Phones and tablets. Edit by default; use Select for groups, or Pan and drag to navigate.',
    commands: [
      { keys: ['Tap or drag'], action: 'Create, move or resize notes and sections' },
      { keys: ['Select'], action: 'Toggle selections; drag a rectangle in the simplified editor' },
      { keys: ['Pan', 'Drag'], action: 'Scroll horizontally or vertically with one finger without editing' },
      { keys: ['Two-finger drag'], action: 'Pan a music viewport without editing' },
      { keys: ['Undo / Redo icons'], action: 'Undo or redo an edit from the mobile header' },
      { keys: ['Pinch'], action: 'Zoom around the midpoint of two fingers' },
      { keys: ['Tap ruler'], action: 'Set the playback marker' },
      { keys: ['Arrangement', 'Meter'], action: 'Change the time signature at the marker’s bar; Reset meter removes a change' },
      { keys: ['Long-press note or section'], action: 'Open contextual editing actions' },
      { keys: ['Long-press empty grid'], action: 'Set the marker and open note actions' },
      { keys: ['Actions'], action: 'Show operations for the selected notes or arrangement sections' },
      { keys: ['Split at marker'], action: 'Split a selected note into two notes if both are at least 1/32 long' },
      { keys: ['Place at marker'], action: 'Place an instrument section without dragging from the sidebar' },
      { keys: ['Instrument dropdown'], action: 'Select the active track; use +, Copy or − to manage tracks' },
      { keys: ['Track / Ghost / All'], action: 'Choose the same listening scope as desktop' },
      { keys: ['Tablet sidebar'], action: 'Show or hide the instrument list without changing the current editor' },
      { keys: ['Soundboard icon'], action: 'Open the selected instrument’s Soundboard' },
      { keys: ['Settings'], action: 'Open Project, Arrangement, Instrument, Sound or Application settings' },
      { keys: ['Return to beginning'], action: 'Seek to the start without starting paused playback' },
      { keys: ['Four-diamond button'], action: 'Open the music theory reference on mobile' }
    ]
  },
  {
    title: 'Harmony and rhythm',
    context: 'Instrument editor, when playback is paused. Generated notes use the shared editable note model.',
    commands: [
      { keys: ['Chords'], action: 'Build chords, arpeggios or a shared progression for one or more instruments' },
      { keys: ['Rhythm'], action: 'Generate a basic beat for a General MIDI drum kit' },
      { keys: ['Use progression'], action: 'Create a chord sequence from a key and progression preset' },
      { keys: ['Insert notes'], action: 'Add generated music at the marker while preserving existing notes' }
    ]
  },
  {
    title: 'Project and instrument controls',
    context: 'Top toolbar, instrument panel and workspace.',
    commands: [
      { keys: ['New / Open / Save'], action: 'Create, open or download a Schreger project' },
      {
        keys: ['Import / Drop file'],
        action: 'Import MIDI, MusicXML, MXL, PDF or a score image',
        detail: 'Open as a new composition with source settings, or insert at the marker. PDF and images require optional recognition assets.'
      },
      { keys: ['Export'], action: 'Export MIDI, MusicXML or WAV', detail: 'Include Schreger project adds an editable copy to one MIDI or MusicXML export, including muted tracks and unused notes. SoundFonts stay separate. Choose Import to restore the copy or read the standard score.' },
      { keys: ['+ / − instrument buttons'], action: 'Add or remove an instrument track' },
      { keys: ['Double-click instrument'], action: 'Open its editor' },
      { keys: ['M / S buttons'], action: 'Mute or solo an instrument' },
      { keys: ['G button'], action: 'Toggle an instrument as a read-only ghost reference' },
      { keys: ['Track / Ghosts / All'], action: 'Listen to the selected track, selected plus ghosted tracks, or the normal composition' },
      { keys: ['Note Actions'], action: 'Set or adjust velocity, quantize starts or humanize selected notes' },
      { keys: ['SoundFont libraries'], action: 'Import or manage SF2 / SF3 instrument libraries' },
      { keys: ['View'], action: 'Change appearance and view settings' },
      { keys: ['View', 'About Schreger'], action: 'View version, source link and third-party credits' },
      { keys: ['Book icon'], action: 'Open the searchable music theory reference' },
      { keys: ['Recovery'], action: 'Create or restore local project checkpoints' },
      { keys: ['Offline'], action: 'Check offline assets and local storage' }
    ]
  }
];

function normalize(text: string): string {
  return text.toLowerCase()
    .replace(/⌘|\bcommand\b|\bcmd\b|\bcontrol\b/g, 'ctrl')
    .replace(/\bescape\b/g, 'esc')
    .replace(/←/g, ' left ')
    .replace(/→/g, ' right ')
    .replace(/↑/g, ' up ')
    .replace(/↓/g, ' down ')
    .replace(/−/g, '-')
    .replace(/\+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function searchCommands(query: string): CommandGroup[] {
  // Preserve a standalone + so searching for the zoom key is useful as well.
  const terms = normalize(query).split(' ').filter(Boolean);
  const plusOnly = query.trim() === '+';

  return COMMAND_GROUPS.flatMap(group => {
    const commands = group.commands.filter(command => {
      if (plusOnly)
        return command.keys.some(key => key.includes('+'));

      const text = normalize([
        group.title, group.context, ...command.keys, command.action, command.detail ?? ''
      ].join(' '));

      const keyWords: string[] = normalize(command.keys.join(' ')).match(/[a-z0-9]+/g) ?? [];

      return terms.every(term => {
        // A single-letter shortcut must match the key, not letters in prose.
        if (/^[a-z0-9]$/.test(term))
          return keyWords.includes(term);

        return text.includes(term);
      });
    });

    return commands.length ? [{ ...group, commands }] : [];
  });
}
