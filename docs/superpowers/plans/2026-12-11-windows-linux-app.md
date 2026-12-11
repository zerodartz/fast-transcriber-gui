# Windows and Linux app — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship Parakeet Transcriber for Windows and Linux with the Mac app's look and output, mirror the models on GitHub, and add a manual model link to all three apps.

**Architecture:** The Mac app stays as it is (Swift, FluidAudio). A second app in `desktop/` is an Electron shell whose main process owns all state and whose renderer only draws it. Speech runs in a separate process through `sherpa-onnx-node`. Text logic is a line-for-line port of the Swift files, held to the same expectations as the Mac self-test.

**Tech Stack:** Electron 45, sherpa-onnx-node 2.0.4, Parakeet Ultra int8 ONNX, pyannote segmentation 3.0 + WeSpeaker ResNet34-LM, ffmpeg (LGPL build), electron-builder, GitHub Actions.

**Spec:** `docs/superpowers/specs/2026-12-11-windows-linux-app-design.md`

## Global Constraints

- Window title "Parakeet Transcriber"; repo `zerodartz/fast-transcriber-gui`.
- Default save format is the DaVinci Resolve layout: `[HH:MM:SS:FF - HH:MM:SS:FF]`, `*Speaker*`, one space + text, blank line; timecode starts 01:00:00:00; 25 fps when there is no video.
- No network use once the models are on disk.
- Model download order: pasted link, then (desktop) mirror → upstream, (Mac) original host → mirror.
- Windows x64 and Linux x64 only.
- Never use `@State` in the Mac sources (the Command Line Tools cannot build it).

## Review Focus

1. A custom model file with a different size must still count as present on the next launch (`models.test.js`: "a pasted folder link…").
2. A corrupted download must be rejected, not loaded (`models.test.js`: "rejects a corrupted file…").
3. An interrupted download must continue, not restart (`models.test.js`: "continues a partial download").
4. A file with no speech or no timings must not break any export (`core.test.js`: "empty and text-only transcripts…").
5. Audio files with cover art must not take the art's frame rate (`audio.parseProbe`; covered by `audio.test.js`).

## Tasks

- [x] **1. Shared text logic** — `desktop/src/core/{transcript,speakers,glossary}.js`, test `desktop/test/core.test.js`. Produces `Transcript` (`label`, `removeSpeakers`, `export(format, timestamps)`, `view()`), `labelWords(words, turns)`, `glossary.parse/applyAliases`.
- [x] **2. Speech engine** — `desktop/src/engine/worker.js`, `desktop/src/main/engine-client.js`. Messages `load` / `transcribe` / `speakers`; pieces of ~24 s cut at the quietest point of their last 8 s.
- [x] **3. Audio and pipeline** — `desktop/src/main/{audio,pipeline}.js`; `scripts/selftest.js` runs a real file without the window.
- [x] **4. Model store** — `desktop/src/main/models.js`, catalog `desktop/src/core/model-files.js`, test `desktop/test/models.test.js` against a local server.
- [x] **5. Window** — `desktop/src/main/{main,preload,settings,smoke}.js`, `desktop/src/renderer/*`. `PT_SMOKE_DIR` drives the real window and saves pictures.
- [x] **6. Mac: Model Source** — `Sources/ParakeetTranscriber/ModelMirror.swift`, edits to `Engine`, `AppModel`, `ContentView`; `--fetch-models` mode.
- [x] **7. Packaging and release** — electron-builder settings in `desktop/package.json`, `.github/workflows/{release,mirror-models}.yml`, `install/install.{sh,ps1}`.
- [ ] **8. Publish** — push to GitHub, run `Mirror the models`, tag `v1.0.0`, review the Windows window pictures.
