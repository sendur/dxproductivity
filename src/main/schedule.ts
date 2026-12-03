// When to sync and how far back to fetch. Pure (no Electron imports) so it can be tested.

const WEEK_MS = 7 * 24 * 60 * 60 * 1000
/** After a failed sync, try again this soon instead of waiting a whole interval. */
export const RETRY_AFTER_FAILURE_MS = 15 * 60 * 1000
/** A sync that catches up after a long gap fetches at most this many weeks back. */
export const MAX_CATCH_UP_WEEKS = 52

/**
 * When the next scheduled sync is due (epoch ms): the last successful sync plus the
 * interval, or 15 minutes after a failure that happened since. Never synced = due now.
 * Being computed from timestamps (not timers) keeps it right across sleep and restarts.
 */
export function nextSyncTime(
  lastSuccessAt: string | null,
  lastFailureAt: string | null,
  intervalMinutes: number,
  now: number
): number {
  if (!lastSuccessAt) {
    return lastFailureAt ? Date.parse(lastFailureAt) + RETRY_AFTER_FAILURE_MS : now
  }
  if (lastFailureAt && Date.parse(lastFailureAt) > Date.parse(lastSuccessAt)) {
    return Date.parse(lastFailureAt) + RETRY_AFTER_FAILURE_MS
  }
  return Date.parse(lastSuccessAt) + intervalMinutes * 60 * 1000
}

/** Monday 00:00 UTC of the week containing `ms`. */
function mondayUtc(ms: number): number {
  const d = new Date(ms)
  d.setUTCHours(0, 0, 0, 0)
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7))
  return d.getTime()
}

/**
 * How many weeks before this one a regular sync fetches ($weeks_ago 0…n). The week the last
 * sync ran in was still in progress then, so it's fetched again, along with every week
 * since; and always at least last week (which finishes after a sync late in the week).
 * After a gap (app closed, laptop asleep) this covers every missed week.
 */
export function weeksToFetch(lastSuccessAt: string | null, now: number): number {
  if (!lastSuccessAt) return 1
  const weeksSince = Math.round((mondayUtc(now) - mondayUtc(Date.parse(lastSuccessAt))) / WEEK_MS)
  return Math.min(MAX_CATCH_UP_WEEKS, Math.max(1, weeksSince))
}
