'use strict';
// Draws whatever state the main process sends. All decisions are made there.

const bridge = window.api; // set by src/main/preload.js
const main = document.getElementById('main');
const statusbar = document.getElementById('statusbar');
const backdrop = document.getElementById('backdrop');
const sheet = document.getElementById('sheet');
const menu = document.getElementById('menu');

let state = null;
let isTargeted = false;
let justCopied = false;
let drawnPane = null;
let drawnTranscript = -1;

// MARK: - Small helpers

function h(tag, props, ...children) {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') element.className = value;
    else if (key.startsWith('on')) element.addEventListener(key.slice(2), value);
    else if (key === 'html') element.innerHTML = value;
    else if (value === true) element.setAttribute(key, '');
    else element.setAttribute(key, value);
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    element.append(child.nodeType ? child : document.createTextNode(String(child)));
  }
  return element;
}

const svg = (width, height, body, viewBox) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${viewBox || `0 0 ${width} ${height}`}" ` +
  `fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

const ICONS = {
  wave: svg(46, 50, [[4, 19, 31], [13, 9, 41], [23, 2, 48], [33, 11, 39], [42, 17, 33]]
    .map(([x, top, bottom]) => `<path d="M${x} ${top}V${bottom}" stroke-width="2.6"/>`).join('')),
  copy: svg(14, 16, '<rect x="1" y="4" width="8.5" height="11" rx="1.6" stroke-width="1.2"/>' +
    '<path d="M4.5 4V2.6A1.6 1.6 0 0 1 6.1 1h3.2L13 4.7v6.7a1.6 1.6 0 0 1-1.6 1.6H9.5M9.3 1v3.7H13" stroke-width="1.2"/>'),
  check: svg(14, 16, '<path d="M2.5 8.5 5.8 12 11.5 4.5" stroke-width="1.6"/>'),
  save: svg(13, 16, '<path d="M4 5.5H2.6A1.6 1.6 0 0 0 1 7.1v6.3A1.6 1.6 0 0 0 2.6 15h7.8a1.6 1.6 0 0 0 1.6-1.6V7.1a1.6 1.6 0 0 0-1.6-1.6H9" stroke-width="1.2"/>' +
    '<path d="M6.5 1.5v8.3M4 7.6l2.5 2.5L9 7.6" stroke-width="1.2"/>'),
  plus: svg(12, 16, '<path d="M6 2.5v11M.5 8h11" stroke-width="1.3"/>'),
  chevron: svg(8, 16, '<path d="M1 6.5 4 9.5l3-3" stroke-width="1.5"/>'),
  tick: svg(10, 10, '<path d="M2 5.4 4.2 7.6 8 2.8" stroke="#fff" stroke-width="1.7"/>'),
  ok: '<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 13 13" aria-hidden="true">' +
    '<circle cx="6.5" cy="6.5" r="6.5" fill="var(--green)"/><path d="M3.6 6.8 5.7 8.9 9.5 4.4" fill="none" stroke="#fff" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  warning: '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="13" viewBox="0 0 14 13" aria-hidden="true">' +
    '<path d="M7 .8a1 1 0 0 1 .87.5l5.5 9.7a1 1 0 0 1-.87 1.5H1.5a1 1 0 0 1-.87-1.5L6.13 1.3A1 1 0 0 1 7 .8Z" fill="currentColor"/>' +
    '<path d="M7 4.6v3.3" stroke="#fff" stroke-width="1.4" stroke-linecap="round"/><circle cx="7" cy="10" r=".85" fill="#fff"/></svg>',
  mute: svg(40, 36, '<path d="M4 13h6l9-7v24l-9-7H4zM26 13l10 10M36 13 26 23" stroke-width="2.2"/>'),
  video: '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64" aria-hidden="true">' +
    '<path d="M14 4h26l12 12v40a4 4 0 0 1-4 4H14a4 4 0 0 1-4-4V8a4 4 0 0 1 4-4Z" fill="#fff" stroke="#c4c4c4"/>' +
    '<path d="M40 4v9a3 3 0 0 0 3 3h9" fill="#ededed" stroke="#c4c4c4"/>' +
    '<rect x="19" y="27" width="26" height="19" rx="3" fill="#2573f9"/><path d="M28.5 32v9l8-4.5z" fill="#fff"/></svg>',
  audio: '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64" aria-hidden="true">' +
    '<path d="M14 4h26l12 12v40a4 4 0 0 1-4 4H14a4 4 0 0 1-4-4V8a4 4 0 0 1 4-4Z" fill="#fff" stroke="#c4c4c4"/>' +
    '<path d="M40 4v9a3 3 0 0 0 3 3h9" fill="#ededed" stroke="#c4c4c4"/>' +
    '<path d="M21 33v8M26.5 28v18M32 24v26M37.5 29v16M43 33v8" stroke="#2573f9" stroke-width="2.6" stroke-linecap="round"/></svg>',
};

const icon = (name) => h('span', { class: `icon ${name}`, html: ICONS[name] });
const percent = (fraction) => Math.round(Math.min(1, Math.max(0, fraction || 0)) * 100);
const isWorking = () => !['idle', 'failed'].includes(state.job.kind);
const placeName = () => (state.platform === 'win32' ? 'this PC' : state.platform === 'darwin' ? 'this Mac' : 'this computer');

function progress(fraction) {
  const known = typeof fraction === 'number';
  return h('div', { class: `progress${known ? '' : ' unknown'}` }, h('i', { style: known ? `width:${percent(fraction)}%` : null }));
}

function speakerPicker(selected, onChange, disabled) {
  const option = (value, label) => h('option', { value, selected: value === selected }, label);
  const select = h(
    'select',
    { class: 'select', id: 'speakers', disabled, onchange: () => onChange(Number(select.value)) },
    option(0, 'Detect automatically'),
    h('hr'),
    [2, 3, 4, 5, 6, 7, 8].map((count) => option(count, `${count} speakers`)),
    h('hr'),
    option(-1, "Don't label speakers")
  );
  select.value = String(selected);
  return h('label', { class: 'picker' }, 'Speakers', select);
}

// MARK: - Drop screen

function dropPane() {
  const stack = h('div', { class: 'stack' });
  if (state.file) {
    stack.append(
      h(
        'div',
        { class: 'group' },
        icon(state.file.isAudio ? 'audio' : 'video'),
        h('div', { class: 'title3' }, state.file.name),
        h('div', { class: 'callout secondary path' }, h('bdi', null, state.file.dir)),
        h('div', { class: 'nudge' }, speakerPicker(state.settings.speakerSetting, (value) => bridge.setSetting('speakerSetting', value))),
        h(
          'button',
          { class: 'button large prominent nudge', id: 'transcribe', onclick: () => bridge.transcribe(state.settings.speakerSetting) },
          'Transcribe'
        ),
        h('button', { class: 'link', onclick: () => bridge.chooseFile() }, 'Choose Another File…')
      )
    );
  } else {
    stack.append(
      h(
        'div',
        { class: 'group' },
        h('span', { class: 'wave', html: ICONS.wave }),
        h('div', { class: 'title2' }, 'Drop a video or audio file here'),
        h('div', { class: 'secondary' }, 'MP4, MOV, M4A, MP3, WAV and other common formats'),
        h('button', { class: 'button large nudge', id: 'choose', onclick: () => bridge.chooseFile() }, 'Choose File…')
      )
    );
  }
  if (state.job.kind === 'failed') {
    stack.append(h('div', { class: 'problem' }, icon('warning'), h('span', null, state.job.message)));
  }
  return h(
    'div',
    { class: `drop${isTargeted ? ' targeted' : ''}` },
    h('span', { html: '<svg class="dash" aria-hidden="true"><rect width="100%" height="100%" rx="15.25"/></svg>' }),
    stack
  );
}

// MARK: - Progress screen

function workingCaption() {
  const { kind, fraction } = state.job;
  if (kind === 'waitingForModel') return 'Will start as soon as the speech model is ready';
  if (kind === 'readingAudio') return `Reading audio… ${percent(fraction)}%`;
  if (kind === 'transcribing') return `Transcribing… ${percent(fraction)}%`;
  if (kind === 'detectingSpeakers') return typeof fraction === 'number' ? `Detecting speakers… ${percent(fraction)}%` : 'Detecting speakers…';
  if (kind === 'cancelling') return 'Stopping…';
  return '';
}

function workingPane() {
  const { kind, fraction } = state.job;
  const known = ['readingAudio', 'transcribing', 'detectingSpeakers'].includes(kind) && typeof fraction === 'number';
  return h(
    'div',
    { class: 'working' },
    h('div', { class: 'title3' }, state.file ? state.file.name : ''),
    progress(known ? fraction : null),
    h('div', { class: 'secondary digits', id: 'caption' }, workingCaption()),
    h('button', { class: 'button', disabled: kind === 'cancelling', onclick: () => bridge.cancel() }, 'Cancel')
  );
}

// MARK: - Transcript screen

function closeMenu() {
  menu.hidden = true;
  menu.replaceChildren();
}

function openSaveMenu(anchor) {
  const transcript = state.transcript;
  menu.replaceChildren(
    ...state.formats.map((format) =>
      h(
        'button',
        {
          role: 'menuitem',
          disabled: format.needsTimings && !transcript.hasTimings,
          onclick: () => {
            closeMenu();
            bridge.save(format.id, state.settings.showTimestamps);
          },
        },
        format.menuTitle
      )
    )
  );
  menu.hidden = false;
  const box = anchor.getBoundingClientRect();
  menu.style.top = `${box.bottom + 4}px`;
  menu.style.left = `${Math.max(8, Math.min(box.right - menu.offsetWidth, window.innerWidth - menu.offsetWidth - 8))}px`;
  menu.querySelector('button:not(:disabled)')?.focus();
}

function relabelText() {
  return typeof state.relabelFraction === 'number' ? `Detecting speakers… ${percent(state.relabelFraction)}%` : 'Updating speakers…';
}

function transcriptPane() {
  const transcript = state.transcript;
  const none = transcript.paragraphs.length === 0;
  const stamp = h('input', {
    type: 'checkbox',
    checked: state.settings.showTimestamps,
    disabled: !transcript.hasTimings,
    onchange: () => bridge.setSetting('showTimestamps', stamp.checked),
  });

  const header = h(
    'div',
    { class: 'header' },
    h('div', { class: 'names' }, h('div', { class: 'headline' }, transcript.title), h('div', { class: 'caption', id: 'summary' }, transcript.summary)),
    h('label', { class: 'checkbox' }, stamp, h('span', { class: 'box', html: ICONS.tick }), h('span', null, 'Timestamps')),
    h(
      'button',
      {
        class: 'button',
        id: 'copy',
        disabled: none,
        onclick: () => {
          bridge.copy(state.settings.showTimestamps);
          justCopied = true;
          draw(true);
          setTimeout(() => {
            justCopied = false;
            draw(true);
          }, 1500);
        },
      },
      icon(justCopied ? 'check' : 'copy'),
      justCopied ? 'Copied' : 'Copy'
    ),
    h(
      'span',
      { class: 'split' },
      h('button', { class: 'button', id: 'save', disabled: none, onclick: () => bridge.save('resolve', state.settings.showTimestamps) }, icon('save'), 'Save'),
      h(
        'button',
        {
          class: 'button',
          id: 'save-more',
          disabled: none,
          'aria-label': 'More save formats',
          onclick: (event) => {
            event.stopPropagation();
            if (menu.hidden) openSaveMenu(event.currentTarget.parentElement);
            else closeMenu();
          },
        },
        icon('chevron')
      )
    ),
    h('button', { class: 'button', id: 'new', onclick: () => bridge.clear() }, icon('plus'), 'New')
  );

  const speakerRow = h(
    'div',
    { class: 'speaker-row' },
    speakerPicker(state.settings.speakerSetting, (value) => bridge.setSpeakers(value), state.isRelabeling || !transcript.hasTimings),
    state.isRelabeling
      ? [h('span', { class: 'spinner' }), h('span', { class: 'secondary digits', id: 'relabel' }, relabelText())]
      : state.notice
        ? h('span', { class: 'notice' }, icon('warning'), h('span', null, state.notice))
        : null
  );

  let body;
  if (none) {
    body = h(
      'div',
      { class: 'empty' },
      icon('mute'),
      h('div', { class: 'title2' }, 'No speech found'),
      h('div', null, 'Nothing in this file was recognized as speech.')
    );
  } else {
    const colors = new Map(transcript.speakers.map((name, index) => [name, `var(--speaker-${(index % 8) + 1})`]));
    body = h(
      'div',
      {
        class: `list${transcript.usesHours ? ' hours' : ''}${state.settings.showTimestamps && transcript.hasTimings ? '' : ' no-times'}`,
        id: 'list',
      },
      h(
        'div',
        { class: 'inner' },
        transcript.paragraphs.map((paragraph) =>
          h(
            'div',
            { class: 'row' },
            h('div', { class: 'time' }, paragraph.time),
            h(
              'div',
              { class: 'body' },
              paragraph.speaker ? h('div', { class: 'speaker', style: `color:${colors.get(paragraph.speaker)}` }, paragraph.speaker) : null,
              h('div', { class: 'text' }, paragraph.text)
            )
          )
        )
      )
    );
  }
  return [header, speakerRow, h('div', { class: 'rule' }), body];
}

// MARK: - Status bar

function statusBar() {
  const model = state.modelState;
  const left = [];
  if (model.kind === 'checking') left.push(h('span', { class: 'spinner' }), h('span', { class: 'message' }, 'Checking the speech model…'));
  else if (model.kind === 'contacting') {
    left.push(h('span', { class: 'spinner' }), h('span', { class: 'message' }, `Connecting to download Parakeet Ultra (${state.downloadSize}, needed once)…`));
  } else if (model.kind === 'downloading') {
    left.push(
      progress(model.fraction),
      h('span', { class: 'message digits' }, `Downloading Parakeet Ultra: ${percent(model.fraction)}% of ${state.downloadSize}. Needed once.`)
    );
  } else if (model.kind === 'preparing') left.push(h('span', { class: 'spinner' }), h('span', { class: 'message' }, 'Loading the speech model…'));
  else if (model.kind === 'ready') left.push(icon('ok'), h('span', { class: 'message' }, `All models are stored on ${placeName()} and work offline`));
  else left.push(h('span', { style: 'color:var(--orange)' }, icon('warning')), h('span', { class: 'message' }, model.message));

  const actions = h('div', { class: 'actions' });
  if (model.kind === 'failed') actions.append(h('button', { class: 'button quiet', id: 'retry', onclick: () => bridge.retryModels() }, 'Try Again'));
  actions.append(
    h('button', { class: 'button quiet', id: 'glossary', onclick: openGlossary }, 'Glossary…'),
    h('button', { class: 'button quiet', id: 'model-source', onclick: openModelSource }, 'Model Source…')
  );
  if (model.kind === 'ready') actions.append(h('button', { class: 'link', id: 'show-models', onclick: () => bridge.showModels() }, 'Show Models Folder'));
  return [...left, actions];
}

// MARK: - Sheets

function closeSheet() {
  backdrop.hidden = true;
  sheet.replaceChildren();
  sheet.className = '';
}

function countTerms(text) {
  const seen = new Set();
  for (const raw of text.split(/\r\n|\r|\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const term = line.split(':')[0].split(/\s+/).filter(Boolean).join(' ').toLowerCase();
    if (term) seen.add(term);
  }
  return seen.size;
}

async function openGlossary() {
  const text = await bridge.getGlossary();
  const editor = h('textarea', { spellcheck: 'false', id: 'glossary-text' });
  editor.value = text;
  const count = h('span', { class: 'secondary' });
  const refresh = () => {
    const total = countTerms(editor.value);
    count.textContent = `${total === 1 ? '1 term' : `${total} terms`}. Used from the next transcription on.`;
  };
  editor.addEventListener('input', refresh);
  refresh();
  const done = () => {
    bridge.saveGlossary(editor.value);
    closeSheet();
  };
  sheet.className = 'glossary';
  sheet.replaceChildren(
    h('div', { class: 'title2' }, 'Glossary'),
    h(
      'p',
      { class: 'secondary' },
      'Names and terms the transcript should get right, one per line. Misspellings listed after a colon are always replaced with the term.'
    ),
    editor,
    h('div', { class: 'foot' }, count, h('span', { class: 'grow' }), h('button', { class: 'button prominent', style: 'min-width:64px', onclick: done }, 'Done'))
  );
  sheet.onDismiss = done;
  backdrop.hidden = false;
  editor.focus();
}

async function openModelSource() {
  const source = await bridge.getModelSource();
  const field = h('input', { type: 'text', id: 'model-link', spellcheck: 'false', placeholder: 'https://…' });
  field.value = source.custom;
  const done = () => {
    bridge.setModelSource(field.value);
    closeSheet();
  };
  sheet.replaceChildren(
    h('div', { class: 'title2' }, 'Model Source'),
    h(
      'p',
      { class: 'secondary' },
      'The models download by themselves the first time. If that ever stops working, paste a link to another copy here: ' +
        'a folder that holds the model files, or a single archive of the speech model (.tar.bz2, .tar.gz or .zip).'
    ),
    field,
    h(
      'p',
      { class: 'secondary callout', style: 'user-select:text' },
      'With no link, the app uses the project’s copy on GitHub, then the original sherpa-onnx release: ',
      source.mirror
    ),
    h(
      'div',
      { class: 'foot' },
      h('button', { class: 'button', onclick: () => { field.value = ''; field.focus(); } }, 'Reset'),
      h('span', { class: 'grow' }),
      h('button', { class: 'button prominent', style: 'min-width:64px', onclick: done }, 'Done')
    )
  );
  sheet.onDismiss = done;
  backdrop.hidden = false;
  field.focus();
}

// MARK: - Drawing

function paneName() {
  if (state.transcript) return 'transcript';
  if (isWorking() && !state.isRelabeling) return 'working';
  return 'drop';
}

function draw(force) {
  if (!state) return;
  const pane = paneName();
  const listScroll = document.getElementById('list')?.scrollTop ?? 0;
  const sameTranscript = pane === 'transcript' && drawnPane === 'transcript' && drawnTranscript === state.transcript.version;
  // Typing or choosing in a control must not be interrupted by a redraw of the same screen.
  const busyControl = document.activeElement && document.activeElement.tagName === 'SELECT' && main.contains(document.activeElement);

  if (pane === 'working' && drawnPane === 'working' && !force) {
    const fresh = workingPane();
    main.querySelector('.progress').replaceWith(fresh.querySelector('.progress'));
    main.querySelector('#caption').textContent = workingCaption();
    main.querySelector('.working button').disabled = state.job.kind === 'cancelling';
  } else if (!(busyControl && drawnPane === pane && !force)) {
    closeMenu();
    if (pane === 'transcript') main.replaceChildren(...transcriptPane());
    else if (pane === 'working') main.replaceChildren(workingPane());
    else main.replaceChildren(dropPane());
    if (sameTranscript) {
      const list = document.getElementById('list');
      if (list) list.scrollTop = listScroll;
    }
  }
  drawnPane = pane;
  drawnTranscript = state.transcript ? state.transcript.version : -1;
  statusbar.replaceChildren(...statusBar());
}

bridge.onState((next) => {
  state = next;
  draw();
});
bridge.ready().then((first) => {
  state = first;
  draw(true);
});

// MARK: - Dropping files, keys, clicks outside

let dragDepth = 0;
const hasFiles = (event) => Array.from(event.dataTransfer?.types || []).includes('Files');
const setTargeted = (value) => {
  if (isTargeted === value) return;
  isTargeted = value;
  document.querySelector('.drop')?.classList.toggle('targeted', value);
};
window.addEventListener('dragenter', (event) => {
  if (!hasFiles(event)) return;
  dragDepth += 1;
  if (state && !isWorking()) setTargeted(true);
});
window.addEventListener('dragleave', (event) => {
  if (!hasFiles(event)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) setTargeted(false);
});
window.addEventListener('dragover', (event) => {
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = state && !isWorking() ? 'copy' : 'none';
});
window.addEventListener('drop', (event) => {
  event.preventDefault();
  dragDepth = 0;
  setTargeted(false);
  const file = event.dataTransfer?.files?.[0];
  if (file && state && !isWorking()) bridge.dropFile(file);
});

window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    if (!menu.hidden) closeMenu();
    else if (!backdrop.hidden && sheet.onDismiss) sheet.onDismiss();
    return;
  }
  if (!backdrop.hidden) return;
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'o') {
    event.preventDefault();
    bridge.chooseFile();
  } else if (event.key === 'Enter' && paneName() === 'drop' && state.file && document.activeElement.tagName !== 'BUTTON') {
    bridge.transcribe(state.settings.speakerSetting);
  }
});
window.addEventListener('click', (event) => {
  if (!menu.hidden && !menu.contains(event.target)) closeMenu();
});
backdrop.addEventListener('mousedown', (event) => {
  if (event.target === backdrop && sheet.onDismiss) sheet.onDismiss();
});
