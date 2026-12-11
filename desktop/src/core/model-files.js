'use strict';
// Every model file the Windows/Linux app needs, with the checksum each must match.

/** Where the project keeps its own copy of the models. */
const MIRROR = 'https://github.com/zerodartz/fast-transcriber-gui/releases/download/models-v1';
/** The sherpa-onnx project's releases, used when the mirror cannot be reached. */
const UPSTREAM = 'https://github.com/k2-fsa/sherpa-onnx/releases/download';

const ULTRA_ARCHIVE = `${UPSTREAM}/asr-models/sherpa-onnx-nemo-parakeet-tdt-0.6b-ultra-int8.tar.bz2`;
const ULTRA_FOLDER = 'sherpa-onnx-nemo-parakeet-tdt-0.6b-ultra-int8';
const SEGMENTATION_ARCHIVE = `${UPSTREAM}/speaker-segmentation-models/sherpa-onnx-pyannote-segmentation-3-0.tar.bz2`;

/**
 * `upstream` is either {url} for a single file or {archive, member} for a file inside a
 * .tar.bz2. `speechPattern` is how the file is recognised inside an archive the user links.
 */
const MODEL_FILES = [
  {
    name: 'parakeet-ultra.encoder.int8.onnx',
    size: 652282345,
    sha256: 'b43072e1b721f18a3df03fcfeb763ff7c4debdf29843598a3aba2f703e2780a3',
    upstream: { archive: ULTRA_ARCHIVE, member: `${ULTRA_FOLDER}/encoder.int8.onnx` },
    speechPattern: /(^|\/)encoder[^/]*\.onnx$/,
  },
  {
    name: 'parakeet-ultra.decoder.int8.onnx',
    size: 11845274,
    sha256: '1fab98fe6c12aded87d2da66272cc9e148d0a0044ce3850a12fe56302ec4a922',
    upstream: { archive: ULTRA_ARCHIVE, member: `${ULTRA_FOLDER}/decoder.int8.onnx` },
    speechPattern: /(^|\/)decoder[^/]*\.onnx$/,
  },
  {
    name: 'parakeet-ultra.joiner.int8.onnx',
    size: 6355277,
    sha256: '8a71aaccfdba3d451775507a889afd2257d2e754463fd81095a8c8f290f924c2',
    upstream: { archive: ULTRA_ARCHIVE, member: `${ULTRA_FOLDER}/joiner.int8.onnx` },
    speechPattern: /(^|\/)joiner[^/]*\.onnx$/,
  },
  {
    name: 'parakeet-ultra.tokens.txt',
    size: 93939,
    sha256: 'd58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d',
    upstream: { archive: ULTRA_ARCHIVE, member: `${ULTRA_FOLDER}/tokens.txt` },
    speechPattern: /(^|\/)tokens\.txt$/,
  },
  {
    name: 'speaker-segmentation.onnx',
    size: 5992913,
    sha256: '220ad67ca923bef2fa91f2390c786097bf305bceb5e261d4af67b38e938e1079',
    upstream: { archive: SEGMENTATION_ARCHIVE, member: 'sherpa-onnx-pyannote-segmentation-3-0/model.onnx' },
  },
  {
    name: 'speaker-embedding.onnx',
    size: 26530589,
    sha256: 'ce2c5db3fb2c438f1d58de35577c951bc27ea0d41ef74968de4a480a1a59e39b',
    upstream: { url: `${UPSTREAM}/speaker-recongition-models/wespeaker_en_voxceleb_resnet34_LM.onnx` },
  },
];

const TOTAL_BYTES = MODEL_FILES.reduce((sum, file) => sum + file.size, 0);

module.exports = { MIRROR, UPSTREAM, MODEL_FILES, TOTAL_BYTES };
