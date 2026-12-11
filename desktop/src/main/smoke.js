'use strict';
// Drives the real window through one transcription and saves pictures of each screen.
// Used by the release build to prove the packaged app works on that system.
//
//   PT_SMOKE_DIR=<folder for pictures>  PT_SMOKE_FILE=<audio or video file>
//
// Exits 0 when a transcript with words was produced, 1 otherwise.

const { app } = require('electron');
const fs = require('fs');
const path = require('path');

const outDir = process.env.PT_SMOKE_DIR;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(condition, seconds, what) {
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline) {
    if (condition()) return;
    await wait(200);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

async function run({ window, state, setFile, startTranscription, getTranscript }) {
  fs.mkdirSync(outDir, { recursive: true });
  const shot = async (name) => {
    await wait(500);
    const image = await window().webContents.capturePage();
    fs.writeFileSync(path.join(outDir, `${name}.png`), image.toPNG());
  };
  const click = (selector) => window().webContents.executeJavaScript(`document.querySelector(${JSON.stringify(selector)}).click()`);
  try {
    await until(() => window() && !window().webContents.isLoading(), 30, 'the window');
    await shot('1-starting');
    await until(() => ['ready', 'failed'].includes(state.modelState.kind), 3600, 'the models');
    if (state.modelState.kind === 'failed') throw new Error(`Models: ${state.modelState.message}`);
    await shot('2-drop');
    await click('#glossary');
    await shot('3-glossary');
    await window().webContents.executeJavaScript(`document.querySelector('#sheet .prominent').click()`);
    await click('#model-source');
    await shot('4-model-source');
    await window().webContents.executeJavaScript(`document.querySelector('#sheet .prominent').click()`);

    setFile(process.env.PT_SMOKE_FILE);
    await shot('5-file');
    startTranscription(Number(process.env.PT_SMOKE_SPEAKERS || 0));
    await wait(1500);
    await shot('6-working');
    await until(() => getTranscript() || state.job.kind === 'failed', 3600, 'the transcript');
    if (state.job.kind === 'failed') throw new Error(`Job: ${state.job.message}`);
    await shot('7-transcript');
    await click('#save-more');
    await shot('8-save-menu');

    const transcript = getTranscript();
    fs.writeFileSync(path.join(outDir, 'transcript-resolve.txt'), transcript.resolveText());
    fs.writeFileSync(path.join(outDir, 'summary.txt'), `${transcript.summary}\n${transcript.words.length} words\n`);
    console.log(`SMOKE OK: ${transcript.summary}`);
    app.exit(transcript.words.length > 0 ? 0 : 1);
  } catch (error) {
    console.error(`SMOKE FAILED: ${error.message}`);
    try {
      await shot('failed');
    } catch {
      // nothing more to record
    }
    app.exit(1);
  }
}

module.exports = { run };
