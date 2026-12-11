# Windows and Linux app, model mirror, manual model link — design

Date: 2026-12-11. Status: waiting for approval.

## Why

The Mac app works well (25 min of audio in 19 s, speakers, glossary). It should be
usable by people who are not on a Mac, mainly Windows beginners who need a one-click
install and drag and drop, and Linux users. The model files must stay obtainable even if
the original host removes them.

## Goals

1. A Windows app and a Linux app that look and behave like the Mac app.
2. One-click install on Windows; one downloadable file on Linux; a one-line terminal
   install for both.
3. A mirror of every model file the apps need, on GitHub.
4. A "Model Source…" button in all three apps to paste a download link by hand.
5. Everything public in `zerodartz/fast-transcriber-gui`.

## Not in this round

- A downloadable Mac app (needs paid Apple signing). The Mac app stays build-from-source.
- Removing the Windows "protected your PC" warning (needs a paid certificate).
- Automatic updates, graphics-card acceleration, renaming speakers, editing text in the app.

## What would make it a failure

- A Windows beginner needs a terminal, or has to find a model file by hand.
- The Windows/Linux window is visibly a different app from the Mac one.
- The app needs internet after the first run.

## Approaches considered

1. **Mac app unchanged, one new app for Windows and Linux (chosen).** The new app is
   built with Electron, which carries its own display engine, so it renders identically
   on both systems. Speech runs through sherpa-onnx, which has ready-made Windows and
   Linux builds and runs the same Parakeet Ultra model. Cost: a download of about 120 MB,
   and two codebases.
2. **One shared app replacing the Mac app.** One codebase, but the Mac would lose the
   Apple engine (speed) and the audio-based glossary pass. Rejected: the user wants the
   Mac app kept as is.
3. **A lighter shell (Tauri, about 15 MB).** On Linux it draws with the system's own web
   component, so "exactly the same" cannot be promised or checked here. Rejected.

Chosen by the user on 2026-12-11.

## Decided by the user

- Keep the Mac app; only add the manual model button to it.
- Windows users are beginners: one-click install, drag and drop.
- Windows and Linux must look like the Mac version (two screenshots supplied: drop
  screen and finished transcript).
- The Windows security warning is acceptable for now.
- Repo name: `fast-transcriber-gui`. Model mirror on GitHub releases.

## The Windows/Linux app

**Look.** Rebuilt from the two screenshots and the Mac source: dashed drop area with the
waveform mark, "Drop a video or audio file here", Choose File…; file card with Speakers
picker and Transcribe; progress view; transcript view with title, summary line,
Timestamps box, Copy, Save with arrow, New, Speakers picker, timestamp column and
coloured speaker names; bottom bar with status on the left and buttons on the right.
Light and dark follow the system, as on the Mac.

**Behaviour, same as Mac.**
- Drop or choose mp4, mov, m4a, mp3, wav and similar.
- Speakers: automatic, exact 2 to 8, or off; changeable after transcribing without
  transcribing again.
- Save: DaVinci Resolve timecode layout by default (01:00:00:00 start, the video's frame
  rate, 25 for audio); plain text, Markdown and .srt under the arrow.
- Glossary list in the same `Term: alias, alias` format, with the same starter list.
- Models download by themselves on first run, with progress in the bottom bar, then the
  app works offline.

**Engine.**
- Speech: Parakeet Ultra, int8 ONNX (about 670 MB), through `sherpa-onnx-node` 2.0.4.
- Long files are cut at silences and transcribed piece by piece; word times are kept.
- Speakers: sherpa-onnx offline diarization (pyannote segmentation 3.0 + a speaker
  embedding model, about 40 MB together). The Mac app's rules for snapping speaker
  changes to sentence ends are ported as they are.
- Audio is read with a bundled ffmpeg (LGPL build), which also reports the frame rate.
- Processor only, no graphics card.

**Known differences from the Mac app.**
- Glossary: listed misspellings are replaced; the audio-based pass is Mac-only.
- Speed: slower than the Mac's Apple engine. To be measured, not promised.
- Speaker accuracy may differ; it is a different speaker model.

## Model mirror

A release named `models-v1` in the repo holds:

| Set | For | Files |
|---|---|---|
| Parakeet Ultra ONNX int8 | Windows, Linux | encoder, decoder, joiner, tokens |
| Speaker models ONNX | Windows, Linux | segmentation, embedding, silence detector |
| Parakeet Ultra CoreML | Mac | one zip of the model folder |
| Speaker + glossary CoreML | Mac | one zip each |

Plus `SHA256SUMS` and a credits file (NVIDIA, Moondream, FluidInference, k2-fsa,
pyannote, 3D-Speaker, Silero; CC BY 4.0 / MIT / Apache 2.0 as each requires).

A GitHub job fills the release by fetching from the original hosts, so the 1.3 GB does
not pass through anyone's laptop. It is run by hand, once per model version.

## Where models are downloaded from

- **Windows/Linux:** the GitHub mirror first (fixed files, checked against checksums),
  then the upstream sherpa-onnx release.
- **Mac:** the original host first, as today, then the GitHub mirror.
- **Model Source… (all three):** a small button in the bottom bar opens a sheet with one
  link field, the current source, and Reset. A pasted link overrides the defaults. It may
  point to a folder holding the files or to a single archive. The link is remembered.

## Install

- **Windows:** `Parakeet-Transcriber-Setup.exe`, one click, no administrator rights,
  Start menu and desktop shortcut. 64-bit Intel/AMD.
- **Linux:** an AppImage (download, mark executable, run) and a `.deb`. 64-bit Intel/AMD.
- **Terminal:** `install.ps1` (Windows) and `install.sh` (Linux) fetch the latest
  release and install it; one line each in the README.

## Repo layout

The repo root is the current Mac project, so the Mac build loop keeps working:

```
Package.swift, Sources/, Resources/, build.sh     Mac app (as today)
desktop/                                           Windows/Linux app
install/install.sh, install/install.ps1            terminal installers
.github/workflows/                                 build + release, model mirror
docs/                                              this design, plans
README.md, LICENSE (MIT), NOTICE (model credits)
```

Pushing a version tag builds the Windows installer and Linux packages and attaches them
to a release.

## How it gets checked

- Linux: run here, with real audio, and screenshots compared against the Mac ones.
- Windows: built on GitHub's Windows machines; the same job transcribes a test clip and
  saves screenshots of the window for review. Nobody clicks through it by hand.
- Mac: the model button is built on the user's Mac through the existing build loop and
  the self-test; the window itself is checked by the user.

## Calls made by the builder (correct any of these)

1. The window title stays "Parakeet Transcriber"; only the repo is named
   `fast-transcriber-gui`.
2. Windows and Linux keep their own title bar and close buttons, not Mac-style ones.
3. Typeface is Inter, bundled. Apple's own typeface may not be shipped on other systems.
4. Wording changes only where it names the Mac: "this PC" / "this computer",
   "Show Models Folder", and the formats line.
5. Code licence MIT.
6. The Mac source becomes public in the same repo.
7. Intel/AMD 64-bit only in the first release; ARM later if asked.

## Left to the builder

File structure inside `desktop/`, how long files are cut, progress reporting, settings
storage, exact colours and spacing (to be matched to the screenshots), test clips.
