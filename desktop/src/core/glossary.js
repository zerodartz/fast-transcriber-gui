'use strict';
// The user's list of names and terms the transcript should get right.
// A port of the exact-replacement half of Sources/ParakeetTranscriber/Glossary.swift.

const TEMPLATE = `# One term per line, spelled the way it should appear in the transcript.
# After a colon you can list ways it gets misheard, separated by commas.
# Those are always replaced with the term, so only list unmistakable ones.
#
# Example:
# Zcash: Ccash, C cash
# Kris Nuttycombe: Chris Nodicum

`;

const OPENERS = new Set(['(', '[', '{', '"', "'", '“', '‘', '«', '¿', '¡']);
const CLOSERS = new Set(['.', ',', '!', '?', ';', ':', ')', ']', '}', '"', "'", '”', '’', '»', '…']);

const tidy = (text) => text.split(/\s+/).filter(Boolean).join(' ');

/** @returns {{term: string, aliases: string[]}[]} */
function parse(text) {
  const entries = [];
  const seen = new Set();
  for (const rawLine of text.split(/\r\n|\r|\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const colon = line.indexOf(':');
    const term = tidy(colon === -1 ? line : line.slice(0, colon));
    if (!term || seen.has(term.toLowerCase())) continue;
    seen.add(term.toLowerCase());
    const aliases = [];
    if (colon !== -1) {
      for (const piece of line.slice(colon + 1).split(',')) {
        const alias = tidy(piece);
        const isNew = !aliases.some((existing) => existing.toLowerCase() === alias.toLowerCase());
        if (alias && alias.toLowerCase() !== term.toLowerCase() && isNew) aliases.push(alias);
      }
    }
    entries.push({ term, aliases });
  }
  return entries;
}

/** A word split into the punctuation before it, the word itself, and the punctuation after. */
function split(word) {
  const chars = Array.from(word);
  let opening = '';
  let closing = '';
  while (chars.length > 1 && OPENERS.has(chars[0])) opening += chars.shift();
  while (chars.length > 1 && CLOSERS.has(chars[chars.length - 1])) closing = chars.pop() + closing;
  return { opening, core: chars.join(''), closing };
}

function possessive(core) {
  for (const ending of ["'s", '’s']) {
    if (core.endsWith(ending) && core.length > ending.length) {
      return { stem: core.slice(0, -ending.length), suffix: core.slice(-ending.length) };
    }
  }
  return null;
}

/**
 * Replaces every listed misspelling with its term, and fixes the capitalization of terms
 * that were heard correctly. Matching ignores case and surrounding punctuation; a
 * possessive 's is carried over.
 * @returns {{words: {text:string,start:number,end:number}[], fixes: number}}
 */
function applyAliases(words, entries) {
  const patterns = new Map();
  for (const entry of entries) {
    const replacement = entry.term.split(' ').filter(Boolean);
    for (const spelling of [entry.term, ...entry.aliases]) {
      const keys = spelling
        .split(' ')
        .map((piece) => split(piece).core.toLowerCase())
        .filter(Boolean);
      if (!keys.length) continue;
      if (!patterns.has(keys[0])) patterns.set(keys[0], []);
      patterns.get(keys[0]).push({ keys, replacement });
    }
  }
  if (!patterns.size || !words.length) return { words, fixes: 0 };

  const parts = words.map((word) => split(word.text));
  const cores = parts.map((part) => part.core.toLowerCase());
  const result = [];
  let fixes = 0;
  let index = 0;

  while (index < words.length) {
    let candidates = patterns.get(cores[index]) ?? [];
    const owner = possessive(cores[index]);
    if (owner && patterns.has(owner.stem)) candidates = candidates.concat(patterns.get(owner.stem));
    candidates = [...candidates].sort((a, b) => b.keys.length - a.keys.length);

    let matched = false;
    for (const pattern of candidates) {
      const size = pattern.keys.length;
      if (index + size > words.length) continue;
      const last = index + size - 1;

      let suffix = '';
      let fits = true;
      for (let offset = 0; offset < size; offset += 1) {
        const core = cores[index + offset];
        if (core === pattern.keys[offset]) continue;
        const tail = offset === size - 1 ? possessive(core) : null;
        if (tail && tail.stem === pattern.keys[offset]) {
          suffix = parts[last].core.slice(-tail.suffix.length);
          continue;
        }
        fits = false;
        break;
      }
      if (!fits) continue;

      const original = parts
        .slice(index, last + 1)
        .map((part) => part.core)
        .join(' ');
      const corrected = pattern.replacement.join(' ') + suffix;
      if (original === corrected) {
        // Already spelled the way the glossary wants it.
        for (let position = index; position <= last; position += 1) result.push(words[position]);
      } else {
        const pieces = [...pattern.replacement];
        pieces[0] = parts[index].opening + pieces[0];
        pieces[pieces.length - 1] += suffix + parts[last].closing;
        const start = words[index].start;
        const step = (words[last].end - start) / pieces.length;
        pieces.forEach((piece, offset) => {
          result.push({ text: piece, start: start + step * offset, end: start + step * (offset + 1) });
        });
        fixes += 1;
      }
      index = last + 1;
      matched = true;
      break;
    }
    if (!matched) {
      result.push(words[index]);
      index += 1;
    }
  }
  return { words: result, fixes };
}

module.exports = { TEMPLATE, parse, split, applyAliases };
