'use strict';
// One transcription from start to finish: read the file, recognise the words, apply the
// glossary, find the speakers.

const fs = require('fs');
const path = require('path');
const audio = require('./audio');
const glossary = require('../core/glossary');
const { Transcript } = require('../core/transcript');

const cancelled = () => Object.assign(new Error('Cancelled'), { cancelled: true });

/**
 * @param {{file: string, speakerSetting: number, glossaryText: string,
 *   engine: import('./engine-client').EngineClient, workDir: string,
 *   onStage?: (stage: string, fraction: number|null) => void, signal?: AbortSignal}} job
 *   speakerSetting: -1 off, 0 detect, 2...8 exact.
 *   Stages: 'readingAudio', 'transcribing', 'detectingSpeakers'.
 * @returns {Promise<{transcript: Transcript, pcmPath: string, notice: string|null}>}
 *   pcmPath is kept so speakers can be re-assigned later; the caller deletes it.
 */
async function transcribeFile({ file, speakerSetting, glossaryText, engine, workDir, onStage = () => {}, signal }) {
  const started = Date.now();
  const check = () => {
    if (signal && signal.aborted) throw cancelled();
  };

  onStage('readingAudio', 0);
  const info = await audio.probe(file);
  if (!info.hasAudio) throw new Error('This file has no sound to transcribe.');
  fs.mkdirSync(workDir, { recursive: true });
  const pcmPath = path.join(workDir, `audio-${process.pid}-${Date.now()}.f32`);

  try {
    await audio.decode(file, pcmPath, {
      duration: info.duration,
      signal,
      onProgress: (fraction) => onStage('readingAudio', fraction),
    });
    check();

    onStage('transcribing', 0);
    const recognised = await engine.transcribe(pcmPath, (fraction) => onStage('transcribing', fraction));
    check();

    const fixed = glossary.applyAliases(recognised.words, glossary.parse(glossaryText || ''));
    const transcript = new Transcript({
      words: fixed.words,
      audioDuration: recognised.duration,
      title: path.basename(file, path.extname(file)),
      elapsed: (Date.now() - started) / 1000,
      glossaryFixes: fixed.fixes,
      frameRate: info.frameRate || 25,
    });

    let notice = null;
    if (speakerSetting >= 0 && transcript.hasTimings) {
      onStage('detectingSpeakers', null);
      try {
        const turns = await engine.speakers(pcmPath, speakerSetting >= 1 ? speakerSetting : null, (fraction) =>
          onStage('detectingSpeakers', fraction)
        );
        transcript.label(turns);
      } catch (error) {
        if (error.cancelled) throw error;
        // The words are still good: show them without speaker names.
        notice = `Speakers could not be detected. ${error.message}`;
      }
      check();
    }
    transcript.elapsed = (Date.now() - started) / 1000;
    return { transcript, pcmPath, notice };
  } catch (error) {
    fs.rmSync(pcmPath, { force: true });
    throw error;
  }
}

/** Re-assigns speakers on a finished transcript. speakerSetting as above. */
async function relabel({ transcript, pcmPath, speakerSetting, engine, onProgress }) {
  if (speakerSetting < 0) return transcript.removeSpeakers();
  const turns = await engine.speakers(pcmPath, speakerSetting >= 1 ? speakerSetting : null, onProgress);
  return transcript.label(turns);
}

module.exports = { transcribeFile, relabel };
