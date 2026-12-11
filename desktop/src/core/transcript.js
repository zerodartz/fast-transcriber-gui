'use strict';
// Words with times -> paragraphs, subtitles and export files.
// A line-for-line port of Sources/ParakeetTranscriber/Transcript.swift so every platform
// writes the same files.

const { labelWords } = require('./speakers');

const EXPORT_FORMATS = [
  { id: 'resolve', extension: 'txt', needsTimings: true, menuTitle: 'DaVinci Resolve Timecodes (.txt)' },
  { id: 'text', extension: 'txt', needsTimings: false, menuTitle: 'Plain Text (.txt)' },
  { id: 'markdown', extension: 'md', needsTimings: false, menuTitle: 'Markdown (.md)' },
  { id: 'subtitles', extension: 'srt', needsTimings: true, menuTitle: 'Subtitles (.srt)' },
];

const SENTENCE_ENDERS = new Set(['.', '?', '!', '…']);
const TRAILING_CLOSERS = new Set(['"', "'", '”', '’', ')', ']', '»']);

const count = (text) => Array.from(text).length;
const pad = (value, width = 2) => String(value).padStart(width, '0');

function endsSentence(word) {
  const chars = Array.from(word);
  while (chars.length && TRAILING_CLOSERS.has(chars[chars.length - 1])) chars.pop();
  return chars.length > 0 && SENTENCE_ENDERS.has(chars[chars.length - 1]);
}

/**
 * Turns the recognizer's word pieces into whole words. A piece that starts with a space
 * starts a new word.
 * @param {string[]} tokens
 * @param {number[]} timestamps start of each piece, seconds
 * @param {number[]} [durations] length of each piece, seconds
 * @param {number} [offset] added to every time (the piece of audio's position in the file)
 * @returns {{text: string, start: number, end: number}[]}
 */
function wordsFromTokens(tokens, timestamps, durations, offset = 0) {
  const words = [];
  let current = null;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token == null) continue;
    const startsWord = /^[\s▁]/.test(token);
    const text = token.replace(/[\s▁]+/g, '');
    if (!text) continue;
    const start = (timestamps[index] ?? 0) + offset;
    const length = durations && durations[index] != null ? durations[index] : null;
    const next = timestamps[index + 1] != null ? timestamps[index + 1] + offset : start + 0.08;
    const end = Math.max(start, length != null ? start + length : next);
    if (startsWord || !current) {
      current = { text, start, end };
      words.push(current);
    } else {
      current.text += text;
      current.end = Math.max(current.end, end);
    }
  }
  return words;
}

function makeParagraphs(words, { pause = 1.5, longPause = 4.0, softLimit = 500, hardLimit = 1200 } = {}) {
  const paragraphs = [];
  let current = [];
  let length = 0;
  const flush = () => {
    if (!current.length) return;
    paragraphs.push({
      id: paragraphs.length,
      start: current[0].start,
      end: current[current.length - 1].end,
      speaker: current[0].speaker ?? null,
      text: current.map((word) => word.text).join(' '),
    });
    current = [];
    length = 0;
  };
  for (const word of words) {
    const previous = current[current.length - 1];
    if (previous) {
      const gap = word.start - previous.end;
      const afterSentence = endsSentence(previous.text);
      const shouldBreak =
        (word.speaker ?? null) !== (previous.speaker ?? null) ||
        (afterSentence && (gap >= pause || length >= softLimit)) ||
        gap >= longPause ||
        length >= hardLimit;
      if (shouldBreak) flush();
    }
    current.push(word);
    length += count(word.text) + 1;
  }
  flush();
  return paragraphs;
}

function makeCues(
  words,
  { maxCharacters = 84, maxDuration = 6.0, pause = 0.7, minimumDuration = 1.0, sentenceBreakLength = 24 } = {}
) {
  const cues = [];
  let current = [];
  let length = 0;
  const flush = () => {
    if (!current.length) return;
    cues.push({
      start: current[0].start,
      end: current[current.length - 1].end,
      speaker: current[0].speaker ?? null,
      text: current.map((word) => word.text).join(' '),
    });
    current = [];
    length = 0;
  };
  for (const word of words) {
    if (current.length) {
      const first = current[0];
      const previous = current[current.length - 1];
      const tooLong = length + 1 + count(word.text) > maxCharacters;
      const tooSlow = word.end - first.start > maxDuration;
      const paused = word.start - previous.end >= pause;
      const sentenceDone = endsSentence(previous.text) && length >= sentenceBreakLength;
      const speakerChanged = (word.speaker ?? null) !== (previous.speaker ?? null);
      if (tooLong || tooSlow || paused || sentenceDone || speakerChanged) flush();
    }
    length = current.length ? length + 1 + count(word.text) : count(word.text);
    current.push(word);
  }
  flush();

  // Keep short cues on screen long enough to read, without running into the next one.
  for (let index = 0; index < cues.length; index += 1) {
    const start = cues[index].start;
    let end = Math.max(cues[index].end, start + minimumDuration);
    if (index + 1 < cues.length) end = Math.min(end, cues[index + 1].start);
    cues[index].end = Math.max(end, start + 0.05);
  }
  return cues;
}

/** Splits a cue into two balanced lines when it is too long for one. */
function splitLines(text, maxLine = 42) {
  if (count(text) <= maxLine) return [text];
  const parts = text.split(' ').filter(Boolean);
  if (parts.length <= 1) return [text];
  const total = count(text);
  let bestIndex = 1;
  let bestDifference = Infinity;
  let left = 0;
  for (let index = 1; index < parts.length; index += 1) {
    left += count(parts[index - 1]) + (index > 1 ? 1 : 0);
    const right = total - left - 1;
    const difference = Math.abs(left - right);
    if (difference < bestDifference) {
      bestDifference = difference;
      bestIndex = index;
    }
  }
  return [parts.slice(0, bestIndex).join(' '), parts.slice(bestIndex).join(' ')];
}

function clock(time, withHours) {
  const total = Math.max(0, Math.floor(time));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (withHours || hours > 0) return `${hours}:${pad(minutes)}:${pad(seconds)}`;
  return `${pad(minutes)}:${pad(seconds)}`;
}

/** Hour the frame timecodes start at, as on a new DaVinci Resolve timeline. */
const TIMECODE_START_HOUR = 1;

function frameNumber(time, frameRate) {
  return Math.max(0, Math.floor(time * frameRate + 0.000001));
}

function timecode(frame, frameRate) {
  const base = Math.max(1, Math.round(frameRate));
  const total = frame + TIMECODE_START_HOUR * 3600 * base;
  const seconds = Math.floor(total / base);
  return [Math.floor(seconds / 3600), Math.floor((seconds % 3600) / 60), seconds % 60, total % base]
    .map((value) => pad(value))
    .join(':');
}

function srtTime(time) {
  const ms = Math.max(0, Math.round(time * 1000));
  return (
    `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor(ms / 60000) % 60)}:` +
    `${pad(Math.floor(ms / 1000) % 60)},${pad(ms % 1000, 3)}`
  );
}

function spoken(seconds) {
  const total = Math.max(0, Math.round(seconds));
  if (total < 60) return `${total} s`;
  if (total < 3600) return `${Math.floor(total / 60)} min ${total % 60} s`;
  return `${Math.floor(total / 3600)} h ${Math.floor((total % 3600) / 60)} min`;
}

/** A finished transcription. Speakers can be re-assigned without transcribing again. */
class Transcript {
  /**
   * @param {{words: {text:string,start:number,end:number}[], fallbackText?: string,
   *   audioDuration: number, title: string, elapsed: number, glossaryFixes?: number,
   *   frameRate?: number}} options
   */
  constructor({ words, fallbackText = '', audioDuration, title, elapsed, glossaryFixes = 0, frameRate = 25 }) {
    this.title = title;
    this.audioDuration = audioDuration;
    this.elapsed = elapsed;
    this.glossaryFixes = glossaryFixes;
    this.frameRate = frameRate;
    this.baseWords = words.map(({ text, start, end }) => ({ text, start, end }));
    this.fallbackText = fallbackText.trim();
    this.rebuild(this.baseWords);
  }

  rebuild(words) {
    this.words = words;
    this.speakers = [];
    for (const word of words) {
      if (word.speaker && !this.speakers.includes(word.speaker)) this.speakers.push(word.speaker);
    }
    if (words.length) {
      this.paragraphs = makeParagraphs(words);
    } else if (this.fallbackText) {
      this.paragraphs = [{ id: 0, start: 0, end: this.audioDuration, speaker: null, text: this.fallbackText }];
    } else {
      this.paragraphs = [];
    }
  }

  /** Gives each word to a speaker. `turns` is [{speaker, start, end}]. */
  label(turns) {
    this.rebuild(labelWords(this.baseWords, turns));
    return this;
  }

  removeSpeakers() {
    this.rebuild(this.baseWords);
    return this;
  }

  get hasTimings() {
    return this.words.length > 0;
  }

  get usesHours() {
    return this.audioDuration >= 3600;
  }

  get summary() {
    const parts = [`${spoken(this.audioDuration)} of audio`, `done in ${spoken(this.elapsed)}`];
    if (this.elapsed >= 0.5) {
      const speed = this.audioDuration / this.elapsed;
      if (speed >= 1) parts.push(`${Math.round(speed)}× realtime`);
    }
    if (this.speakers.length === 1) parts.push('1 speaker');
    else if (this.speakers.length > 1) parts.push(`${this.speakers.length} speakers`);
    if (this.glossaryFixes === 1) parts.push('1 glossary fix');
    else if (this.glossaryFixes > 1) parts.push(`${this.glossaryFixes} glossary fixes`);
    return parts.join(' · ');
  }

  clock(time) {
    return clock(time, this.usesHours);
  }

  plainText(timestamps) {
    const showTimes = timestamps && this.hasTimings;
    const blocks = this.paragraphs.map((paragraph) => {
      let prefix = '';
      if (showTimes) prefix += `[${this.clock(paragraph.start)}] `;
      if (paragraph.speaker) prefix += `${paragraph.speaker}: `;
      return prefix + paragraph.text;
    });
    return blocks.join('\n\n') + '\n';
  }

  markdown(timestamps) {
    const showTimes = timestamps && this.hasTimings;
    const blocks = this.paragraphs.map((paragraph) => {
      const time = this.clock(paragraph.start);
      if (showTimes && paragraph.speaker) return `**${time} ${paragraph.speaker}:** ${paragraph.text}`;
      if (showTimes) return `**${time}** ${paragraph.text}`;
      if (paragraph.speaker) return `**${paragraph.speaker}:** ${paragraph.text}`;
      return paragraph.text;
    });
    return `# ${this.title}\n\n` + blocks.join('\n\n') + '\n';
  }

  /**
   * DaVinci Resolve's transcript export layout:
   *
   *     [01:00:00:09 - 01:00:04:01]
   *     *Speaker 1*
   *      Well, we've got our coffee.
   */
  resolveText() {
    const blocks = makeCues(this.words, {
      maxCharacters: 120,
      maxDuration: 10,
      pause: 0.6,
      minimumDuration: 0,
      sentenceBreakLength: 60,
    });
    let output = '';
    for (const block of blocks) {
      const start = frameNumber(block.start, this.frameRate);
      const end = Math.max(start + 1, frameNumber(block.end, this.frameRate));
      output += `[${timecode(start, this.frameRate)} - ${timecode(end, this.frameRate)}]\n`;
      if (block.speaker) output += `*${block.speaker}*\n`;
      output += ` ${block.text}\n\n`;
    }
    return output;
  }

  srt() {
    let output = '';
    makeCues(this.words).forEach((cue, index) => {
      output += `${index + 1}\n${srtTime(cue.start)} --> ${srtTime(cue.end)}\n`;
      output += splitLines(cue.text).join('\n') + '\n\n';
    });
    return output;
  }

  /** @param {'resolve'|'text'|'markdown'|'subtitles'} format */
  export(format, timestamps) {
    switch (format) {
      case 'resolve':
        return this.resolveText();
      case 'markdown':
        return this.markdown(timestamps);
      case 'subtitles':
        return this.srt();
      default:
        return this.plainText(timestamps);
    }
  }

  /** What the window needs to draw the transcript. */
  view() {
    return {
      title: this.title,
      summary: this.summary,
      hasTimings: this.hasTimings,
      usesHours: this.usesHours,
      speakers: this.speakers,
      paragraphs: this.paragraphs.map((paragraph) => ({
        id: paragraph.id,
        time: this.clock(paragraph.start),
        speaker: paragraph.speaker,
        text: paragraph.text,
      })),
    };
  }
}

module.exports = {
  EXPORT_FORMATS,
  Transcript,
  endsSentence,
  wordsFromTokens,
  makeParagraphs,
  makeCues,
  splitLines,
  clock,
  frameNumber,
  timecode,
  srtTime,
  spoken,
};
