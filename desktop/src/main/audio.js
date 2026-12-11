'use strict';
// Reads any video or audio file with the bundled ffmpeg.

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const EXE = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';

/** The bundled ffmpeg, or the one on PATH when running from source without it. */
function ffmpegPath() {
  const candidates = [
    process.env.PT_FFMPEG,
    process.resourcesPath && path.join(process.resourcesPath, 'ffmpeg', EXE),
    path.join(__dirname, '..', '..', 'vendor', 'ffmpeg', EXE),
  ];
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  return 'ffmpeg';
}

function run(args, { onStdout, signal } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(ffmpegPath(), args, { windowsHide: true });
    } catch (error) {
      reject(error);
      return;
    }
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk).slice(-20000);
    });
    child.stdout.on('data', (chunk) => onStdout && onStdout(String(chunk)));
    child.on('error', (error) =>
      reject(error.code === 'ENOENT' ? new Error('The audio reader (ffmpeg) is missing from this install.') : error)
    );
    child.on('close', (code) => resolve({ code, stderr }));
    if (signal) {
      const stop = () => child.kill();
      if (signal.aborted) stop();
      else signal.addEventListener('abort', stop, { once: true });
    }
  });
}

/** What ffmpeg says about a file. Exported for tests. */
function parseProbe(stderr) {
  const durationMatch = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(stderr);
  const duration = durationMatch
    ? Number(durationMatch[1]) * 3600 + Number(durationMatch[2]) * 60 + Number(durationMatch[3])
    : null;
  let frameRate = null;
  let hasAudio = false;
  for (const line of stderr.split(/\r?\n/)) {
    if (!/^\s*Stream #/.test(line)) continue;
    if (/: Audio:/.test(line)) hasAudio = true;
    // Cover art inside an audio file is listed as video; it has no frame rate that matters.
    if (/: Video:/.test(line) && !/attached pic/.test(line) && frameRate === null) {
      const fps = /([\d.]+) fps/.exec(line) || /([\d.]+) tbr/.exec(line);
      if (fps && Number(fps[1]) >= 1 && Number(fps[1]) <= 240) frameRate = Number(fps[1]);
    }
  }
  return { duration, frameRate, hasAudio };
}

/** @returns {Promise<{duration: number|null, frameRate: number|null, hasAudio: boolean}>} */
async function probe(file) {
  const { stderr } = await run(['-hide_banner', '-nostdin', '-i', file]);
  return parseProbe(stderr);
}

/**
 * Writes the file's sound as raw 16 kHz mono 32-bit float samples.
 * @param {(fraction: number) => void} [onProgress]
 */
async function decode(file, outPath, { duration, onProgress, signal } = {}) {
  const args = [
    '-hide_banner', '-nostdin', '-v', 'error', '-progress', 'pipe:1',
    '-i', file, '-vn', '-sn', '-dn', '-map', '0:a:0', '-ac', '1', '-ar', '16000', '-f', 'f32le', '-y', outPath,
  ];
  const { code, stderr } = await run(args, {
    signal,
    onStdout: (text) => {
      const match = /out_time_(?:us|ms)=(\d+)/.exec(text);
      if (match && duration && onProgress) onProgress(Math.min(1, Number(match[1]) / 1e6 / duration));
    },
  });
  if (signal && signal.aborted) {
    const error = new Error('Cancelled');
    error.cancelled = true;
    throw error;
  }
  if (code !== 0) {
    const reason = stderr.trim().split(/\r?\n/).pop() || `ffmpeg exited with code ${code}`;
    throw new Error(`This file could not be read. ${reason}`);
  }
  if (onProgress) onProgress(1);
}

module.exports = { ffmpegPath, probe, parseProbe, decode };
