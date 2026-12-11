'use strict';
// The speech engine. Runs in its own process so the window never freezes, and so a job
// can be cancelled by stopping the process.
//
// Messages in:   {id, cmd: 'load', modelsDir, threads}
//                {id, cmd: 'transcribe', pcmPath}
//                {id, cmd: 'speakers', pcmPath, count}      count: null = detect
// Messages out:  {id, progress}  then  {id, ok: true, ...}  or  {id, ok: false, error}
//
// pcmPath is raw 16 kHz mono 32-bit float audio, as written by src/main/audio.js.

const fs = require('fs');
const path = require('path');
const sherpa = require('sherpa-onnx-node');
const { wordsFromTokens } = require('../core/transcript');

const SAMPLE_RATE = 16000;
const BYTES = 4;

// Long recordings are transcribed in pieces of about this many seconds. Each piece ends at
// the quietest moment of its last few seconds, so words are not cut in half.
const PIECE_SECONDS = 24;
const SEARCH_SECONDS = 8;
const QUIET_WINDOW_SECONDS = 0.3;

const port = process.parentPort; // set when started by Electron's utilityProcess
const post = (message) => (port ? port.postMessage(message) : process.send(message));
// Every final answer carries the engine's peak memory, for the self-test to report.
const send = (message) =>
  post(message.ok === undefined ? message : { ...message, maxRssMB: Math.round(process.resourceUsage().maxRSS / 1024) });

let recognizer = null;
let diarizer = null;
let modelsDir = null;
let threads = 2;

function loadRecognizer() {
  if (recognizer) return;
  const file = (name) => path.join(modelsDir, name);
  recognizer = new sherpa.OfflineRecognizer({
    featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
    modelConfig: {
      transducer: {
        encoder: file('parakeet-ultra.encoder.int8.onnx'),
        decoder: file('parakeet-ultra.decoder.int8.onnx'),
        joiner: file('parakeet-ultra.joiner.int8.onnx'),
      },
      tokens: file('parakeet-ultra.tokens.txt'),
      modelType: 'nemo_transducer',
      numThreads: threads,
      provider: 'cpu',
      debug: 0,
    },
  });
}

function loadDiarizer(count) {
  // Higher threshold = fewer speakers. 0.6 stopped one voice being split in two in testing.
  const threshold = 0.6;
  const clustering = { numClusters: count || -1, threshold };
  if (diarizer) {
    diarizer.setConfig({ clustering });
    return;
  }
  diarizer = new sherpa.OfflineSpeakerDiarization({
    segmentation: {
      pyannote: { model: path.join(modelsDir, 'speaker-segmentation.onnx') },
      numThreads: threads,
      provider: 'cpu',
      debug: 0,
    },
    embedding: {
      model: path.join(modelsDir, 'speaker-embedding.onnx'),
      numThreads: threads,
      provider: 'cpu',
      debug: 0,
    },
    clustering,
    minDurationOn: 0.2,
    minDurationOff: 0.5,
  });
}

function readSamples(fd, firstSample, sampleCount) {
  const buffer = Buffer.allocUnsafe(sampleCount * BYTES);
  let done = 0;
  while (done < buffer.length) {
    const read = fs.readSync(fd, buffer, done, buffer.length - done, firstSample * BYTES + done);
    if (read <= 0) break;
    done += read;
  }
  const whole = Math.floor(done / BYTES);
  const samples = new Float32Array(whole);
  for (let index = 0; index < whole; index += 1) samples[index] = buffer.readFloatLE(index * BYTES);
  return samples;
}

/** The sample, within `samples`, at the middle of its quietest short stretch. */
function quietestPoint(samples) {
  const window = Math.round(QUIET_WINDOW_SECONDS * SAMPLE_RATE);
  const hop = Math.round(0.05 * SAMPLE_RATE);
  if (samples.length <= window) return Math.floor(samples.length / 2);
  let best = 0;
  let bestEnergy = Infinity;
  for (let start = 0; start + window <= samples.length; start += hop) {
    let energy = 0;
    for (let index = start; index < start + window; index += 1) energy += samples[index] * samples[index];
    if (energy < bestEnergy) {
      bestEnergy = energy;
      best = start;
    }
  }
  return best + Math.floor(window / 2);
}

function transcribe(id, pcmPath) {
  loadRecognizer();
  const total = Math.floor(fs.statSync(pcmPath).size / BYTES);
  const fd = fs.openSync(pcmPath, 'r');
  const words = [];
  const pieceSamples = PIECE_SECONDS * SAMPLE_RATE;
  const searchSamples = SEARCH_SECONDS * SAMPLE_RATE;
  try {
    let position = 0;
    while (position < total) {
      let end = total;
      if (total - position > pieceSamples) {
        const searchStart = position + pieceSamples - searchSamples;
        end = searchStart + quietestPoint(readSamples(fd, searchStart, searchSamples));
      }
      const samples = readSamples(fd, position, end - position);
      // Anything shorter than a tenth of a second cannot hold a word.
      if (samples.length >= SAMPLE_RATE / 10) {
        const stream = recognizer.createStream();
        stream.acceptWaveform({ sampleRate: SAMPLE_RATE, samples });
        recognizer.decode(stream);
        const result = recognizer.getResult(stream);
        words.push(
          ...wordsFromTokens(result.tokens || [], result.timestamps || [], result.durations, position / SAMPLE_RATE)
        );
      }
      position = end;
      send({ id, progress: position / total });
    }
  } finally {
    fs.closeSync(fd);
  }
  send({ id, ok: true, words, duration: total / SAMPLE_RATE });
}

async function speakers(id, pcmPath, count) {
  loadDiarizer(count);
  const total = Math.floor(fs.statSync(pcmPath).size / BYTES);
  const fd = fs.openSync(pcmPath, 'r');
  let samples;
  try {
    samples = readSamples(fd, 0, total);
  } finally {
    fs.closeSync(fd);
  }
  // The library's JS wrapper only offers the blocking call; the addon underneath also has
  // one that reports progress.
  const addon = require('sherpa-onnx-node/addon.js');
  let segments;
  if (typeof addon.offlineSpeakerDiarizationProcessAsync === 'function') {
    segments = await addon.offlineSpeakerDiarizationProcessAsync(diarizer.handle, samples, (processed, all) => {
      if (all > 0) send({ id, progress: processed / all });
    });
  } else {
    segments = diarizer.process(samples);
  }
  const turns = segments.map((segment) => ({
    speaker: `S${segment.speaker}`,
    start: segment.start,
    end: segment.end,
  }));
  send({ id, ok: true, turns });
}

async function handle(message) {
  const { id, cmd } = message;
  try {
    if (cmd === 'load') {
      modelsDir = message.modelsDir;
      threads = message.threads || threads;
      loadRecognizer();
      send({ id, ok: true });
    } else if (cmd === 'transcribe') {
      transcribe(id, message.pcmPath);
    } else if (cmd === 'speakers') {
      await speakers(id, message.pcmPath, message.count || null);
    } else {
      send({ id, ok: false, error: `Unknown command: ${cmd}` });
    }
  } catch (error) {
    send({ id, ok: false, error: String((error && error.message) || error) });
  }
}

// One job at a time, in the order they arrive.
let queue = Promise.resolve();
const receive = (message) => {
  queue = queue.then(() => handle(message));
};
if (port) port.on('message', (event) => receive(event.data));
else process.on('message', receive);
