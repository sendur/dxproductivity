#!/bin/bash
# Installs (or reinstalls) the latest DX Productivity release into the folder you run it
# from, then opens it. For example, to put it on your Desktop:
#   cd ~/Desktop
#   curl -fsSL https://raw.githubusercontent.com/sendur/dxproductivity/main/scripts/install-mac.sh | bash
# No admin rights needed. After this, the app updates itself from GitHub Releases.
set -euo pipefail

REPO="sendur/dxproductivity"
APP_NAME="DX Productivity"
DEST_DIR="$PWD"

if [ ! -w "$DEST_DIR" ] ||
  { [ -e "$DEST_DIR/$APP_NAME.app" ] && [ ! -w "$DEST_DIR/$APP_NAME.app" ]; }; then
  echo "Can't write to $DEST_DIR. Run the command from a folder you own, e.g. cd ~/Desktop" >&2
  exit 1
fi
# Copies from earlier installs elsewhere would show up in Spotlight and the Dock.
for old in "/Applications" "$HOME/Applications" "$HOME/Desktop"; do
  if [ "$old" != "$DEST_DIR" ] && [ -e "$old/$APP_NAME.app" ]; then
    echo "Note: an older copy is in $old. Delete it so you don't open the old version."
  fi
done
DEST="$DEST_DIR/$APP_NAME.app"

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
