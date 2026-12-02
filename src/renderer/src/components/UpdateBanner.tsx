import { formatRelative } from '../utils/format'
import type { UpdateStatus } from '../../../shared/types'

export function UpdateBanner({
  status
}: {
  status: UpdateStatus | null
}): React.JSX.Element | null {
  if (!status?.supported) return null
  if (status.state === 'downloading' || status.state === 'installing') {
    return (
      <div className="banner">
        <span className="grow">
          {status.state === 'downloading'
            ? `Downloading version ${status.available?.version}… ${Math.round(status.progress * 100)}%`
            : 'Installing the update. The app will restart in a moment.'}
        </span>
      </div>
    )
  }
  if (status.available) {
    return (
      <div className="banner update">
        <span className="grow">
          <b>Version {status.available.version}</b> is ready (you have {status.currentVersion}).
          {status.error && <span className="test-result fail"> {status.error}</span>}
        </span>
        {status.available.pageUrl && (
          <a className="btn small" href={status.available.pageUrl} target="_blank" rel="noreferrer">
            What&apos;s new
          </a>
        )}
        <button className="btn small primary" onClick={() => window.api.update.install()}>
          Install &amp; restart
        </button>
      </div>
    )
  }
  return null
}

export function VersionInfo({ status }: { status: UpdateStatus | null }): React.JSX.Element | null {
  if (!status) return null
  // What the last check found, so clicking "Check for updates" always shows a result.
  let result: React.ReactNode = null
  if (status.supported && status.state === 'idle') {
    if (status.error) {
      result = <span className="test-result fail">{status.error}</span>
    } else if (status.available) {
      result = (
        <span className="update-result">
          Version {status.available.version} is available (see the banner above)
        </span>
      )
    } else if (status.lastCheckedAt) {
      result = (
        <span className="update-result">
          ✓ Up to date · checked {formatRelative(status.lastCheckedAt)}
        </span>
      )
    }
  }
  return (
    <span className="version-info">
      <span>
        Version {status.currentVersion}
        {status.supported && (
          <>
            {' · '}
            <button
              className="btn link"
              style={{ fontSize: 'inherit' }}
              disabled={status.state !== 'idle'}
              onClick={() => window.api.update.check()}
            >
              {status.state === 'checking' ? 'Checking…' : 'Check for updates'}
            </button>
          </>
        )}
      </span>
      {result}
    </span>
  )
}
