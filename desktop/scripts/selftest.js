#!/usr/bin/env node
'use strict';
// Runs a real transcription without the window, to prove the engine works on this machine.
//
//   node scripts/selftest.js <models folder> <audio or video file> [speakers]
//
// speakers: -1 off, 0 detect (default), 2...8 exact. Exits 1 when no words come back.

const os = require('os');
const path = require('path');
const fs = require('fs');
const { EngineClient, nodeFork } = require('../src/main/engine-client');
const { transcribeFile, relabel } = require('../src/main/pipeline');

async function main() {
  const [modelsDir, file, speakers = '0'] = process.argv.slice(2);
  if (!modelsDir || !file) {
    console.error('usage: selftest.js <models folder> <file> [speakers]');
    process.exit(2);
  }
  const engine = new EngineClient({ fork: nodeFork, modelsDir });
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-selftest-'));
  const times = {};
  let stageStarted = Date.now();
  let last = null;
  const loadStarted = Date.now();
  await engine.load();
  console.log(`model loaded in ${((Date.now() - loadStarted) / 1000).toFixed(1)} s, ${engine.threads} threads`);
  const { transcript, pcmPath, notice } = await transcribeFile({
    file,
    speakerSetting: Number(speakers),
    glossaryText: fs.readFileSync(path.join(__dirname, '..', '..', 'Resources', 'default-glossary.txt'), 'utf8'),
    engine,
    workDir,
    onStage: (stage) => {
      if (stage !== last) {
        if (last) times[last] = (Date.now() - stageStarted) / 1000;
        stageStarted = Date.now();
        last = stage;
      }
    },
  });
  times[last] = (Date.now() - stageStarted) / 1000;
  console.log(transcript.summary);
  for (const [stage, seconds] of Object.entries(times)) {
    console.log(`  ${stage}: ${seconds.toFixed(1)} s (${(transcript.audioDuration / seconds).toFixed(0)}x realtime)`);
  }
  console.log(`engine peak memory: ${engine.maxRssMB} MB`);
  if (notice) console.log(`NOTICE: ${notice}`);
  console.log(`frame rate ${transcript.frameRate}, ${transcript.words.length} words, ${transcript.paragraphs.length} paragraphs`);
  console.log('--- DAVINCI RESOLVE LAYOUT (start) ---');
  console.log(transcript.resolveText().split('\n').slice(0, 16).join('\n'));
  if (process.env.PT_SELFTEST_RELABEL) {
    for (const count of [2, 3]) {
      await relabel({ transcript, pcmPath, speakerSetting: count, engine });
      console.log(`exact ${count} -> ${transcript.speakers.length} speakers`);
    }
  }
  fs.rmSync(workDir, { recursive: true, force: true });
  engine.stop();
  process.exit(transcript.words.length > 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(`SELFTEST FAILED: ${error.stack || error}`);
  process.exit(1);
});
