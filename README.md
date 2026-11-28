# Unsheen

A Mac and Windows app for reworking Suno stems so they stop sounding generated. It is a sibling of Reel Studio, Orbit, Spiders and Kiln, and shares their effects and synth.

Electron 45 + Web Audio, no native code. GitHub Actions builds the apps, so no Xcode is needed.

## What it does

- **Stems in, nothing uploaded**: import Suno stems or a full mix (WAV, AIFF, MP3, FLAC, OGG, M4A). Files named like `Song (Drums).wav` are typed automatically, and the song name becomes the project title.
- **Clean**: de-shimmer (pulls fluttering highs back to their short-time median), stereo tidy-up of phasey highs, mono lows, transient shaping. Gentle / Standard / Heavy presets.
- **Drum replace**: finds kick, snare and hat hits and layers clean one-shots (three kits or your own samples) with human timing.
- **Notes to MIDI + Synth**: tracks a single-note line and rebuilds it with the Orbit synth plus glide, sub, drive and key tracking. Bass presets include Sub, Moog, Acid, Reese, Pluck, 808 Glide and FM Growl. Turn Original down to replace the stem outright.
- **Effects on every stem**: the shared Reel Studio / Orbit / Spiders chain (EQ curve, filter, compressor, saturation, distortion, phaser/flanger/chorus, echo, reverb, trance gate, vocoder) plus nine chain presets. Tempo-synced effects follow the BPM and downbeat.
- **A/B** at matched loudness, original over reworked spectrograms, and a before/after sheen index.
- **Export**: mastered mix (WAV 24/16-bit or MP3 320, normalised to a loudness target under a true-peak ceiling), reworked stems into a folder, MIDI of hits and notes.
- **Projects**: `.unsheen` files keep every setting and link to your stem files (absolute and relative paths, so a folder moved with its stems still opens). If a stem has moved, Unsheen asks you to locate it.

## Keys

| | |
|---|---|
| Space | play / pause |
| B | toggle A/B |
| Home | back to start |
| ⌘I | import stems |
| ⌘O / ⌘S / ⇧⌘S | open / save / save as |
| ⌘E / ⇧⌘E | export mastered mix / reworked stems |
| ⌘Z | undo |
| ⌘R | re-analyse the mix |

## Building

- Every push to `main` builds a Mac DMG and zip (arm64 and x64, ad-hoc signed) and a Windows installer and portable exe. Download them from the Artifacts on the Actions run. Pushing a `v*` tag publishes a GitHub Release.
- The Mac app isn't notarised, so the first time, right-click it and choose Open (or allow it in System Settings → Privacy & Security).
- Local: `npm install`, `npm start`. `npm test` runs the DSP and worker tests (also in CI).

## Code

- `main.js`, `preload.js`: window, menus, native dialogs, project files.
- `src/js/dsp.js`: offline DSP (pure functions). `src/js/worker.js`: job handler. `scripts/gen-worker.js` bundles lamejs + DSP + handler into `src/js/worker-src.js`, which starts the Web Worker from a blob.
- `src/js/shared/`: effects, knob and FX cards from Spiders; synth voice from Orbit.
- `src/js/app.js`: UI, audio graph, transport and scheduler, offline render, export, projects.
- `test/`: `dsp.test.js`, `worker.test.js` (CI) and `electron_smoke.py` (drives the real app under xvfb).

Fonts: Archivo and Inter (SIL Open Font License). MP3 encoding: lamejs (LGPL).
