# Parakeet Transcriber

Transcribes video and audio files on your own computer with Parakeet Ultra. Drop a file
in, click **Transcribe**, get text with speaker names. Nothing is uploaded: after the
models have downloaded once, the app works offline.

- Speakers are labelled automatically, or you can say exactly how many there are
- Saves a DaVinci Resolve-style timecode transcript by default; plain text, Markdown and
  `.srt` subtitles are one click away
- A glossary fixes names and terms the model keeps mishearing
- English, Spanish, Portuguese and 22 other European languages, detected automatically

| | How it runs | Get it |
|---|---|---|
| **Windows** 10/11, 64-bit | Installer | [Parakeet-Transcriber-Setup.exe](https://github.com/zerodartz/fast-transcriber-gui/releases/latest/download/Parakeet-Transcriber-Setup.exe) |
| **Linux**, 64-bit Intel/AMD | AppImage or `.deb` | [AppImage](https://github.com/zerodartz/fast-transcriber-gui/releases/latest/download/Parakeet-Transcriber-x86_64.AppImage) · [.deb](https://github.com/zerodartz/fast-transcriber-gui/releases/latest/download/parakeet-transcriber_amd64.deb) |
| **Mac**, Apple Silicon | Build from source | see [Mac app](#mac-app) below |

## Windows

Download the installer and open it. It installs for your user only (no administrator
password) and adds a Start menu entry and a desktop shortcut.

Windows shows a blue **"Windows protected your PC"** screen, because the app is not
signed with a paid certificate. Choose **More info**, then **Run anyway**.

Or install from PowerShell, which skips that screen:

```powershell
irm https://raw.githubusercontent.com/zerodartz/fast-transcriber-gui/main/install/install.ps1 | iex
```

## Linux

Either download the AppImage, mark it executable and run it, or install the `.deb`.
Or from a terminal:

```bash
curl -fsSL https://raw.githubusercontent.com/zerodartz/fast-transcriber-gui/main/install/install.sh | sh
```

On Debian, Ubuntu and relatives this installs the `.deb`. Elsewhere it puts the AppImage
in `~/.local/bin` and adds it to the app menu.

## First launch (Windows and Linux)

The app downloads its models by itself, about 700 MB, and shows the progress in the bar
at the bottom. You can drop a file and click **Transcribe** while it downloads; the
transcription starts when the models are ready.

Models are kept in `%LOCALAPPDATA%\Parakeet Transcriber\models` on Windows and
`~/.local/share/parakeet-transcriber/models` on Linux. **Show Models Folder** opens it.
To set up a computer without internet, copy that folder across.

## If the model download stops working

Every model file is mirrored in this repository's
[`models-v1` release](https://github.com/zerodartz/fast-transcriber-gui/releases/tag/models-v1).
The apps fall back between the mirror and the original hosts on their own.

If both are ever gone, click **Model Source…** in the bottom bar and paste a link to
another copy: a web folder holding the same files as the `models-v1` release, or a single
archive of the speech model.

## How the Windows/Linux app differs from the Mac app

It looks and works the same, but runs on a different engine
([sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx)), because the Mac engine only
exists on Apple hardware.

- **Speed.** It uses the processor only. On a slow 2-core test machine a 27-minute file
  took about 2.5 minutes to transcribe and about 5 more to detect speakers. The Mac app
  does the same job in well under a minute.
- **Glossary.** Misspellings listed after a colon are replaced, and capitalisation of
  listed terms is fixed. The Mac app additionally listens again for each term.
- **Changing the speaker count afterwards** runs speaker detection again instead of
  being instant.
- **Memory.** About 2 GB while working on a long file.

## Building the Windows/Linux app yourself

```bash
cd desktop
npm install
npm run fetch-ffmpeg     # puts ffmpeg in desktop/vendor
npm test
npm start                # run from source
npm run dist             # build the installer for the system you are on
```

Pushing a tag such as `v1.0.0` makes GitHub build both installers, run each packaged app
through a real transcription, and attach them to a release
(`.github/workflows/release.yml`). `Mirror the models` (`mirror-models.yml`) refills the
`models-v1` release.

| Folder | What it holds |
|---|---|
| `desktop/src/core` | Paragraphs, speakers, glossary and export formats, shared logic with tests |
| `desktop/src/engine` | The speech engine process |
| `desktop/src/main` | App state, model download, audio reading |
| `desktop/src/renderer` | The window |
| `install/` | Terminal installers |
| `Sources/`, `Package.swift`, `build.sh` | The Mac app |

Credits and licences for the models and bundled programs are in [NOTICE.md](NOTICE.md).

## Mac app

### What you need

- An Apple Silicon Mac (M1 or later) on macOS 14 or later
- Swift 6 or later: Xcode 16+, or just the Command Line Tools
  (`xcode-select --install`)
- Internet for the build and for the first launch only

### Build

In Terminal, from this folder:

```bash
./build.sh             # builds build/Parakeet Transcriber.app and opens it
./build.sh --install   # also copies it to /Applications
```

The first build downloads the FluidAudio library and takes several minutes.
Later builds are quick.

### First launch

The app downloads Parakeet Ultra (about 630 MB) by itself and shows the
progress in the bar at the bottom of the window. After the download, macOS
optimizes the model for your Mac, which can take a few minutes. Both happen
once.

You can drop a file and click **Transcribe** while this is going on. The
transcription starts as soon as the model is ready.

### Offline use

The model is stored on disk here:

```
~/Library/Application Support/FluidAudio/Models/parakeet-ultra-coreml
```

Once it is there, the app switches the speech library to offline mode before
loading anything, so it makes no network requests at all. Audio never leaves
the Mac.

Speaker detection and the glossary each use a small extra model, kept next to
it in `speaker-diarization-coreml` and `parakeet-ctc-110m-coreml`. They are
downloaded once in the same way. The glossary model is only fetched when the
glossary has terms.

To set up a Mac that has no internet, copy the `Models` folder to the same
path on the other Mac.

### Using it

- Drop a file on the window, or use **Choose File…** (⌘O)
- Works with anything macOS can play: MP4, MOV, M4V, M4A, MP3, WAV, AIFF, FLAC
- MKV, WebM and OGG are not readable by macOS and need converting first
- Languages: English, Spanish, Portuguese and 22 other European languages,
  detected automatically
- **Timestamps** shows or hides the time at the start of each paragraph
- **Model Source…** in the bottom bar takes a link to another copy of the models, for
  the day the usual download stops working
- **Copy** copies the text
- **Save** writes the DaVinci Resolve timecode layout (below). The arrow next
  to it offers plain text, Markdown and `.srt` subtitles instead.

### Saved file format

A plain click on **Save** writes a `.txt` in the layout DaVinci Resolve uses
when it exports a transcript, so tools that line a transcript up with the
video can read it:

```
[01:00:00:09 - 01:00:04:01]
*Speaker 1*
 Well, we've got our coffee.

[01:00:05:07 - 01:00:09:22]
*Speaker 2*
 Great to be here.
```

- Timecodes are `hours:minutes:seconds:frames` and start at `01:00:00:00`,
  like a new Resolve timeline
- Frames follow the video's own frame rate. Audio-only files use 25
- The speaker line is left out when speaker labels are off

### Speakers

Pick **Speakers** before transcribing: detect automatically, an exact number
(2 to 8), or no labels. Naming the exact number stops one person being split
in two, or two people being merged.

The same picker sits above the finished transcript. Changing it there
re-assigns the speakers in a moment, without transcribing again.

Speakers are named Speaker 1, Speaker 2, ... in the order they first talk.

### Glossary

**Glossary…** in the bottom bar opens a list of names and terms, one per line:

```
Zcash: Ccash, C cash
Zodl
Kris Nuttycombe: Chris Nodicum
```

- The app listens to the audio a second time for each term and corrects words
  that sound like it, when the term fits the sound better than what was written.
- Spellings after the colon are always replaced with the term, so list only
  unmistakable ones.

The glossary is saved in
`~/Library/Application Support/ParakeetTranscriber/glossary.txt` and is used
from the next transcription on. The first launch starts from
`Resources/default-glossary.txt`.

### Files

| File | What it does |
|---|---|
| `Sources/ParakeetTranscriber/Engine.swift` | Model download, offline loading, transcription, speaker and glossary passes |
| `Sources/ParakeetTranscriber/Speakers.swift` | Gives each word a speaker, tidied to sentence boundaries |
| `Sources/ParakeetTranscriber/Glossary.swift` | Glossary file, parsing, replacing listed misspellings |
| `Sources/ParakeetTranscriber/SelfTest.swift` | Terminal self-test of the whole pipeline |
| `Sources/ParakeetTranscriber/AudioExtractor.swift` | Pulls 16 kHz mono audio out of any video or audio file |
| `Sources/ParakeetTranscriber/Transcript.swift` | Paragraphs, timestamps, TXT / Markdown / SRT export |
| `Sources/ParakeetTranscriber/AppModel.swift` | App state |
| `Sources/ParakeetTranscriber/ContentView.swift` | The window |
| `build.sh` | Builds and assembles the `.app` |

The speech library is [FluidAudio](https://github.com/FluidInference/FluidAudio),
pinned to version 0.18.5.

### Build status

Builds with the Command Line Tools alone (checked with Swift 6.4 on macOS 27).
The views avoid `@State` on purpose: on recent SDKs it needs a compiler plugin
that ships only with full Xcode.

`dev-loop.sh` is a helper for building while working with Claude. The app does
not need it.

### Self-test

```bash
touch .dev/selftest && ./build.sh
```

This speaks a short two-voice conversation with the Mac's own voices, runs
transcription, glossary and speaker detection on it in the terminal, and
prints the result. Delete `.dev/selftest` to go back to normal builds.
