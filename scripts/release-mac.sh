#!/bin/bash
# Builds the macOS app on this Mac, verifies it, and publishes it as a GitHub Release.
# Installed copies of the app then offer "Install & restart".
#
#   npm run release            build, check, then ask before uploading
#   npm run release -- --dry-run   build and check only; upload nothing
#
# Needs: macOS, Node 22+, and the GitHub CLI signed in (brew install gh && gh auth login).
set -euo pipefail

REPO="sendur/dxproductivity"
APP_NAME="DX Productivity"
DRY_RUN=false
[ "${1:-}" = "--dry-run" ] && DRY_RUN=true

step() { printf '\n\033[1m▸ %s\033[0m\n' "$1"; }
fail() { printf '\n\033[31m✗ %s\033[0m\n' "$1" >&2; exit 1; }

cd "$(dirname "$0")/.."

step "Checking prerequisites"
[ "$(uname -s)" = "Darwin" ] || fail "Releases are built on macOS."
command -v gh >/dev/null || fail "Install the GitHub CLI: brew install gh, then gh auth login"
gh auth status >/dev/null 2>&1 || fail "Sign in to GitHub first: gh auth login"
[ "$(node -p 'process.versions.node.split(".")[0]')" -ge 22 ] || fail "Node.js 22 or newer is required."

# Only committed, pushed code is released, so stray local files can't sneak in and the
# release always matches a commit on GitHub.
[ "$(git rev-parse --abbrev-ref HEAD)" = "main" ] || fail "Switch to the main branch first."
[ -z "$(git status --porcelain)" ] || fail "Commit or stash your changes first (git status shows uncommitted files)."
git fetch -q origin main
[ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] ||
  fail "Your main isn't the same as GitHub's. Pull or push first."
SHA=$(git rev-parse HEAD)

LATEST=$(gh release view --repo "$REPO" --json tagName -q .tagName 2>/dev/null || echo "v1.0.0")
IFS=. read -r MAJOR MINOR PATCH <<<"${LATEST#v}"
VERSION="$MAJOR.$MINOR.$((PATCH + 1))"
echo "Latest release: $LATEST → building $VERSION from ${SHA:0:7}"

step "Installing exact dependencies (npm ci)"
npm ci --no-audit --no-fund

step "Typecheck, lint and tests"
npm run typecheck
npm run lint
npm test

step "Building the app (Apple Silicon + Intel)"
rm -rf dist out
npx electron-vite build
CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder --mac --publish never \
  -c.extraMetadata.version="$VERSION"

step "Checking the packaged app"
case "$(uname -m)" in arm64) HOST_APP="dist/mac-arm64/$APP_NAME.app" ;; *) HOST_APP="dist/mac/$APP_NAME.app" ;; esac
codesign --verify --deep "$HOST_APP"
FUSES=$(npx --yes @electron/fuses read --app "$HOST_APP")
for fuse in "RunAsNode is Disabled" "EnableNodeOptionsEnvironmentVariable is Disabled" \
  "EnableNodeCliInspectArguments is Disabled" "EnableEmbeddedAsarIntegrityValidation is Enabled" \
  "OnlyLoadAppFromAsar is Enabled"; do
  echo "$FUSES" | grep -q "$fuse" || fail "Security fuse not set: $fuse"
done
echo "Security fuses set."
"$HOST_APP/Contents/MacOS/$APP_NAME" --self-test

step "Checking for API keys, tokens and data (build folder)"
node scripts/check-package.mjs dist

step "Checking for API keys, tokens and data (the exact files to upload)"
UPLOADS=(dist/*-mac.zip dist/*.dmg)
WORK=$(mktemp -d)
trap 'hdiutil detach -quiet "$WORK/mnt" 2>/dev/null || true; rm -rf "$WORK"' EXIT
for zip in dist/*-mac.zip; do
  # The zip must hold the app bundle and nothing else.
  OTHER=$(unzip -Z1 "$zip" | grep -v "^$APP_NAME.app/" || true)
  [ -z "$OTHER" ] || fail "$(basename "$zip") contains files outside the app: $OTHER"
  rm -rf "$WORK/zip" && mkdir "$WORK/zip" && ditto -x -k "$zip" "$WORK/zip"
  echo "$(basename "$zip"):"
  node scripts/check-package.mjs "$WORK/zip"
done
for dmg in dist/*.dmg; do
  mkdir -p "$WORK/mnt"
  hdiutil attach -quiet -readonly -nobrowse -mountpoint "$WORK/mnt" "$dmg"
  OTHER=$(ls -A "$WORK/mnt" | grep -vxE "$APP_NAME\.app|Applications|\.background|\.DS_Store|\.VolumeIcon\.icns|\.fseventsd|\.Trashes" || true)
  [ -z "$OTHER" ] || fail "$(basename "$dmg") contains unexpected files: $OTHER"
  echo "$(basename "$dmg"):"
  node scripts/check-package.mjs "$WORK/mnt/$APP_NAME.app"
  hdiutil detach -quiet "$WORK/mnt"
done

step "Ready to publish $VERSION"
ls -lh "${UPLOADS[@]}"
if $DRY_RUN; then
  echo "Dry run: nothing uploaded."
  exit 0
fi
read -r -p "Upload these as release v$VERSION on GitHub? [y/N] " ANSWER
[ "$ANSWER" = "y" ] || [ "$ANSWER" = "Y" ] || { echo "Not uploaded."; exit 0; }

gh release create "v$VERSION" "${UPLOADS[@]}" --repo "$REPO" --target "$SHA" \
  --title "$APP_NAME $VERSION" \
  --notes "Built locally from ${SHA:0:7}: $(git log -1 --pretty=%s)"
echo "Published https://github.com/$REPO/releases/tag/v$VERSION"
