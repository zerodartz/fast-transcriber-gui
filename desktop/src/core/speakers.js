'use strict';
// Gives every transcribed word a speaker, using the speaker turns found in the audio.
// A port of Sources/ParakeetTranscriber/Speakers.swift.

/** -1 = don't label speakers, 0 = detect automatically, 2...8 = exactly that many. */
const SPEAKER_SETTING = { off: -1, automatic: 0, exactCounts: [2, 3, 4, 5, 6, 7, 8] };

const SENTENCE_ENDERS = new Set(['.', '?', '!', '…']);
const TRAILING_CLOSERS = new Set(['"', "'", '”', '’', ')', ']', '»']);

function endsSentence(word) {
  const chars = Array.from(word);
  while (chars.length && TRAILING_CLOSERS.has(chars[chars.length - 1])) chars.pop();
  return chars.length > 0 && SENTENCE_ENDERS.has(chars[chars.length - 1]);
}

/**
 * @param {{text:string,start:number,end:number}[]} words
 * @param {{speaker:string|number,start:number,end:number}[]} turns
 * @returns {{text:string,start:number,end:number,speaker:string|null}[]}
 */
function labelWords(words, turns) {
  if (!words.length || !turns.length) {
    return words.map(({ text, start, end }) => ({ text, start, end, speaker: null }));
  }
  const sorted = [...turns].sort((a, b) => a.start - b.start || a.end - b.end);
  const labels = rawLabels(words, sorted);

  const sentenceStarts = words.map((_, index) => index === 0 || endsSentence(words[index - 1].text));
  snapToSentences(labels, sentenceStarts);
  absorbFragments(labels, sentenceStarts);

  // Number speakers in the order they first talk: Speaker 1 speaks first.
  const names = new Map();
  for (const label of labels) {
    if (!names.has(label)) names.set(label, `Speaker ${names.size + 1}`);
  }
  return words.map(({ text, start, end }, index) => ({ text, start, end, speaker: names.get(labels[index]) }));
}

/** The speaker whose turn covers most of each word, or the nearest turn in a gap. */
function rawLabels(words, turns) {
  const labels = [];
  let first = 0;
  for (const word of words) {
    while (first < turns.length - 1 && turns[first].end <= word.start) first += 1;
    // Some words come back with almost no duration: give them a little width.
    const wordEnd = Math.max(word.end, word.start + 0.02);

    let best = null;
    let bestOverlap = 0;
    for (let index = first; index < turns.length && turns[index].start < wordEnd; index += 1) {
      const overlap = Math.min(wordEnd, turns[index].end) - Math.max(word.start, turns[index].start);
      if (overlap > bestOverlap) {
        bestOverlap = overlap;
        best = turns[index].speaker;
      }
    }
    if (best === null) {
      const middle = (word.start + wordEnd) / 2;
      let bestDistance = Infinity;
      for (const candidate of [first - 1, first, first + 1]) {
        if (candidate < 0 || candidate >= turns.length) continue;
        const turn = turns[candidate];
        let distance = 0;
        if (middle < turn.start) distance = turn.start - middle;
        else if (middle > turn.end) distance = middle - turn.end;
        if (distance < bestDistance) {
          bestDistance = distance;
          best = turn.speaker;
        }
      }
    }
    labels.push(String(best ?? turns[first].speaker));
  }
  return labels;
}

const allEqual = (labels, from, to, value) => {
  for (let index = from; index < to; index += 1) if (labels[index] !== value) return false;
  return true;
};

/**
 * Speaker detection is only accurate to a fraction of a second, so a speaker change often
 * lands a word or two away from where the sentence really ends. When a sentence boundary
 * is that close, move the change onto it.
 */
function snapToSentences(labels, sentenceStarts, reach = 2) {
  const total = labels.length;
  for (let index = 1; index < total; index += 1) {
    if (labels[index] === labels[index - 1] || sentenceStarts[index]) continue;
    const previous = labels[index - 1];
    const next = labels[index];
    for (let distance = 1; distance <= reach; distance += 1) {
      // A sentence started slightly earlier: the new speaker began there.
      const earlier = index - distance;
      if (earlier >= 0 && sentenceStarts[earlier] && allEqual(labels, earlier, index, previous)) {
        for (let position = earlier; position < index; position += 1) labels[position] = next;
        break;
      }
      // The sentence ends slightly later: the previous speaker kept going until then.
      const later = index + distance;
      if (later < total && sentenceStarts[later] && allEqual(labels, index, later, next)) {
        for (let position = index; position < later; position += 1) labels[position] = previous;
        break;
      }
    }
  }
}

/**
 * A stray word or two given to another speaker in the middle of someone's sentence is
 * almost always a detection glitch. Short complete sentences ("Yeah." "Right.") are kept.
 */
function absorbFragments(labels, sentenceStarts, maxWords = 2) {
  const total = labels.length;
  let start = 0;
  while (start < total) {
    let end = start + 1;
    while (end < total && labels[end] === labels[start]) end += 1;
    const length = end - start;
    const isWholeSentence = sentenceStarts[start] && (end === total || sentenceStarts[end]);
    if (length <= maxWords && length < total && !isWholeSentence) {
      let replacement;
      if (start === 0) replacement = labels[end];
      else if (end === total) replacement = labels[start - 1];
      else if (sentenceStarts[start]) replacement = labels[end];
      else replacement = labels[start - 1];
      for (let position = start; position < end; position += 1) labels[position] = replacement;
    }
    start = end;
  }
}

module.exports = { SPEAKER_SETTING, labelWords };
