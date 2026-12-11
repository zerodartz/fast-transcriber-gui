'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseProbe } = require('../src/main/audio');

test('reads duration and frame rate of a video', () => {
  const info = parseProbe(`Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'x.mp4':
  Duration: 00:25:11.04, start: 0.000000, bitrate: 131 kb/s
  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p, 1920x1080, 2 kb/s, 25 fps, 25 tbr, 12800 tbn (default)
  Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 44100 Hz, stereo, fltp, 123 kb/s (default)`);
  assert.equal(info.duration, 25 * 60 + 11.04);
  assert.equal(info.frameRate, 25);
  assert.equal(info.hasAudio, true);
});

test('fractional frame rates are kept', () => {
  assert.equal(parseProbe('  Stream #0:0: Video: h264, yuv420p, 1280x720, 29.97 fps, 29.97 tbr\n  Stream #0:1: Audio: aac').frameRate, 29.97);
});

test('cover art in an audio file is not a frame rate', () => {
  const info = parseProbe(`  Duration: 00:03:00.00, start: 0.0
  Stream #0:0: Audio: mp3, 44100 Hz, stereo, fltp, 192 kb/s
  Stream #0:1: Video: mjpeg (Baseline), yuvj420p, 600x600, 90k tbr, 90k tbn (attached pic)`);
  assert.equal(info.frameRate, null);
  assert.equal(info.hasAudio, true);
});

test('a file without sound is reported as such', () => {
  assert.equal(parseProbe('  Duration: N/A\n  Stream #0:0: Video: h264, 30 fps').hasAudio, false);
  assert.equal(parseProbe('garbage').duration, null);
});
