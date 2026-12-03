#!/bin/bash
# Installs (or reinstalls) the latest DX Productivity release.
#   curl -fsSL https://raw.githubusercontent.com/sendur/dxproductivity/main/scripts/install-mac.sh | bash
# Installs into /Applications when you can write there, otherwise into ~/Applications
# (no admin rights needed). To choose the folder yourself, e.g. your Desktop:
#   curl -fsSL …/install-mac.sh | INSTALL_DIR="$HOME/Desktop" bash
# After this, the app updates itself from GitHub Releases wherever it's installed.
set -euo pipefail

REPO="sendur/dxproductivity"
APP_NAME="DX Productivity"

# A folder works if we can create and remove the app there (a copy left by an earlier
# install as another user, e.g. with sudo, can make an otherwise writable folder fail).
can_install_in() {
  local dir="$1"
  [ -d "$dir" ] && [ -w "$dir" ] || return 1
  [ ! -e "$dir/$APP_NAME.app" ] || [ -w "$dir/$APP_NAME.app" ]
}

if [ -n "${INSTALL_DIR:-}" ]; then
  DEST_DIR="$INSTALL_DIR"
  mkdir -p "$DEST_DIR" 2>/dev/null || true
  if ! can_install_in "$DEST_DIR"; then
    echo "Can't write to $DEST_DIR. Choose a folder you own, e.g. INSTALL_DIR=\"\$HOME/Desktop\"." >&2
    exit 1
  fi
elif can_install_in "/Applications"; then
  DEST_DIR="/Applications"
else
  DEST_DIR="$HOME/Applications"
  mkdir -p "$DEST_DIR"
  echo "No permission to install in /Applications, so installing in $DEST_DIR instead."
  if [ -e "/Applications/$APP_NAME.app" ]; then
    echo "Note: an older copy is still in /Applications. Delete it (Finder will ask for an admin"
    echo "password) so Spotlight and the Dock don't open the old version."
  fi
fi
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
