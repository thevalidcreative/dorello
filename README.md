# Dorello

Live at <https://dorello.thevalidcreative.com>. There is also a desktop app for Mac, Windows and Linux,
which can be [built from this repository](#the-desktop-app) until its first release is published.

Upload a song, split it into instruments, see every note in Do Re Mi, and play along.

Everything runs on your own computer, in the browser or in the desktop app. There is no server code, no account and no paid API: the host only serves files, and
the audio never leaves the computer.

## Run it

Node 22 or later.

```sh
npm install
npm run dev        # development
npm run build      # production build in dist/
npm run preview    # serve the production build
npm test           # unit and integration tests, about 10 seconds
npm run lint
```

### The desktop app

Needs [Rust](https://rustup.rs) and [Tauri's system packages](https://v2.tauri.app/start/prerequisites/).

```sh
npm run desktop          # development
npm run desktop:build    # installers in src-tauri/target/release/bundle/
```

## Website or desktop?

Both are the same app and give the same notes. A `.dorello` project file moves a song between them.

| | Website | Desktop |
| --- | --- | --- |
| Trying it, sharing it, phones | open a link | needs installing |
| Key, chords, beat, notes, editing, practice, exports | yes | yes |
| Splitting into instruments | in the browser, up to about 2.5 GB in the tab | natively, 2.4 GB however long the song is |
| Splitting runs on | processor; graphics card if chosen | whichever is faster, measured once on your computer |
| Many songs | one at a time | a queue |
| Saved songs | browser storage | folders of WAV files in Music/Dorello; deleting uses the bin |

On the same 4-core machine without a graphics card, the 36-second demo took 63–72 seconds on the website and 27 in the
desktop app.

## What it does

- **Separates** a recording into drums, bass, vocals, lead/guitar, keyboard and other. Each part can be played, muted,
  soloed, renamed and compared with the original.
- **Transcribes** pitched parts to notes with pitch, timing, loudness, measured pitch curve, confidence, scale degree
  and solfège, and drums to kick, snare, hi-hat, toms and cymbals.
- **Analyses** key and key changes, chords, tempo, metre, bars, sections, scale and drum patterns.
- **Plays** the recording, the detected notes or both, at 0.5× to 1.5× without changing pitch, with loops and a metronome.
- **Edits**: move, resize, add, delete and confirm notes, change the key, halve or double the tempo reading. Undo works
  throughout.
- **Exports** MIDI (one track per part, General MIDI drums), WAV stems, CSV, JSON and a `.dorello` project file that
  opens again on another computer.

Keyboard: Space plays, ←/→ move by a beat, ↑/↓ move selected notes by a semitone (Shift for an octave), Delete removes,
M and S mute and solo, +/− zoom, Ctrl/Cmd+Z undoes, Escape clears the selection and then the loop.

## Do Re Mi

| Semitones above Do | 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Raised | Do | Di | Re | Ri | Mi | Fa | Fi | Sol | Si | La | Li | Ti |
| Lowered | Do | Ra | Re | Me | Mi | Fa | Se | Sol | Le | La | Te | Ti |

- **Movable Do** (default): Do is the home note of the key. **Fixed Do**: Do is always C.
- **Minor keys**: Do-based by default (Do Re Me Fa Sol Le Te). La-based can be chosen in Settings.
- **Notes outside the scale**: automatic uses raised names when the line rises and lowered names when it falls.
- Changing the key renames the notes. It never changes their pitch.

## How it is built

```
src/engine/      analysis with no browser dependencies, so Node can test it
  dsp/           FFT, resampling, filters
  separation/    HT-Demucs chunking and overlap-add
  transcription/ single-line pitch tracking, polyphonic notes, onsets, articulation, clean-up, calibration
  drums/ rhythm/ analysis/ theory/ io/ eval/
  pipeline.ts    the order everything runs in
src/workers/     separation and analysis off the main thread; model download and cache
src/platform/    the bridge to the desktop app
src-tauri/       the desktop app: native separation and models, song folders, downloads (Rust)
e2e/             tests that click through the website and the desktop app
src/audio/       decoding, the AudioWorklet player (time-stretching), sampled instruments
src/state/       current project, settings, IndexedDB library, project files
src/pages/ ui/   React interface
```

| Job | Method |
| --- | --- |
| Separation | HT-Demucs 6-stem, 7.8 s overlapping windows, ONNX Runtime Web (multi-threaded WASM by default, WebGPU optional) |
| Bass and vocals | pitch tracking of one line at a time |
| Guitar, keyboard, other | Basic Pitch, with our own onset timing, harmonic and octave checks, and removal of sound leaked from other parts |
| Drums | Onsets and Frames (E-GMD), plus onset checks |
| Chords | read from the whole recording, which is more accurate than from separated parts |
| Beats and bars | Beat This! small |
| "What does this stem sound like" | YAMNet |
| Spectral features | Meyda |

**Essentia.js is not used.** It is licensed under AGPL-3.0, which would require publishing the source of any app that
includes it under the same terms. Its jobs here (key, chords, pitch, rhythm) are done by the code and models above.

### Models

HT-Demucs is fetched from Hugging Face at a pinned commit when first needed and kept in the browser: 136 MB for the
processor build, 285 MB for the graphics card build. The other four (about 20 MB together) are in `public/models`.
Hugging Face sends the CORS headers the browser needs. Licences are in [LICENSES.md](LICENSES.md).

Separation on the processor needs about 2.5 GB of free memory. If that is not available the app retries in a slower mode
that needs about 1 GB. 

There are three ways to read a recording:

| | Finds | Needs |
| --- | --- | --- |
| Split into instruments | notes for each of six parts, drums, key, chords, beat | a computer, the 136 MB download |
| Whole song (default on phones and tablets) | all pitched notes together, drums, key, chords, beat | about 0.5 GB of memory, no large download |
| Solo instrument | notes, key and chords of a solo recording | the same |

## Confidence

A confidence of 70% is meant to be the chance that the pitch really sounds at that moment. The figures come from curves
fitted on songs whose notes are known, and were checked on four songs left out of the fit: on average they were off by
about 3.5 points for guitar, keyboard and other, and by 19 points for bass. There was no sung material with known notes
to check **vocal** confidence, so treat it as a guide only.

Notes below 25% are left out by default (50% or 10% in the other two sensitivity settings). Doubtful notes are drawn
with a dashed outline and listed under "Notes to check".

## Measured accuracy

Note F1: a note counts when its pitch is right and it starts within 50 ms. 100 is perfect.

| Material | Bass | Keyboard | Guitar | Other |
| --- | --- | --- | --- | --- |
| Our 3 test songs, clean stems | 99–100 | 88–92 | 88–96 | 0–39 |
| Our 3 test songs, separated from the mix | 82–97 | 26–81 | 39–80 | 0–35 |
| 10 busy arrangements from Slakh2100, separated: median (range) | 34 (0–67) | 42 (0–65) | 32 (0–66) | 1 (0–18) |

All of it is sampled instruments playing MIDI, because that is where the true notes are known. Our three songs, and six of
the ten Slakh songs, were also used while tuning, so expect new songs to do no better than this. On Slakh, ignoring the
octave lifts the bass median to 61.

On our three songs the key was right, chord roots matched 99% or more of the time, full chord names 93–100%, and
the key change in the third was found within half a second. Tempo was within 0.2% on 12 of the 13 songs and wrong on
one (129 BPM instead of 100). Read as a whole song, chords and keys were as good on the same three songs, and note F1 for all pitched parts together was
53–73 (36–59 on four of the Slakh songs). There was no recording with known sung notes, so vocal accuracy is **not measured**.
Slakh2100 is CC BY-NC-SA and is not included here.

To repeat this, render songs with known notes and score them:

```sh
python3 scripts/make_ground_truth.py OUT      # needs fluidsynth, FluidR3 GM, mido, numpy, soundfile
npm run validate -- OUT pop_G                 # mix, separated first
npm run validate -- OUT pop_G --stems         # clean stems
```

## Known limits

- Separation errors carry into the notes. Clean stems transcribe far better than separated ones.
- Keyboard and guitar playing the same range are often confused with each other, and quiet inner notes are missed.
- Bass is often reported in the wrong octave in real mixes; the note name is much more reliable than the octave.
- "Other" is unreliable. It holds whatever the model could not place.
- Side-stick snares are often missed, and hi-hats are under-counted.
- The model has no organ, strings or brass output. Those land in keyboard, guitar or other, and the app says what the
  stem sounds like instead of claiming an instrument.
- Sections are named Verse and Chorus only when there is singing. Otherwise they are Part A, Part B and so on.
- On the website the **WebGPU** path has not been run on a real graphics card, so it is off unless chosen in Settings. If
  it fails, the app falls back to the processor.
- In the desktop app the graphics card has only been tried on an Apple chip in a virtual machine, where it gave right
  results but was slower than the processor. NVIDIA, AMD and Intel cards are untested. Results are checked while splitting.
- The desktop app needs an Apple chip on a Mac; there is no version for Intel Macs. It is not signed with a paid certificate,
  so Mac and Windows warn the first time it is opened.
- The website is tested in Chromium, Firefox and WebKit, but not on a real phone.
- Splitting a song on a phone runs in a low-memory mode and the browser may still stop it.
- Without a graphics card, analysis takes roughly twice the length of the song (measured on 4 threads: 36 s song in 60 s,
  45 s in 79 s). There is no length limit, but on the website songs over 10 minutes need a lot of memory and are
  untested. The desktop app has split and read a 20-minute recording.
- The tempo is sometimes read at double or half speed. Theory has buttons to correct it.

## Tests

GitHub Actions runs everything on each push (`.github/workflows/test.yml`):

- lint, types, and unit and integration tests
- the website in Chromium, Firefox and WebKit, and as an iPhone and an Android phone
- the desktop app on Linux, Windows and Mac: Rust tests, the real separation model, then the finished installer is
  installed and the app analyses songs by itself. On Linux and Windows a script also clicks through it.

```sh
npm run test:web                                # npx playwright install first
npm run test:desktop -- path/to/dorello         # Linux and Windows
node scripts/selftest.mjs path/to/dorello
```

Pushing a tag such as `v1.2.0` publishes the installers as a release, but only when every test has passed.

## Deploy to Vercel

Import the repository in Vercel; `vercel.json` sets the build, routing, cache and headers. No environment variables are
needed. `Cross-Origin-Opener-Policy` and `Cross-Origin-Embedder-Policy` must stay: without them the browser disables
multi-threading and separation becomes several times slower.
