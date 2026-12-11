'use strict';
// Small choices remembered between launches, in one JSON file.

const fs = require('fs');
const path = require('path');

const DEFAULTS = { showTimestamps: true, speakerSetting: 0, modelSource: '' };

class Settings {
  constructor(file) {
    this.file = file;
    this.values = { ...DEFAULTS };
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (const key of Object.keys(DEFAULTS)) {
        if (typeof saved[key] === typeof DEFAULTS[key]) this.values[key] = saved[key];
      }
    } catch {
      // First launch, or an unreadable file: start from the defaults.
    }
  }

  get(key) {
    return this.values[key];
  }

  set(key, value) {
    if (!(key in DEFAULTS) || typeof value !== typeof DEFAULTS[key]) return;
    this.values[key] = value;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.values, null, 2));
    } catch {
      // Not being able to remember a choice should never stop the app.
    }
  }
}

module.exports = { Settings, DEFAULTS };
