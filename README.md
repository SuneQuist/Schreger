# Schreger

**A free, open-source music studio for the browser.**

[![Open Schreger](https://img.shields.io/badge/Open-Schreger-26738f)](https://schreger.netlify.app/) [![License: AGPL-3.0](https://img.shields.io/badge/License-AGPL--3.0-blue)](LICENSE) [![Status: Public beta](https://img.shields.io/badge/Status-Public%20beta-777777)](https://schreger.netlify.app/)

Schreger is a place to turn musical ideas into compositions. Arrange instruments, write melodies, explore chords, record performances and shape your sound — all from your browser.

The project aims to make music creation approachable without sacrificing the freedom to experiment. It brings together the simplicity of a piano roll, the structure of sheet music and the flexibility of a small music production studio.

**No ads. No subscriptions. No mandatory accounts. Your music stays yours.**

## Get started

Visit **[schreger.netlify.app](https://schreger.netlify.app/)**. Enable audio and load the demonstration composition, or start with an empty project. Add instruments, switch between Arrangement and Instrument, and start composing.

Schreger is designed for desktop browsers, tablets and phones. A larger screen is recommended for detailed editing. Once the offline files have been successfully cached, you can continue composing without an internet connection.

## Features

### Compose and arrange

- Multi-instrument arrangement with editable, movable and splittable sections.
- Piano-roll editing with snapping, note resizing, velocity, multi-selection, copy/paste and undo/redo.
- Traditional sheet music and instrument-specific layouts, including percussion and tablature.
- Chords, chord progressions and a built-in music theory reference.
- Ghost notes, mute, solo, independent track duplication and timeline navigation.
- Tempo and meter changes, looping and playback controls.

<img width="1914" height="736" alt="Skærmbillede 2026-12-06 004522" src="https://github.com/user-attachments/assets/a8aad6c2-04cc-4cb2-ba26-0d55c734e6b1" />
<img width="1912" height="800" alt="Skærmbillede 2026-12-06 004620" src="https://github.com/user-attachments/assets/102d3d3a-857c-46ad-b998-82147117aba8" />

### Play and record

Play virtual instruments in Realistic mode or connect a compatible MIDI controller. Record a take alongside your composition, listen back, and decide whether to keep it. Recordings capture editable notes and supported MIDI controller changes rather than microphone audio.

<img width="1134" height="642" alt="image" src="https://github.com/user-attachments/assets/55720e7e-933a-4639-b65a-e5995fdaab1b" />

### Shape your sound

The Soundboard combines three panels:

| Panel | Controls |
| --- | --- |
| Sound | Volume, pan, pitch, reverb, chorus, echo and repetition |
| Shaping | Attack, decay, release, tone, resonance, glide and soft pedal |
| Automation | Time-based parameter changes with Step, Linear and Smooth transitions where applicable |

A live spectrum and waveform analyzer helps you inspect the selected instrument. GeneralUser GS provides the default instrument library; additional SF2 and SF3 SoundFonts can be imported locally. MuseScore General is available as an optional library when supplied by the installation.

<img width="1019" height="903" alt="Skærmbillede 2026-12-06 004553" src="https://github.com/user-attachments/assets/e0e1bb58-3c75-484e-acc8-571b3d25ac7b" />

## Import and export

| Format | Import | Export |
| --- | --- | --- |
| Schreger project (`.music.json`) | Yes | Yes |
| MIDI (`.mid`, `.midi`) | Yes | Yes |
| MusicXML (`.musicxml`, `.xml`) | Yes | Yes |
| Compressed MusicXML (`.mxl`) | Yes | No |
| WAV audio (`.wav`) | No | Yes |
| SoundFont (`.sf2`, `.sf3`) | Instrument libraries | No |

Use the native project format to preserve Schreger-specific sound settings, arrangement sections and automation. MIDI is useful for exchanging performances; MusicXML is useful for exchanging notation. Some notation and device-specific MIDI controllers cannot be reproduced exactly. The importer reports known compatibility limitations.

## Privacy and offline use

Schreger's application does not require an account or cloud project storage. Compositions, supported recordings and audio synthesis are handled on your device. Autosave, recovery checkpoints and imported SoundFonts use browser storage. The hosting provider may receive ordinary web requests for application assets.

The offline application is installed through the browser's service worker. Check the Offline panel before disconnecting. When an application update is ready, save your work and use **Save and reload**; you may need to close other Schreger windows first.

Browser storage is not a permanent backup. Clearing site data, changing browsers or losing a device may remove local work. Download your native project files and keep copies of any custom SoundFonts.

## Development

Schreger is built with Svelte, TypeScript and Vite. It uses SpessaSynth for SoundFont synthesis, VexFlow for score rendering, Web Audio for sound processing and browser storage for local persistence.

### Run locally

Use a supported Node.js version satisfying `package.json` (Node 22.12 or newer is recommended), npm and the repository's lockfile.

After cloning the repository, ensure the default [GeneralUser GS](https://github.com/mrbumpy409/GeneralUser-GS) bank is present at `public/soundfonts/generaluser.sf2`. If you want the optional MuseScore General library, use the compressed `.sf3` file at `public/soundfonts/musescore-general.sf3`, retaining its original license and credits.

```sh
npm ci
npm run dev
```

Open the local address printed by Vite. The synthesizer worklet is prepared automatically by the development script.

### Checks and builds

```sh
npm run check
npm test
npm run build
npm run preview
```

`npm run build` creates a local production build. Use `npm run build:release` for reviewed public distribution, following [DEPLOYMENT.md](docs/DEPLOYMENT.md) and the [release checklist](RELEASE-CHECKLIST.md). The release build uses an asset allowlist and requires a public corresponding-source URL and explicit maintainer approval. Keep private projects and unreviewed assets out of the public repository.

### Project structure

```text
src/
├── audio/          Playback, synthesis and audio processing
├── components/     Shared interface components
├── core/           Musical data, composition and notation
├── editors/        Instrument and scoresheet editors
├── export/         MIDI, MusicXML and WAV export
├── import/         File import integration
├── storage/        Local projects, libraries and offline support
├── styles/         Shared styles and responsive layouts
└── ui/             Interaction helpers and commands
public/             Application assets and third-party notices
tests/              Regression tests
scripts/            Build and setup utilities
examples/           Demonstration composition
```

## Project status

Schreger is currently in public beta. The focus is stability, musical accuracy, usability and compatibility rather than adding unnecessary complexity.

External MIDI support depends on the browser and device. Large SoundFonts may require substantial memory, and WAV export currently renders in real time with a ten-minute limit. PDF/image recognition is an optional local development feature and is not included in the initial public-release profile.

Feedback, bug reports and contributions are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md). When reporting a bug, include the application version, browser, operating system and steps to reproduce it. Only share project files and samples you have permission to share.

## License and credits

Schreger's application code is licensed under the [GNU Affero General Public License v3.0](LICENSE) (`AGPL-3.0-only`). You can use, study, modify and redistribute the software under its terms. Using Schreger does not, by itself, place your musical compositions under the AGPL.

Third-party components retain their own licenses. Special thanks to the creators and contributors of:

| Component | Purpose | License |
| --- | --- | --- |
| [SpessaSynth](https://github.com/spessasus/spessasynth_lib) and [Core](https://github.com/spessasus/spessasynth_core) | SoundFont synthesis | Apache-2.0 |
| [VexFlow](https://github.com/vexflow/vexflow) | Music notation | MIT |
| [GeneralUser GS](https://www.schristiancollins.com/generaluser.php) | Default SoundFont by S. Christian Collins | GeneralUser GS License v2.0 |
| [MuseScore General](https://ftp.osuosl.org/pub/musescore/soundfont/MuseScore_General/) | Optional SoundFont, based on FluidR3 | MIT |
| [Svelte](https://svelte.dev/), [TypeScript](https://www.typescriptlang.org/) and [Vite](https://vite.dev/) | Application development | MIT, Apache-2.0, MIT respectively |

Roboto and the optional Jacquarda Bastarda 9 and Yarndings 20 Charted fonts also have their own notices. Optional local recognition uses Partsong and homr under AGPL-3.0. See the [third-party license inventory](public/licenses/README.txt) for full notices, sample credits and asset-specific requirements, including the sample-origin caveat in GeneralUser GS's license.

---

**Made for the joy of making music.**

[Open Schreger and start composing](https://schreger.netlify.app/)
