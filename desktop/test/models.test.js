'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { ModelStore, TAR } = require('../src/main/models');

const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');
const CONTENT = { 'a.onnx': 'A'.repeat(5000), 'tokens.txt': 'tok\n', 'b.onnx': 'BBBB' };

function serve(routes) {
  const hits = [];
  const server = http.createServer((request, response) => {
    hits.push(request.url);
    const body = routes[request.url];
    if (body === undefined) {
      response.writeHead(404).end();
      return;
    }
    const range = /bytes=(\d+)-/.exec(request.headers.range || '');
    if (range) {
      const from = Number(range[1]);
      response.writeHead(206, { 'content-length': body.length - from });
      response.end(body.slice(from));
    } else {
      response.writeHead(200, { 'content-length': body.length });
      response.end(body);
    }
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () =>
    resolve({ url: `http://127.0.0.1:${server.address().port}`, hits, close: () => server.close() })));
}

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pt-models-test-'));

function catalogFor(base) {
  return [
    { name: 'a.onnx', size: 5000, sha256: sha(CONTENT['a.onnx']), upstream: { url: `${base}/up/a.onnx` },
      speechPattern: /(^|\/)encoder[^/]*\.onnx$/ },
    { name: 'tokens.txt', size: 4, sha256: sha(CONTENT['tokens.txt']), upstream: { archive: `${base}/up/pack.tar.gz`, member: 'pack/tokens.txt' },
      speechPattern: /(^|\/)tokens\.txt$/ },
    { name: 'b.onnx', size: 4, sha256: sha(CONTENT['b.onnx']), upstream: { archive: `${base}/up/pack.tar.gz`, member: 'pack/b.onnx' } },
  ];
}

function tarball(files) {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'pack'));
  for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(dir, 'pack', name), body);
  // The same tar the app uses: on Windows a different one on the PATH cannot read C:\\ paths.
  execFileSync(TAR, ['-czf', path.join(dir, 'pack.tar.gz'), '-C', dir, 'pack']);
  return fs.readFileSync(path.join(dir, 'pack.tar.gz'));
}

test('downloads from the mirror, verifies checksums, then needs no network', async () => {
  const server = await serve(Object.fromEntries(Object.entries(CONTENT).map(([name, body]) => [`/mirror/${name}`, Buffer.from(body)])));
  try {
    const dir = tmp();
    const store = new ModelStore({ dir, files: catalogFor(server.url), mirror: `${server.url}/mirror` });
    assert.equal(store.missing().length, 3);
    const seen = [];
    await store.ensure({ onProgress: (fraction) => seen.push(fraction) });
    assert.equal(store.missing().length, 0);
    assert.equal(fs.readFileSync(path.join(dir, 'a.onnx'), 'utf8'), CONTENT['a.onnx']);
    assert.equal(seen[seen.length - 1], 1);
    assert.ok(seen.every((fraction, index) => fraction >= 0 && fraction <= 1 && (index === 0 || fraction >= seen[index - 1] - 1e-9)));
    const before = server.hits.length;
    await store.ensure();
    assert.equal(server.hits.length, before, 'a second run must not touch the network');
  } finally {
    server.close();
  }
});

test('falls back to the original host when the mirror is gone, including files inside an archive', async () => {
  const server = await serve({
    '/up/a.onnx': Buffer.from(CONTENT['a.onnx']),
    '/up/pack.tar.gz': tarball({ 'tokens.txt': CONTENT['tokens.txt'], 'b.onnx': CONTENT['b.onnx'] }),
  });
  try {
    const dir = tmp();
    const store = new ModelStore({ dir, files: catalogFor(server.url), mirror: `${server.url}/mirror` });
    await store.ensure();
    assert.equal(store.missing().length, 0);
    assert.equal(fs.readFileSync(path.join(dir, 'b.onnx'), 'utf8'), 'BBBB');
    assert.equal(server.hits.filter((url) => url === '/up/pack.tar.gz' ).length <= 2, true, 'the archive is fetched once (plus a size check)');
    assert.deepEqual(fs.readdirSync(dir).filter((name) => name.startsWith('.unpack')), []);
  } finally {
    server.close();
  }
});

test('rejects a corrupted file and reports a readable error', async () => {
  const server = await serve({ '/mirror/a.onnx': Buffer.from('X'.repeat(5000)) });
  try {
    const store = new ModelStore({ dir: tmp(), files: catalogFor(server.url).slice(0, 1).map((file) => ({ ...file, upstream: null })), mirror: `${server.url}/mirror` });
    await assert.rejects(store.ensure(), /could not be downloaded.*checksum.*Model Source/s);
    assert.equal(store.missing().length, 1);
  } finally {
    server.close();
  }
});

test('a pasted folder link is tried first and its files are accepted as they are', async () => {
  const server = await serve({
    '/mine/a.onnx': Buffer.from('custom-build'),
    '/mirror/tokens.txt': Buffer.from(CONTENT['tokens.txt']),
    '/mirror/b.onnx': Buffer.from(CONTENT['b.onnx']),
  });
  try {
    const dir = tmp();
    const store = new ModelStore({ dir, files: catalogFor(server.url), mirror: `${server.url}/mirror`, getCustomSource: () => `${server.url}/mine/` });
    await store.ensure();
    assert.equal(fs.readFileSync(path.join(dir, 'a.onnx'), 'utf8'), 'custom-build');
    assert.equal(store.missing().length, 0, 'a custom file of a different size still counts as present');
  } finally {
    server.close();
  }
});

test('a pasted archive link supplies the speech model files', async () => {
  const server = await serve({
    '/mine/model.tar.gz': tarball({ 'encoder.int8.onnx': 'ENC', 'tokens.txt': 'T' }),
    '/mirror/b.onnx': Buffer.from(CONTENT['b.onnx']),
  });
  try {
    const dir = tmp();
    const store = new ModelStore({ dir, files: catalogFor(server.url), mirror: `${server.url}/mirror`, getCustomSource: () => `${server.url}/mine/model.tar.gz` });
    await store.ensure();
    assert.equal(fs.readFileSync(path.join(dir, 'a.onnx'), 'utf8'), 'ENC');
    assert.equal(fs.readFileSync(path.join(dir, 'tokens.txt'), 'utf8'), 'T');
    assert.equal(fs.readFileSync(path.join(dir, 'b.onnx'), 'utf8'), 'BBBB');
  } finally {
    server.close();
  }
});

test('continues a partial download', async () => {
  const server = await serve({ '/mirror/a.onnx': Buffer.from(CONTENT['a.onnx']) });
  try {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'a.onnx.part'), CONTENT['a.onnx'].slice(0, 1234));
    const store = new ModelStore({ dir, files: catalogFor(server.url).slice(0, 1), mirror: `${server.url}/mirror` });
    await store.ensure();
    assert.equal(fs.readFileSync(path.join(dir, 'a.onnx'), 'utf8'), CONTENT['a.onnx']);
  } finally {
    server.close();
  }
});
