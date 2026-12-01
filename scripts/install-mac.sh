#!/bin/bash
# Installs (or reinstalls) the latest DX Productivity release into /Applications.
#   curl -fsSL https://raw.githubusercontent.com/sendur/dxproductivity/main/scripts/install-mac.sh | bash
# After this, the app updates itself from GitHub Releases.
set -euo pipefail

REPO="sendur/dxproductivity"
APP_NAME="DX Productivity"
DEST="/Applications/$APP_NAME.app"

case "$(uname -m)" in
  arm64) ARCH=arm64 ;;
  x86_64) ARCH=x64 ;;
  *) echo "Unsupported Mac architecture: $(uname -m)" >&2; exit 1 ;;
esac

echo "Finding the latest release…"
URL=$(curl -fsSL "https://api.github.com/repos/$REPO/releases/latest" \
  | grep -o "\"browser_download_url\": *\"[^\"]*-$ARCH-mac\.zip\"" \
  | sed -E 's/.*"(https[^"]+)"/\1/' | head -n 1)
if [ -z "$URL" ]; then
  echo "No macOS ($ARCH) release found at https://github.com/$REPO/releases" >&2
  exit 1
fi

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
echo "Downloading $(basename "$URL")…"
curl -fL --progress-bar "$URL" -o "$TMP/app.zip"
ditto -x -k "$TMP/app.zip" "$TMP/unpacked"

# Quit a running copy before replacing it.
osascript -e "quit app \"$APP_NAME\"" >/dev/null 2>&1 || true
sleep 1
rm -rf "$DEST"
mv "$TMP/unpacked/$APP_NAME.app" "$DEST"
# The app isn't notarized (no Apple Developer ID), so clear the quarantine flag.
xattr -cr "$DEST"

echo "Installed $DEST"
open "$DEST"
