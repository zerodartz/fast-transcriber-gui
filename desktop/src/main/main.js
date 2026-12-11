'use strict';
// Parakeet Transcriber for Windows and Linux. This file owns the app's state; the window
// (src/renderer) only draws it. It follows the Mac app's AppModel.swift.

const { app, BrowserWindow, Menu, clipboard, dialog, ipcMain, net, shell, utilityProcess } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EngineClient } = require('./engine-client');
const { ModelStore } = require('./models');
const { Settings } = require('./settings');
const { transcribeFile, relabel } = require('./pipeline');
const { EXPORT_FORMATS } = require('../core/transcript');
const glossary = require('../core/glossary');
const { MIRROR, TOTAL_BYTES } = require('../core/model-files');

const APP_NAME = 'Parakeet Transcriber';
const MEDIA_EXTENSIONS = [
  'mp4', 'mov', 'm4v', 'mkv', 'webm', 'avi', 'm4a', 'mp3', 'wav', 'aac', 'flac', 'ogg', 'opus', 'aiff', 'aif', 'wma',
];

app.setName(APP_NAME);
// Build machines have no graphics card; drawing in software makes their screenshots reliable.
if (process.env.PT_SMOKE_DIR) app.disableHardwareAcceleration();

function dataDir() {
  if (process.env.PT_DATA_DIR) return process.env.PT_DATA_DIR;
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) return path.join(process.env.LOCALAPPDATA, APP_NAME);
  if (process.platform === 'linux') {
    return path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'parakeet-transcriber');
  }
  return app.getPath('userData');
}

const paths = {
  data: dataDir(),
  get models() {
    return process.env.PT_MODELS_DIR || path.join(this.data, 'models');
  },
  get glossary() {
    return path.join(this.data, 'glossary.txt');
  },
  get settings() {
    return path.join(this.data, 'settings.json');
  },
  work: path.join(app.getPath('temp'), `parakeet-transcriber-${process.pid}`),
  get starterGlossary() {
    const packaged = path.join(process.resourcesPath || '', 'default-glossary.txt');
    return fs.existsSync(packaged) ? packaged : path.join(__dirname, '..', '..', '..', 'Resources', 'default-glossary.txt');
  },
};

const settings = new Settings(paths.settings);
const store = new ModelStore({
  dir: paths.models,
  fetch: (url, options) => net.fetch(url, options),
  getCustomSource: () => settings.get('modelSource'),
});
const engine = new EngineClient({
  modelsDir: paths.models,
  fork: (script) => utilityProcess.fork(script, [], { serviceName: 'Speech engine', stdio: 'inherit' }),
});

/** @type {BrowserWindow|null} */
let window = null;
let transcript = null;
let transcriptVersion = 0;
let pcmPath = null;
let jobAbort = null;
let modelAbort = null;

const state = {
  modelState: { kind: 'checking' },
  job: { kind: 'idle' },
  file: null,
  notice: null,
  isRelabeling: false,
  relabelFraction: null,
};

// MARK: - Telling the window

let pushTimer = null;
function snapshot() {
  return {
    ...state,
    platform: process.platform,
    downloadSize: `about ${Math.round(TOTAL_BYTES / 1e8) * 100} MB`,
    transcript: transcript ? { ...transcript.view(), version: transcriptVersion } : null,
    settings: { showTimestamps: settings.get('showTimestamps'), speakerSetting: settings.get('speakerSetting') },
    formats: EXPORT_FORMATS.map(({ id, menuTitle, needsTimings }) => ({ id, menuTitle, needsTimings })),
  };
}
function push() {
  if (pushTimer) return;
  pushTimer = setTimeout(() => {
    pushTimer = null;
    if (window && !window.isDestroyed()) window.webContents.send('state', snapshot());
  }, 40);
}
function setModel(modelState) {
  state.modelState = modelState;
  push();
}
function setJob(job) {
  state.job = job;
  push();
}

const isWorking = () => !['idle', 'failed'].includes(state.job.kind);

// MARK: - Models

async function prepareModels() {
  if (modelAbort) modelAbort.abort();
  const abort = new AbortController();
  modelAbort = abort;
  setModel({ kind: 'checking' });
  try {
    if (store.missing().length) {
      setModel({ kind: 'contacting' });
      await store.ensure({
        signal: abort.signal,
        onProgress: (fraction) => abort === modelAbort && setModel({ kind: 'downloading', fraction }),
      });
    }
    if (abort !== modelAbort) return;
    setModel({ kind: 'preparing' });
    await engine.load();
    if (abort !== modelAbort) return;
    setModel({ kind: 'ready' });
    if (state.job.kind === 'waitingForModel') runJob();
  } catch (error) {
    if (abort !== modelAbort || error.cancelled) return;
    setModel({ kind: 'failed', message: error.message });
    if (state.job.kind === 'waitingForModel') {
      setJob({ kind: 'failed', message: 'The speech model is not ready yet. See the bar below.' });
    }
  }
}

// MARK: - Files

function removeAudioCopy() {
  if (pcmPath) fs.rmSync(pcmPath, { force: true });
  pcmPath = null;
}

function resetResult() {
  transcript = null;
  transcriptVersion += 1;
  removeAudioCopy();
  state.notice = null;
  state.isRelabeling = false;
  state.relabelFraction = null;
}

function setFile(file) {
  if (isWorking() || !file) return;
  let stats;
  try {
    stats = fs.statSync(file);
  } catch {
    return;
  }
  if (!stats.isFile()) return;
  resetResult();
  const home = os.homedir();
  const dir = path.dirname(file);
  state.file = {
    path: file,
    name: path.basename(file),
    dir: dir.startsWith(home) ? `~${dir.slice(home.length)}` : dir,
    isAudio: /\.(m4a|mp3|wav|aac|flac|ogg|opus|aiff?|wma)$/i.test(file),
  };
  setJob({ kind: 'idle' });
}

async function chooseFile() {
  if (isWorking() || !window) return;
  const result = await dialog.showOpenDialog(window, {
    title: 'Choose a video or audio file',
    properties: ['openFile'],
    filters: [
      { name: 'Video and audio', extensions: MEDIA_EXTENSIONS },
      { name: 'All files', extensions: ['*'] },
    ],
  });
  if (!result.canceled && result.filePaths[0]) setFile(result.filePaths[0]);
}

// MARK: - Transcribing

function startTranscription(speakerSetting) {
  if (!state.file || isWorking()) return;
  if (Number.isInteger(speakerSetting)) settings.set('speakerSetting', speakerSetting);
  resetResult();
  if (state.modelState.kind === 'ready') {
    runJob();
  } else {
    setJob({ kind: 'waitingForModel' });
    if (state.modelState.kind === 'failed') prepareModels();
  }
}

async function runJob() {
  const abort = new AbortController();
  jobAbort = abort;
  setJob({ kind: 'readingAudio', fraction: 0 });
  try {
    const result = await transcribeFile({
      file: state.file.path,
      speakerSetting: settings.get('speakerSetting'),
      glossaryText: loadGlossary(),
      engine,
      workDir: paths.work,
      signal: abort.signal,
      onStage: (kind, fraction) => {
        if (jobAbort === abort && state.job.kind !== 'cancelling') setJob({ kind, fraction });
      },
    });
    if (jobAbort !== abort) {
      fs.rmSync(result.pcmPath, { force: true });
      return;
    }
    transcript = result.transcript;
    transcriptVersion += 1;
    pcmPath = result.pcmPath;
    state.notice = result.notice;
    setJob({ kind: 'idle' });
  } catch (error) {
    if (jobAbort !== abort) return;
    if (error.cancelled || abort.signal.aborted) {
      setJob({ kind: 'idle' });
      // The engine was stopped to cancel; bring it back for the next file.
      engine.load().catch(() => {});
    } else {
      setJob({ kind: 'failed', message: error.message });
    }
  } finally {
    if (jobAbort === abort) jobAbort = null;
  }
}

function cancel() {
  if (state.job.kind === 'waitingForModel') {
    setJob({ kind: 'idle' });
    return;
  }
  if (!jobAbort) return;
  setJob({ kind: 'cancelling' });
  jobAbort.abort();
  engine.stop();
}

async function updateSpeakers(speakerSetting) {
  if (!Number.isInteger(speakerSetting)) return;
  settings.set('speakerSetting', speakerSetting);
  if (!transcript || !transcript.hasTimings || state.isRelabeling || !pcmPath) {
    push();
    return;
  }
  const current = transcript;
  state.isRelabeling = true;
  state.relabelFraction = null;
  state.notice = null;
  push();
  try {
    await relabel({
      transcript: current,
      pcmPath,
      speakerSetting,
      engine,
      onProgress: (fraction) => {
        state.relabelFraction = fraction;
        push();
      },
    });
  } catch (error) {
    if (!error.cancelled) state.notice = `Speakers could not be detected. ${error.message}`;
  }
  if (transcript === current) transcriptVersion += 1;
  state.isRelabeling = false;
  state.relabelFraction = null;
  push();
}

// MARK: - Glossary, copy, save

function loadGlossary() {
  for (const file of [paths.glossary, paths.starterGlossary]) {
    try {
      return fs.readFileSync(file, 'utf8');
    } catch {
      // try the next one
    }
  }
  return glossary.TEMPLATE;
}

function saveGlossary(text) {
  if (typeof text !== 'string') return;
  try {
    fs.mkdirSync(path.dirname(paths.glossary), { recursive: true });
    fs.writeFileSync(paths.glossary, text);
  } catch (error) {
    dialog.showErrorBox('The glossary could not be saved', error.message);
  }
}

async function save(formatId, timestamps) {
  if (!transcript || !window) return;
  let format = EXPORT_FORMATS.find((each) => each.id === formatId) || EXPORT_FORMATS[0];
  // Without per-word times only the plain layouts can be written.
  if (format.needsTimings && !transcript.hasTimings) format = EXPORT_FORMATS.find((each) => each.id === 'text');
  const folder = state.file ? path.dirname(state.file.path) : app.getPath('documents');
  const result = await dialog.showSaveDialog(window, {
    defaultPath: path.join(folder, `${transcript.title}.${format.extension}`),
    filters: [{ name: format.menuTitle, extensions: [format.extension] }],
  });
  if (result.canceled || !result.filePath) return;
  try {
    fs.writeFileSync(result.filePath, transcript.export(format.id, Boolean(timestamps)));
  } catch (error) {
    dialog.showErrorBox('The file could not be saved', error.message);
  }
}

// MARK: - Window

function createWindow() {
  window = new BrowserWindow({
    width: 780,
    height: 620,
    minWidth: 580,
    minHeight: 440,
    useContentSize: true,
    title: APP_NAME,
    backgroundColor: '#eaeaea',
    show: false,
    icon: path.join(__dirname, '..', '..', 'assets', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: false },
  });
  window.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  window.once('ready-to-show', () => window.show());
  if (process.env.PT_SMOKE_DIR) {
    window.webContents.on('console-message', (details) => console.log(`[window] ${details.message} (${details.sourceId}:${details.lineNumber})`));
    window.webContents.on('preload-error', (_event, file, error) => console.log(`[preload] ${file}: ${error.stack || error}`));
  }
  // Links never open inside the app window.
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.on('closed', () => {
    window = null;
  });
}

const handlers = {
  ready: () => snapshot(),
  chooseFile,
  dropFile: (file) => typeof file === 'string' && setFile(file),
  transcribe: startTranscription,
  cancel,
  clear: () => {
    if (isWorking()) return;
    resetResult();
    state.file = null;
    setJob({ kind: 'idle' });
  },
  copy: (timestamps) => transcript && clipboard.writeText(transcript.plainText(Boolean(timestamps))),
  save,
  setSpeakers: updateSpeakers,
  setSetting: (key, value) => {
    settings.set(key, value);
    push();
  },
  getGlossary: loadGlossary,
  saveGlossary,
  getModelSource: () => ({ custom: settings.get('modelSource'), mirror: MIRROR }),
  setModelSource: (link) => {
    if (typeof link !== 'string') return;
    const changed = link.trim() !== settings.get('modelSource');
    settings.set('modelSource', link.trim());
    // A new link matters only while something still has to be downloaded.
    if (changed && store.missing().length) prepareModels();
  },
  showModels: () => {
    fs.mkdirSync(paths.models, { recursive: true });
    shell.openPath(paths.models);
  },
  retryModels: prepareModels,
};

if (!app.requestSingleInstanceLock() && !process.env.PT_SMOKE_DIR) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!window) return;
    if (window.isMinimized()) window.restore();
    window.focus();
  });
  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    for (const [channel, handler] of Object.entries(handlers)) {
      ipcMain.handle(channel, (_event, ...args) => handler(...args));
    }
    createWindow();
    prepareModels();
    if (process.env.PT_SMOKE_DIR) {
      require('./smoke').run({ window: () => window, state, setFile, startTranscription, getTranscript: () => transcript });
    }
  });
  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => {
    engine.stop();
    fs.rmSync(paths.work, { recursive: true, force: true });
  });
}
