// Pure helpers for the self-updater (no Electron imports, so they can be unit tested).
import { isReleaseAssetUrl, isReleasePageUrl } from './urls'

export interface ReleaseInfo {
  version: string
  notes: string
  pageUrl: string
  assetName: string
  assetUrl: string
  assetSize: number
}

/** Compares dotted numeric versions ("1.0.12" vs "1.0.9"); a leading "v" is ignored. */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string): number[] =>
    v
      .replace(/^v/i, '')
      .split('.')
      .map((n) => parseInt(n, 10) || 0)
  const pa = parts(a)
  const pb = parts(b)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (diff !== 0) return Math.sign(diff)
  }
  return 0
}

interface GitHubRelease {
  tag_name?: string
  body?: string | null
  html_url?: string
  draft?: boolean
  prerelease?: boolean
  assets?: { name?: string; browser_download_url?: string; size?: number }[]
}

/**
 * The update to install from a GitHub "latest release" response, or null when it isn't
 * newer than `currentVersion` or has no zip for this Mac's architecture.
 */
export function pickUpdate(
  release: GitHubRelease,
  currentVersion: string,
  arch: string
): ReleaseInfo | null {
  if (!release.tag_name || release.draft || release.prerelease) return null
  if (compareVersions(release.tag_name, currentVersion) <= 0) return null
  const asset = (release.assets ?? []).find((a) => a.name?.endsWith(`-${arch}-mac.zip`))
  // Only ever download from this repository's releases on github.com.
  if (
    !asset?.name ||
    !asset.browser_download_url ||
    !isReleaseAssetUrl(asset.browser_download_url)
  ) {
    return null
  }
  return {
    version: release.tag_name.replace(/^v/i, ''),
    notes: release.body ?? '',
    pageUrl: release.html_url && isReleasePageUrl(release.html_url) ? release.html_url : '',
    assetName: asset.name,
    assetUrl: asset.browser_download_url,
    assetSize: asset.size ?? 0
  }
}

/**
 * The bash script that swaps in the new app once this one has quit, then relaunches it.
 * If the swap fails, the original app is put back and reopened.
 */
export function swapScript(pid: number, currentApp: string, newApp: string): string {
  const q = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`
  return `#!/bin/bash
while kill -0 ${pid} 2>/dev/null; do sleep 0.3; done
OLD=${q(currentApp)}
NEW=${q(newApp)}
BACKUP="$OLD.previous"
rm -rf "$BACKUP"
if mv "$OLD" "$BACKUP" && mv "$NEW" "$OLD"; then
  rm -rf "$BACKUP"
else
  [ -d "$BACKUP" ] && [ ! -d "$OLD" ] && mv "$BACKUP" "$OLD"
fi
open "$OLD"
`
}
