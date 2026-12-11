#!/usr/bin/env node
'use strict';
// Prints the checksum every Windows/Linux model file must have, in sha256sum format.
// The model mirror is checked against this before it is published.
const { MODEL_FILES } = require('../src/core/model-files');
for (const file of MODEL_FILES) console.log(`${file.sha256}  ${file.name}`);
