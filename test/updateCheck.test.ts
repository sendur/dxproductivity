import { describe, expect, it } from 'vitest'
import { execFileSync } from 'child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { compareVersions, pickUpdate, swapScript } from '../src/main/updateCheck'

describe('compareVersions', () => {
  it('compares numerically, ignoring a leading v', () => {
    expect(compareVersions('1.0.12', '1.0.9')).toBe(1)
    expect(compareVersions('v1.0.9', '1.0.12')).toBe(-1)
    expect(compareVersions('1.0', '1.0.0')).toBe(0)
    expect(compareVersions('2.0.0', '1.99.99')).toBe(1)
  })
})

describe('pickUpdate', () => {
  const release = {
    tag_name: 'v1.0.14',
    body: 'Built from abc1234',
    html_url: 'https://github.com/sendur/dxproductivity/releases/tag/v1.0.14',
    assets: [
      {
        name: 'dxproductivity-1.0.14-arm64.dmg',
        browser_download_url:
          'https://github.com/sendur/dxproductivity/releases/download/v1.0.14/arm.dmg',
        size: 1
      },
      {
        name: 'dxproductivity-1.0.14-arm64-mac.zip',
        browser_download_url:
          'https://github.com/sendur/dxproductivity/releases/download/v1.0.14/arm.zip',
        size: 120
      },
      {
        name: 'dxproductivity-1.0.14-x64-mac.zip',
        browser_download_url:
          'https://github.com/sendur/dxproductivity/releases/download/v1.0.14/x64.zip',
        size: 130
      }
    ]
  }

  it('picks the zip for this architecture when the release is newer', () => {
    expect(pickUpdate(release, '1.0.9', 'arm64')).toEqual({
      version: '1.0.14',
      notes: 'Built from abc1234',
      pageUrl: 'https://github.com/sendur/dxproductivity/releases/tag/v1.0.14',
      assetName: 'dxproductivity-1.0.14-arm64-mac.zip',
      assetUrl: 'https://github.com/sendur/dxproductivity/releases/download/v1.0.14/arm.zip',
      assetSize: 120
    })
    expect(pickUpdate(release, '1.0.9', 'x64')?.assetUrl).toBe(
      'https://github.com/sendur/dxproductivity/releases/download/v1.0.14/x64.zip'
    )
  })

  it('ignores same/older versions, drafts, prereleases and missing architectures', () => {
    expect(pickUpdate(release, '1.0.14', 'arm64')).toBeNull()
    expect(pickUpdate(release, '1.1.0', 'arm64')).toBeNull()
    expect(pickUpdate({ ...release, prerelease: true }, '1.0.0', 'arm64')).toBeNull()
    expect(pickUpdate({ ...release, draft: true }, '1.0.0', 'arm64')).toBeNull()
    expect(pickUpdate(release, '1.0.0', 'ia32')).toBeNull()
  })
})

describe('swapScript', () => {
  // A finished process id, so the script doesn't wait.
  const deadPid = Number(execFileSync('bash', ['-c', 'sleep 0 & echo $!']).toString().trim())

  function setup(): { dir: string; oldApp: string; newApp: string; run: () => void } {
    const dir = mkdtempSync(join(tmpdir(), 'dxp-swap-'))
    const oldApp = join(dir, "DX Productivity's.app")
    const newApp = join(dir, 'staging', 'DX Productivity.app')
    mkdirSync(oldApp, { recursive: true })
    writeFileSync(join(oldApp, 'version'), 'old')
    mkdirSync(newApp, { recursive: true })
    writeFileSync(join(newApp, 'version'), 'new')
    // Stand-in for macOS `open`, recording what was relaunched.
    const bin = join(dir, 'bin')
    mkdirSync(bin)
    writeFileSync(join(bin, 'open'), `#!/bin/bash\necho "$1" > "${dir}/opened"\n`)
    chmodSync(join(bin, 'open'), 0o755)
    const script = join(dir, 'swap.sh')
    const run = (): void => {
      writeFileSync(script, swapScript(deadPid, oldApp, newApp))
      execFileSync('bash', [script], {
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }
      })
    }
    return { dir, oldApp, newApp, run }
  }

  it('replaces the app (paths with spaces and quotes) and relaunches it', () => {
    const { dir, oldApp, run } = setup()
    run()
    expect(readFileSync(join(oldApp, 'version'), 'utf8')).toBe('new')
    expect(existsSync(`${oldApp}.previous`)).toBe(false)
    expect(readFileSync(join(dir, 'opened'), 'utf8').trim()).toBe(oldApp)
    rmSync(dir, { recursive: true, force: true })
  })

  it('puts the original back and relaunches it if the new app is missing', () => {
    const { dir, oldApp, newApp, run } = setup()
    rmSync(newApp, { recursive: true })
    run()
    expect(readFileSync(join(oldApp, 'version'), 'utf8')).toBe('old')
    expect(readFileSync(join(dir, 'opened'), 'utf8').trim()).toBe(oldApp)
    rmSync(dir, { recursive: true, force: true })
  })
})
