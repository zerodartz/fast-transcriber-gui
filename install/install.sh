#!/bin/sh
# Installs Parakeet Transcriber on Linux (64-bit Intel/AMD).
#
#   curl -fsSL https://raw.githubusercontent.com/zerodartz/fast-transcriber-gui/main/install/install.sh | sh
#
# On Debian, Ubuntu and relatives it installs the .deb (asks for your password).
# Elsewhere it puts the AppImage in ~/.local/bin and adds it to the app menu.

set -eu

REPO="zerodartz/fast-transcriber-gui"
BASE="https://github.com/$REPO/releases/latest/download"

if [ "$(uname -s)" != "Linux" ]; then
    echo "This installer is for Linux. On Windows use install.ps1; on a Mac see the README." >&2
    exit 1
fi
case "$(uname -m)" in
    x86_64 | amd64) ;;
    *)
        echo "Only 64-bit Intel/AMD computers are supported for now (this one is $(uname -m))." >&2
        exit 1
        ;;
esac
if ! command -v curl >/dev/null 2>&1; then
    echo "curl is needed. Install it with your package manager and run this again." >&2
    exit 1
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

if command -v apt-get >/dev/null 2>&1; then
    echo "Downloading the .deb package…"
    curl -fL --progress-bar -o "$work/parakeet-transcriber_amd64.deb" "$BASE/parakeet-transcriber_amd64.deb"
    echo "Installing (your password may be asked for)…"
    if [ "$(id -u)" -eq 0 ]; then
        apt-get install -y "$work/parakeet-transcriber_amd64.deb"
    else
        sudo apt-get install -y "$work/parakeet-transcriber_amd64.deb"
    fi
    echo "Done. Open \"Parakeet Transcriber\" from the app menu, or run: parakeet-transcriber"
    exit 0
fi

bin="$HOME/.local/bin"
apps="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
target="$bin/parakeet-transcriber"
mkdir -p "$bin" "$apps"

echo "Downloading the AppImage…"
curl -fL --progress-bar -o "$work/app.AppImage" "$BASE/Parakeet-Transcriber-x86_64.AppImage"
chmod +x "$work/app.AppImage"
mv "$work/app.AppImage" "$target"

cat > "$apps/parakeet-transcriber.desktop" <<DESKTOP
[Desktop Entry]
Type=Application
Name=Parakeet Transcriber
Comment=Fast local transcription with speaker labels
Exec="$target" %f
Terminal=false
Categories=AudioVideo;Audio;Video;
DESKTOP

echo "Done. Open \"Parakeet Transcriber\" from the app menu, or run: $target"
case ":$PATH:" in
    *":$bin:"*) ;;
    *) echo "Note: $bin is not on your PATH, so use the full path above in a terminal." ;;
esac
echo "If it does not start, your system may lack FUSE: install the package named libfuse2 (or fuse2)."
