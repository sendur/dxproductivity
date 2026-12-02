// URL allowlists for everything the app sends secrets to or downloads code from. Pure (no
// Electron imports) so they can be unit tested.

const DX_DOMAINS = ['getdx.com', 'getdx.net']

/**
 * Returns the normalized DX API base URL, or throws if it isn't https on a DX domain. The
 * DX token is sent to this address, so it must never point anywhere else.
 */
export function checkDxBaseUrl(raw: string): string {
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    throw new Error(`"${raw}" isn't a valid URL`)
  }
  const host = url.hostname.toLowerCase()
  const onDx = DX_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`))
  if (url.protocol !== 'https:' || !onDx || url.username || url.password || url.port) {
    throw new Error(
      `The DX API base URL must be an https address on ${DX_DOMAINS.join(' or ')} (e.g. https://api.getdx.com)`
    )
  }
  return `${url.origin}${url.pathname}`.replace(/\/+$/, '')
}

const REPO_PATH = '/sendur/dxproductivity/'
/** GitHub serves release downloads from github.com, then redirects to its file hosts. */
const DOWNLOAD_HOSTS = [
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'github-releases.githubusercontent.com'
]

/** A release download link must point at this repository's releases on github.com. */
export function isReleaseAssetUrl(raw: string): boolean {
  try {
    const url = new URL(raw)
    return (
      url.protocol === 'https:' &&
      url.hostname === 'github.com' &&
      url.pathname.startsWith(`${REPO_PATH}releases/download/`)
    )
  } catch {
    return false
  }
}

/** Where a release download may end up after GitHub's redirects. */
export function isAllowedDownloadHost(raw: string): boolean {
  try {
    const url = new URL(raw)
    return url.protocol === 'https:' && DOWNLOAD_HOSTS.includes(url.hostname)
  } catch {
    return false
  }
}

/** A release page link shown in the app ("What's new"). */
export function isReleasePageUrl(raw: string): boolean {
  try {
    const url = new URL(raw)
    return (
      url.protocol === 'https:' &&
      url.hostname === 'github.com' &&
      url.pathname.startsWith(`${REPO_PATH}releases/`)
    )
  } catch {
    return false
  }
}

/**
 * Accepts either "acme" or "https://acme.bamboohr.com/..." and returns "acme". Throws for
 * anything that isn't a plain subdomain, since it becomes part of the API URL.
 */
export function normalizeSubdomain(input: string): string {
  const trimmed = input.trim()
  const match = trimmed.match(/^(?:https?:\/\/)?([^./]+)\.bamboohr\.com/i)
  const subdomain = (match ? match[1] : trimmed).toLowerCase()
  if (subdomain && !/^[a-z0-9][a-z0-9-]*$/.test(subdomain)) {
    throw new Error(`"${input}" isn't a BambooHR subdomain (e.g. "acme" from acme.bamboohr.com)`)
  }
  return subdomain
}
