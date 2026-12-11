'use strict';
// Talks to the speech engine process (src/engine/worker.js).

const os = require('os');
const path = require('path');

const WORKER = path.join(__dirname, '..', 'engine', 'worker.js');

function defaultThreads() {
  const cores = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
  return Math.max(1, Math.min(8, cores <= 4 ? cores : Math.ceil(cores * 0.75)));
}

class EngineClient {
  /**
   * @param {{fork: (script: string) => {postMessage: Function, on: Function, kill: Function},
   *   modelsDir: string, threads?: number}} options
   *   `fork` starts the worker: Electron's utilityProcess.fork, or a wrapper around
   *   child_process.fork when run from plain Node.
   */
  constructor({ fork, modelsDir, threads }) {
    this.fork = fork;
    this.modelsDir = modelsDir;
    this.threads = threads || defaultThreads();
    this.child = null;
    this.pending = new Map();
    this.nextId = 1;
    this.loaded = null;
  }

  start() {
    if (this.child) return;
    const child = this.fork(WORKER);
    this.child = child;
    child.on('message', (message) => {
      const job = this.pending.get(message.id);
      if (!job) return;
      if (message.progress !== undefined) {
        if (job.onProgress) job.onProgress(message.progress);
        return;
      }
      this.pending.delete(message.id);
      if (message.maxRssMB) this.maxRssMB = message.maxRssMB;
      if (message.ok) job.resolve(message);
      else job.reject(new Error(message.error));
    });
    child.on('exit', (code) => {
      if (this.child !== child) return;
      this.child = null;
      this.loaded = null;
      const error = new Error(
        this.stopping ? 'Cancelled' : `The speech engine stopped unexpectedly (code ${code}).`
      );
      error.cancelled = Boolean(this.stopping);
      this.stopping = false;
      for (const job of this.pending.values()) job.reject(error);
      this.pending.clear();
    });
  }

  request(message, onProgress) {
    this.start();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, onProgress });
      this.child.postMessage({ ...message, id });
    });
  }

  /** Loads the speech model. Safe to call more than once. */
  load() {
    if (!this.loaded) {
      this.loaded = this.request({ cmd: 'load', modelsDir: this.modelsDir, threads: this.threads });
      this.loaded.catch(() => {
        this.loaded = null;
      });
    }
    return this.loaded;
  }

  /** @returns {Promise<{words: {text:string,start:number,end:number}[], duration: number}>} */
  async transcribe(pcmPath, onProgress) {
    await this.load();
    return this.request({ cmd: 'transcribe', pcmPath }, onProgress);
  }

  /**
   * @param {number|null} count exact number of speakers, or null to detect it
   * @returns {Promise<{speaker:string,start:number,end:number}[]>}
   */
  async speakers(pcmPath, count, onProgress) {
    await this.load();
    return (await this.request({ cmd: 'speakers', pcmPath, count }, onProgress)).turns;
  }

  /** Stops whatever is running. The engine starts again on the next request. */
  stop() {
    if (!this.child) return;
    this.stopping = true;
    this.child.kill();
  }
}

/** A `fork` for plain Node (tests, the self-test script). */
function nodeFork(script) {
  const child = require('child_process').fork(script, [], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
  return {
    postMessage: (message) => child.send(message),
    on: (event, listener) => child.on(event, listener),
    kill: () => child.kill(),
  };
}

module.exports = { EngineClient, nodeFork, defaultThreads };
