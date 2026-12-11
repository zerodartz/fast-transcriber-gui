# Credits and licences

The code in this repository is under the MIT licence (see `LICENSE`). The apps download
and run models made by other people, and the Windows/Linux app carries a few third-party
programs. The `models-v1` release of this repository holds unchanged copies of the model
files so the apps keep working if an original host goes away. Each project's own page has
its exact terms.

## Models

| Model | Made by | Licence | Used for |
|---|---|---|---|
| Parakeet Ultra | Moondream, a further training of NVIDIA's `parakeet-tdt-0.6b-v3` | CC BY 4.0 | Speech to text |
| Parakeet Ultra, ONNX int8 conversion | k2-fsa / sherpa-onnx | CC BY 4.0 | Windows, Linux |
| Parakeet Ultra, CoreML conversion | FluidInference | see `FluidInference/parakeet-ultra-coreml` on Hugging Face | Mac |
| Parakeet CTC 110M, CoreML conversion | NVIDIA; converted by FluidInference | CC BY 4.0 | Mac glossary pass |
| pyannote segmentation 3.0, ONNX export | pyannote (Hervé Bredin); exported by sherpa-onnx | MIT | Speaker detection, Windows and Linux |
| WeSpeaker ResNet34-LM (VoxCeleb) | WeSpeaker project | see the WeSpeaker project | Speaker detection, Windows and Linux |
| Speaker diarization, CoreML | FluidInference, from pyannote and WeSpeaker models | see `FluidInference/speaker-diarization-coreml` on Hugging Face | Speaker detection, Mac |

Changes made here: none. Files are renamed for the mirror; their contents are identical
to the originals, and `SHA256SUMS-desktop.txt` in the release lists their checksums.

## Programs and typefaces carried by the Windows/Linux app

| Part | Licence |
|---|---|
| sherpa-onnx | Apache 2.0 |
| ONNX Runtime | MIT |
| Electron | MIT |
| FFmpeg (LGPL build from BtbN/FFmpeg-Builds), run as a separate program | LGPL; its licence text is installed next to it |
| Inter typeface | SIL Open Font License 1.1 |
| JetBrains Mono typeface | SIL Open Font License 1.1 |

## Mac app

Built on FluidAudio by FluidInference (see its repository for the licence).
