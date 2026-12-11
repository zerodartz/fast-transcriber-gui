'use strict';
// Downloads the model files once and keeps them on disk. After that nothing here touches
// the network.
//
// Each file is tried from, in order:
//   1. the link the user pasted under "Model Source…", if any
//   2. the project's GitHub mirror
//   3. the sherpa-onnx project's own releases
//
// A pasted link is either a folder that holds the files under the names in
// core/model-files.js, or a single .tar.bz2 / .tar.gz / .zip archive of the speech model.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const catalog = require('../core/model-files');

// On Windows, name the system's own tar: a different tar earlier on the PATH (Git's, say)
// cannot read drive-letter paths.
const TAR =
  process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';

const ARCHIVE = /\.(tar\.bz2|tbz2|tar\.gz|tgz|tar|zip)(\?.*)?$/i;

const cancelledError = () => Object.assign(new Error('Cancelled'), { cancelled: true });

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    fs.createReadStream(file)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')))
      .on('error', reject);
  });
}

/** Unpacks an archive with the system's tar (bsdtar on Windows 10+, GNU tar on Linux). */
function extract(archive, into) {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(into, { recursive: true });
    const child = spawn(TAR, ['-xf', archive, '-C', into], { windowsHide: true });
    let stderr = '';
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('error', () => reject(new Error('This computer has no tool to unpack the archive (tar).')));
    child.on('close', (code) =>
      code === 0 ? resolve() : reject(new Error(`The archive could not be unpacked. ${stderr.trim().split('\n').pop() || ''}`))
    );
  });
}

function listFiles(root) {
  const found = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) found.push(full);
    }
  };
  walk(root);
  return found;
}

class ModelStore {
  /**
   * @param {{dir: string, fetch?: typeof fetch, getCustomSource?: () => string,
   *   files?: typeof catalog.MODEL_FILES, mirror?: string}} options
   */
  constructor({ dir, fetch: fetchImpl, getCustomSource, files, mirror }) {
    this.dir = dir;
    this.fetch = fetchImpl || globalThis.fetch;
    this.getCustomSource = getCustomSource || (() => '');
    this.files = files || catalog.MODEL_FILES;
    this.mirror = mirror === undefined ? catalog.MIRROR : mirror;
    this.manifestPath = path.join(dir, 'models.json');
  }

  manifest() {
    try {
      return JSON.parse(fs.readFileSync(this.manifestPath, 'utf8'));
    } catch {
      return {};
    }
  }

  /** Files that are not on disk yet. A size check only: fast enough for every launch. */
  missing() {
    const manifest = this.manifest();
    return this.files.filter((file) => {
      const expected = (manifest[file.name] && manifest[file.name].size) || file.size;
      try {
        return fs.statSync(path.join(this.dir, file.name)).size !== expected;
      } catch {
        return true;
      }
    });
  }

  get totalBytes() {
    return this.files.reduce((sum, file) => sum + file.size, 0);
  }

  /**
   * Streams a URL to a file, continuing a partial download when the server allows it.
   * @returns {Promise<string>} the file's SHA-256
   */
  async download(url, destination, { onBytes, signal } = {}) {
    const part = `${destination}.part`;
    let offset = 0;
    try {
      offset = fs.statSync(part).size;
    } catch {
      offset = 0;
    }
    const headers = offset > 0 ? { Range: `bytes=${offset}-` } : {};
    let response = await this.fetch(url, { headers, signal, redirect: 'follow' });
    if (response.status === 416) {
      // The partial file is not something this server can continue: start over.
      fs.rmSync(part, { force: true });
      offset = 0;
      response = await this.fetch(url, { signal, redirect: 'follow' });
    }
    if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
    const resumed = offset > 0 && response.status === 206;
    if (!resumed) offset = 0;

    const hash = crypto.createHash('sha256');
    if (resumed) {
      await new Promise((resolve, reject) => {
        fs.createReadStream(part)
          .on('data', (chunk) => hash.update(chunk))
          .on('end', resolve)
          .on('error', reject);
      });
      if (onBytes) onBytes(offset);
    }
    const out = fs.createWriteStream(part, { flags: resumed ? 'a' : 'w' });
    try {
      for await (const chunk of response.body) {
        if (signal && signal.aborted) throw cancelledError();
        hash.update(chunk);
        if (!out.write(chunk)) await new Promise((resolve) => out.once('drain', resolve));
        if (onBytes) onBytes(chunk.length);
      }
    } finally {
      await new Promise((resolve) => out.end(resolve));
    }
    fs.renameSync(part, destination);
    return hash.digest('hex');
  }

  /**
   * Makes sure every file is on disk, downloading what is missing.
   * @param {{onProgress?: (fraction: number) => void, signal?: AbortSignal}} [options]
   */
  async ensure({ onProgress, signal } = {}) {
    fs.mkdirSync(this.dir, { recursive: true });
    const missing = this.missing();
    if (!missing.length) return;

    const wanted = missing.reduce((sum, file) => sum + file.size, 0);
    let finished = 0;
    const report = (current = 0) => onProgress && onProgress(Math.min(1, (finished + current) / wanted));
    const manifest = this.manifest();
    const scratch = fs.mkdtempSync(path.join(this.dir, '.unpack-'));
    const archives = new Map(); // url -> Promise<folder it was unpacked into>
    const custom = (this.getCustomSource() || '').trim().replace(/\/+$/, '');
    const failures = [];

    /** Downloads and unpacks an archive once, however many files come out of it. */
    const unpacked = (url, bytesItCovers) => {
      if (!archives.has(url)) {
        archives.set(
          url,
          (async () => {
            const archivePath = path.join(scratch, `archive-${archives.size}${path.extname(new URL(url).pathname)}`);
            const fullName = /\.tar\.(bz2|gz)$/i.test(new URL(url).pathname)
              ? archivePath.replace(/\.(bz2|gz)$/i, '.tar.$1')
              : archivePath;
            const expected = await this.contentLength(url, signal);
            let got = 0;
            await this.download(url, fullName, {
              signal,
              onBytes: (count) => {
                got += count;
                // The archive is smaller than the files inside it; scale to what it yields.
                report(expected ? Math.min(1, got / expected) * bytesItCovers : 0);
              },
            });
            const folder = `${fullName}.files`;
            await extract(fullName, folder);
            fs.rmSync(fullName, { force: true });
            return folder;
          })()
        );
      }
      return archives.get(url);
    };

    const accept = async (file, from, source, { verify }) => {
      const destination = path.join(this.dir, file.name);
      const digest = typeof from === 'string' ? await sha256File(from) : from.sha256;
      if (verify && digest !== file.sha256) {
        if (typeof from === 'string') fs.rmSync(from, { force: true });
        else fs.rmSync(destination, { force: true });
        throw new Error('the file did not match its checksum');
      }
      if (typeof from === 'string') {
        fs.rmSync(destination, { force: true });
        try {
          fs.renameSync(from, destination);
        } catch {
          fs.copyFileSync(from, destination);
        }
      }
      manifest[file.name] = { size: fs.statSync(destination).size, sha256: digest, source };
      fs.writeFileSync(this.manifestPath, JSON.stringify(manifest, null, 2));
    };

    try {
      for (const file of missing) {
        if (signal && signal.aborted) throw cancelledError();
        const destination = path.join(this.dir, file.name);
        const attempts = [];

        if (custom && ARCHIVE.test(custom)) {
          if (file.speechPattern) {
            attempts.push(['your link', async () => {
              const speechBytes = this.files.filter((each) => each.speechPattern).reduce((sum, each) => sum + each.size, 0);
              const folder = await unpacked(custom, speechBytes);
              const match = listFiles(folder).find((found) => file.speechPattern.test(found.split(path.sep).join('/')));
              if (!match) throw new Error(`the archive has no ${file.name.replace('parakeet-ultra.', '')}`);
              await accept(file, match, custom, { verify: false });
            }]);
          }
        } else if (custom) {
          attempts.push(['your link', async () => {
            const sha256 = await this.download(`${custom}/${file.name}`, destination, { signal, onBytes: counter(report) });
            await accept(file, { sha256 }, custom, { verify: false });
          }]);
        }
        if (this.mirror) {
          attempts.push(['the GitHub mirror', async () => {
            const sha256 = await this.download(`${this.mirror}/${file.name}`, destination, { signal, onBytes: counter(report) });
            await accept(file, { sha256 }, this.mirror, { verify: true });
          }]);
        }
        if (file.upstream && file.upstream.url) {
          attempts.push(['the original host', async () => {
            const sha256 = await this.download(file.upstream.url, destination, { signal, onBytes: counter(report) });
            await accept(file, { sha256 }, file.upstream.url, { verify: true });
          }]);
        } else if (file.upstream && file.upstream.archive) {
          attempts.push(['the original host', async () => {
            const covers = missing
              .filter((each) => each.upstream && each.upstream.archive === file.upstream.archive)
              .reduce((sum, each) => sum + each.size, 0);
            const folder = await unpacked(file.upstream.archive, covers);
            const member = path.join(folder, ...file.upstream.member.split('/'));
            if (!fs.existsSync(member)) throw new Error('the archive is missing a file');
            await accept(file, member, file.upstream.archive, { verify: true });
          }]);
        }

        let done = false;
        for (const [label, attempt] of attempts) {
          try {
            await attempt();
            done = true;
            break;
          } catch (error) {
            if (error.cancelled || (signal && signal.aborted)) throw cancelledError();
            failures.push(`${label}: ${error.message}`);
            report(0);
          }
        }
        if (!done) {
          const detail = failures.length ? ` (${failures.slice(-3).join('; ')})` : '';
          throw new Error(
            `The models could not be downloaded${detail}. Check the internet connection, or set another link under Model Source.`
          );
        }
        finished += file.size;
        report(0);
      }
    } finally {
      for (const pending of archives.values()) await pending.catch(() => {});
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  }

  async contentLength(url, signal) {
    try {
      const response = await this.fetch(url, { method: 'HEAD', signal, redirect: 'follow' });
      return Number(response.headers.get('content-length')) || 0;
    } catch {
      return 0;
    }
  }
}

/** Turns per-chunk byte counts into a running total for the progress report. */
function counter(report) {
  let total = 0;
  return (count) => {
    total += count;
    report(total);
  };
}

module.exports = { ModelStore, sha256File, ARCHIVE, TAR };
