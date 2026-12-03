import { describe, expect, it } from 'vitest'
import { nextSyncTime, weeksToFetch, RETRY_AFTER_FAILURE_MS } from '../src/main/schedule'

const t = (iso: string): number => Date.parse(iso)
const DAY = 24 * 60

describe('nextSyncTime', () => {
  it('is due right away when the app has never synced', () => {
    expect(nextSyncTime(null, null, 7 * DAY, t('2026-12-03T10:00:00Z'))).toBe(
      t('2026-12-03T10:00:00Z')
    )
  })
  it('is the last successful sync plus the interval (weekly)', () => {
    expect(nextSyncTime('2026-12-01T09:00:00Z', null, 7 * DAY, t('2026-12-03T10:00:00Z'))).toBe(
      t('2026-12-08T09:00:00Z')
    )
  })
  it('is already due when the app was closed past the interval', () => {
    const now = t('2026-12-20T10:00:00Z')
    expect(nextSyncTime('2026-12-01T09:00:00Z', null, 7 * DAY, now)).toBeLessThan(now)
  })
  it('retries 15 minutes after a failure instead of waiting a week', () => {
    expect(
      nextSyncTime(
        '2026-12-01T09:00:00Z',
        '2026-12-08T09:00:00Z',
        7 * DAY,
        t('2026-12-08T09:00:01Z')
      )
    ).toBe(t('2026-12-08T09:00:00Z') + RETRY_AFTER_FAILURE_MS)
    expect(nextSyncTime(null, '2026-12-08T09:00:00Z', 60, 0)).toBe(
      t('2026-12-08T09:00:00Z') + RETRY_AFTER_FAILURE_MS
    )
  })
  it('ignores a failure older than the last success', () => {
    expect(
      nextSyncTime('2026-12-01T09:00:00Z', '2026-11-30T09:00:00Z', 60, t('2026-12-01T09:30:00Z'))
    ).toBe(t('2026-12-01T10:00:00Z'))
  })
})

describe('weeksToFetch', () => {
  const now = t('2026-12-03T10:00:00Z') // Thursday; this week starts Monday 30 Nov
  it('fetches this week and last week normally', () => {
    expect(weeksToFetch(null, now)).toBe(1)
    expect(weeksToFetch('2026-12-03T09:00:00Z', now)).toBe(1) // an hour ago
    expect(weeksToFetch('2026-11-30T00:00:00Z', now)).toBe(1) // earlier this week
    expect(weeksToFetch('2026-11-27T10:00:00Z', now)).toBe(1) // last week: weeks 0…1
  })
  it('covers every week missed while the app was closed', () => {
    expect(weeksToFetch('2026-11-20T10:00:00Z', now)).toBe(2) // two weeks back → weeks 0…2
    expect(weeksToFetch('2026-11-11T10:00:00Z', now)).toBe(3) // 22 days ago → weeks 0…3
  })
  it('stops at a year', () => {
    expect(weeksToFetch('2020-01-01T00:00:00Z', now)).toBe(52)
  })
})
