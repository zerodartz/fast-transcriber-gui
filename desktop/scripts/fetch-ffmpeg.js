#!/usr/bin/env node
'use strict';
// Puts ffmpeg into vendor/ffmpeg for the packaged app to carry.
//
// It comes from the BtbN builds (https://github.com/BtbN/FFmpeg-Builds), LGPL variant,
// which is the one that may be shipped next to an app without affecting the app's licence.
// Only ffmpeg itself is kept; ffprobe and ffplay are not needed.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const BASE = 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest';
const BUILDS = {
  'win32-x64': { file: 'ffmpeg-master-latest-win64-lgpl.zip', exe: 'ffmpeg.exe' },
  'linux-x64': { file: 'ffmpeg-master-latest-linux64-lgpl.tar.xz', exe: 'ffmpeg' },
};

async function main() {
  const key = `${process.platform}-${process.arch}`;
  const build = BUILDS[key];
  if (!build) throw new Error(`No ffmpeg build is listed for ${key}.`);
  const target = path.join(__dirname, '..', 'vendor', 'ffmpeg');
  const exe = path.join(target, build.exe);
  if (fs.existsSync(exe)) {
    console.log(`ffmpeg is already in ${target}`);
    return;
  }
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-ffmpeg-'));
  const archive = path.join(work, build.file);
  console.log(`Downloading ${build.file}…`);
  // curl ships with Windows 10+, macOS and every Linux build machine, and follows proxies.
  execFileSync('curl', ['-fL', '--retry', '3', '-o', archive, `${BASE}/${build.file}`], { stdio: 'inherit' });
  // Windows' own tar reads .zip; a different tar earlier on the PATH (Git's) does not.
  const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
  execFileSync(tar, ['-xf', archive, '-C', work], { stdio: 'inherit' });

  const find = (dir, name) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        const found = find(full, name);
        if (found) return found;
      } else if (entry.name === name) return full;
    }
    return null;
  };
  const found = find(work, build.exe);
  if (!found) throw new Error('The download did not contain ffmpeg.');
  fs.mkdirSync(target, { recursive: true });
  fs.copyFileSync(found, exe);
  fs.chmodSync(exe, 0o755);
  const licence = find(work, 'LICENSE.txt');
  if (licence) fs.copyFileSync(licence, path.join(target, 'FFMPEG-LICENSE.txt'));
  fs.rmSync(work, { recursive: true, force: true });
  console.log(execFileSync(exe, ['-version']).toString().split('\n')[0]);
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
