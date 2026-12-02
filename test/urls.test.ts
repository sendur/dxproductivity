import { describe, expect, it } from 'vitest'
import {
  checkDxBaseUrl,
  isAllowedDownloadHost,
  isReleaseAssetUrl,
  isReleasePageUrl,
  normalizeSubdomain
} from '../src/main/urls'
import { pickUpdate } from '../src/main/updateCheck'

describe('checkDxBaseUrl', () => {
  it('accepts https DX hosts and normalizes them', () => {
    expect(checkDxBaseUrl('https://api.getdx.com/')).toBe('https://api.getdx.com')
    expect(checkDxBaseUrl('  https://API.getdx.net ')).toBe('https://api.getdx.net')
    expect(checkDxBaseUrl('https://acme.getdx.com/api/')).toBe('https://acme.getdx.com/api')
  })

  it.each([
    'http://api.getdx.com',
    'https://getdx.com.evil.example',
    'https://evilgetdx.com',
    'https://api.getdx.com.attacker.io/x',
    'https://user:pw@api.getdx.com',
    'https://api.getdx.com:8443',
    'file:///etc/passwd',
    'not a url'
  ])('rejects %s', (url) => {
    expect(() => checkDxBaseUrl(url)).toThrow()
  })
})

describe('normalizeSubdomain', () => {
  it('accepts a subdomain or a full BambooHR URL', () => {
    expect(normalizeSubdomain('Acme')).toBe('acme')
    expect(normalizeSubdomain('https://acme-co.bamboohr.com/home')).toBe('acme-co')
    expect(normalizeSubdomain('')).toBe('')
  })
  it.each(['../v1', 'acme/../x', 'acme?x=1', 'ac me', '-acme'])('rejects %s', (input) => {
    expect(() => normalizeSubdomain(input)).toThrow()
  })
})

describe('update URLs', () => {
  const ok = 'https://github.com/sendur/dxproductivity/releases/download/v1.0.3/a-arm64-mac.zip'
  it('only accepts this repository’s release downloads', () => {
    expect(isReleaseAssetUrl(ok)).toBe(true)
    expect(isReleaseAssetUrl(ok.replace('sendur/dxproductivity', 'evil/dxproductivity'))).toBe(
      false
    )
    expect(isReleaseAssetUrl(ok.replace('https://github.com', 'https://evil.example'))).toBe(false)
    expect(isReleaseAssetUrl(ok.replace('https', 'http'))).toBe(false)
  })
  it('allows GitHub’s download hosts after redirects, nothing else', () => {
    expect(isAllowedDownloadHost('https://release-assets.githubusercontent.com/x')).toBe(true)
    expect(isAllowedDownloadHost('https://objects.githubusercontent.com/x')).toBe(true)
    expect(isAllowedDownloadHost('https://evil.example/x')).toBe(false)
    expect(isAllowedDownloadHost('http://objects.githubusercontent.com/x')).toBe(false)
  })
  it('only links to this repository’s release pages', () => {
    expect(isReleasePageUrl('https://github.com/sendur/dxproductivity/releases/tag/v1.0.3')).toBe(
      true
    )
    expect(isReleasePageUrl('javascript:alert(1)')).toBe(false)
    expect(isReleasePageUrl('https://evil.example/sendur/dxproductivity/releases/')).toBe(false)
  })
  it('ignores a release whose download points elsewhere', () => {
    const release = {
      tag_name: 'v9.0.0',
      html_url: 'javascript:alert(1)',
      assets: [
        { name: 'x-arm64-mac.zip', browser_download_url: 'https://evil.example/x-arm64-mac.zip' }
      ]
    }
    expect(pickUpdate(release, '1.0.0', 'arm64')).toBeNull()
    const legit = { ...release, assets: [{ name: 'x-arm64-mac.zip', browser_download_url: ok }] }
    expect(pickUpdate(legit, '1.0.0', 'arm64')?.pageUrl).toBe('')
  })
})
