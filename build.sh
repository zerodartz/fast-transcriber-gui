#!/bin/bash
# Builds "Parakeet Transcriber.app" into ./build
#
#   ./build.sh             build the app
#   ./build.sh --install   build it and copy it to /Applications
#
# Needs an Apple Silicon Mac on macOS 14 or later with Swift 6 or later
# (Xcode 16+, or the Command Line Tools: xcode-select --install).

set -euo pipefail
cd "$(dirname "$0")"

APP_NAME="Parakeet Transcriber"
EXECUTABLE="ParakeetTranscriber"
APP_DIR="build/${APP_NAME}.app"

if [ "$(uname -s)" != "Darwin" ]; then
    echo "This app can only be built on a Mac." >&2
    exit 1
fi
if [ "$(uname -m)" != "arm64" ]; then
    echo "Parakeet Ultra needs an Apple Silicon Mac (M1 or later)." >&2
    exit 1
fi
if ! command -v swift >/dev/null 2>&1; then
    echo "Swift is not installed. Run this first, then try again:" >&2
    echo "    xcode-select --install" >&2
    exit 1
fi

SWIFT_MAJOR="$(swift --version 2>&1 | sed -n 's/.*Swift version \([0-9][0-9]*\)\..*/\1/p' | head -n 1)"
if [ -n "${SWIFT_MAJOR}" ] && [ "${SWIFT_MAJOR}" -lt 6 ]; then
    echo "Swift 6 or later is needed (found Swift ${SWIFT_MAJOR})." >&2
    echo "Update Xcode or the Command Line Tools from Software Update, then try again." >&2
    exit 1
fi

echo "Building. The first build downloads the FluidAudio library and takes several minutes."
swift build -c release

BIN_DIR="$(swift build -c release --show-bin-path)"

rm -rf "${APP_DIR}"
mkdir -p "${APP_DIR}/Contents/MacOS" "${APP_DIR}/Contents/Resources"
cp "${BIN_DIR}/${EXECUTABLE}" "${APP_DIR}/Contents/MacOS/${EXECUTABLE}"
cp "Resources/Info.plist" "${APP_DIR}/Contents/Info.plist"
cp "Resources/AppIcon.icns" "${APP_DIR}/Contents/Resources/AppIcon.icns"
cp "Resources/default-glossary.txt" "${APP_DIR}/Contents/Resources/default-glossary.txt"

# Files copied out of a downloaded zip can carry the download quarantine flag. Clear it so
# macOS treats the app as locally built.
xattr -cr "${APP_DIR}" 2>/dev/null || true

# Sign for local use. The app still runs on this Mac if this step fails.
if ! codesign --force --sign - "${APP_DIR}" >/dev/null 2>&1; then
    echo "Note: could not sign the app bundle. It will still run on this Mac."
fi

echo "Built ${APP_DIR}"

# Self-test: when the file .dev/selftest exists, speak a short two-voice conversation with
# the Mac's own voices, run the pipeline on it in the terminal, and stop without opening
# the app. Used to check transcription, glossary and speaker detection end to end.
if [ -f .dev/selftest ]; then
    AUDIO_DIR=".dev/selftest-audio"
    rm -rf "${AUDIO_DIR}"
    mkdir -p "${AUDIO_DIR}"
    speak() {
        say -v "$1" -o "${AUDIO_DIR}/$2.aiff" "$3" 2>/dev/null || say -o "${AUDIO_DIR}/$2.aiff" "$3"
    }
    speak Samantha 1 "Welcome back to the show. Today we are talking about Zcash and the new wallet called Zodl. How did the grant help the project?"
    speak Daniel 2 "Thanks for having me. The grant covered six months of work on the shielded pool, and Kris Nuttycombe reviewed most of the code."
    speak Samantha 3 "That is great to hear. Did the team run into any problems along the way?"
    speak Daniel 4 "Yes. Nothing serious though. We shipped the upgrade on time, and the community seems happy with it."
    echo "=== self-test ==="
    if "${BIN_DIR}/${EXECUTABLE}" --self-test --glossary "Resources/default-glossary.txt" "${AUDIO_DIR}"/*.aiff; then
        echo "=== self-test passed ==="
    else
        echo "=== self-test FAILED ==="
    fi
    rm -rf "${AUDIO_DIR}"
    exit 0
fi

# Close a copy that is still running, so the new build is the one that opens.
if pkill -x "${EXECUTABLE}" 2>/dev/null; then
    sleep 1
fi

if [ "${1:-}" = "--install" ]; then
    rm -rf "/Applications/${APP_NAME}.app"
    cp -R "${APP_DIR}" "/Applications/${APP_NAME}.app"
    echo "Installed to /Applications/${APP_NAME}.app"
    open "/Applications/${APP_NAME}.app"
else
    open "${APP_DIR}"
fi
