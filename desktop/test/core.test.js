'use strict';
// The same expectations as the Mac app's self-test (Sources/ParakeetTranscriber/SelfTest.swift),
// so both apps are held to identical output.
const test = require('node:test');
const assert = require('node:assert/strict');
const glossary = require('../src/core/glossary');
const { labelWords } = require('../src/core/speakers');
const { Transcript, wordsFromTokens, timecode, frameNumber, splitLines } = require('../src/core/transcript');

const words = (text, each = 0.3) =>
  text.split(' ').map((piece, index) => ({ text: piece, start: index * each, end: index * each + each * 0.9 }));

const talk = [
  ['I', 0.0, 0.4], ['agree.', 0.4, 0.9], ['That', 1.0, 1.2], ['is', 1.2, 1.4], ['right.', 1.4, 1.8],
  ['Yeah.', 2.0, 2.3], ['So', 2.6, 2.8], ['we', 2.8, 3.0], ['ship.', 3.0, 3.4],
].map(([text, start, end]) => ({ text, start, end }));
const turns = [
  { speaker: 'S2', start: 0.0, end: 1.25 }, { speaker: 'S1', start: 1.25, end: 1.9 },
  { speaker: 'S2', start: 1.9, end: 2.4 }, { speaker: 'S1', start: 2.4, end: 3.5 },
];
const sample = () => new Transcript({ words: talk, audioDuration: 3.5, title: 't', elapsed: 1 });

test('glossary parsing', () => {
  const parsed = glossary.parse('# note\nZcash: Ccash, C cash\nZodl\n\nzcash: again\nKris Nuttycombe: Chris Nodicum');
  assert.deepEqual(parsed.map((entry) => entry.term), ['Zcash', 'Zodl', 'Kris Nuttycombe']);
  assert.deepEqual(parsed[0].aliases, ['Ccash', 'C cash']);
});

test('glossary replaces listed misspellings and keeps times in order', () => {
  const entries = glossary.parse('Zcash: Ccash, C cash\nZashi\nKris Nuttycombe: Chris Nodicum\nshielded pool: Sheila Putin');
  const fixed = glossary.applyAliases(
    words("we use C cash, and Ccash's pool. Chris Nodicum said zashi works (Sheila Putin). Zcash wins."), entries);
  assert.equal(fixed.words.map((word) => word.text).join(' '),
    "we use Zcash, and Zcash's pool. Kris Nuttycombe said Zashi works (shielded pool). Zcash wins.");
  assert.equal(fixed.fixes, 5);
  fixed.words.slice(1).forEach((word, index) => {
    assert.ok(fixed.words[index].start <= word.start && fixed.words[index].end <= word.start + 0.0001);
  });
});

test('glossary with no entries or no words changes nothing', () => {
  assert.deepEqual(glossary.applyAliases([], glossary.parse('Zcash: Ccash')), { words: [], fixes: 0 });
  const plain = words('hello there');
  assert.equal(glossary.applyAliases(plain, []).words, plain);
});

test('speaker changes snap to sentences', () => {
  assert.deepEqual(labelWords(talk, turns).map((word) => word.speaker), [
    'Speaker 1', 'Speaker 1', 'Speaker 2', 'Speaker 2', 'Speaker 2', 'Speaker 1',
    'Speaker 2', 'Speaker 2', 'Speaker 2',
  ]);
});

test('no speaker turns leaves words unlabeled', () => {
  assert.ok(labelWords(talk, []).every((word) => word.speaker === null));
  assert.deepEqual(sample().label([]).speakers, []);
});

test('transcript export with speakers', () => {
  const transcript = sample().label(turns);
  const text = transcript.plainText(true);
  assert.ok(text.includes('[00:00] Speaker 1: I agree.'));
  assert.ok(text.includes('[00:01] Speaker 2: That is right.'));
  assert.equal(transcript.speakers.length, 2);
  assert.equal(transcript.removeSpeakers().speakers.length, 0);
});

test('subtitles break at speaker changes', () => {
  assert.ok(sample().label(turns).srt().includes('I agree.\n\n2\n'));
});

test('DaVinci Resolve layout', () => {
  const resolve = sample().label(turns).resolveText();
  assert.ok(resolve.startsWith(
    '[01:00:00:00 - 01:00:00:22]\n*Speaker 1*\n I agree.\n\n[01:00:01:00 - 01:00:01:20]\n*Speaker 2*\n That is right.\n\n'));
  const bare = sample().resolveText();
  assert.ok(bare.startsWith('[01:00:00:00 - 01:00:03:10]\n I agree.'));
  assert.ok(!bare.includes('*'));
});

test('timecodes follow the frame rate', () => {
  assert.equal(timecode(frameNumber(3661.5, 25), 25), '02:01:01:12');
  assert.equal(timecode(frameNumber(1.0, 29.97), 29.97), '01:00:00:29');
});

test('summary line matches the Mac wording', () => {
  const transcript = new Transcript({
    words: talk, audioDuration: 25 * 60 + 11, title: 'C0022', elapsed: 19, glossaryFixes: 9,
  }).label(turns);
  assert.equal(transcript.summary, '25 min 11 s of audio · done in 19 s · 80× realtime · 2 speakers · 9 glossary fixes');
});

test('word pieces join into timed words', () => {
  const built = wordsFromTokens([' Al', 'les', ' hat', ' zwe', 'i', '.'], [0, 0.24, 0.4, 2.32, 2.4, 2.56],
    [0.24, 0.16, 0.24, 0.08, 0.16, 0.08], 10);
  assert.deepEqual(built.map((word) => word.text), ['Alles', 'hat', 'zwei.']);
  assert.equal(built[0].start, 10);
  assert.ok(Math.abs(built[0].end - 10.4) < 1e-9);
  assert.ok(Math.abs(built[2].end - 12.64) < 1e-9);
});

test('empty and text-only transcripts do not break exports', () => {
  const empty = new Transcript({ words: [], audioDuration: 0, title: 'e', elapsed: 0 });
  assert.equal(empty.paragraphs.length, 0);
  assert.equal(empty.resolveText(), '');
  assert.equal(empty.srt(), '');
  const textOnly = new Transcript({ words: [], fallbackText: ' hi ', audioDuration: 2, title: 'e', elapsed: 1 });
  assert.equal(textOnly.plainText(true), 'hi\n');
  assert.deepEqual(splitLines('one-very-long-unbroken-word-that-cannot-be-split-anywhere'),
    ['one-very-long-unbroken-word-that-cannot-be-split-anywhere']);
});
