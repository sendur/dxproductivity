// The DX Data Studio queries in dx-queries/ were run against a PostgreSQL copy of DX's
// documented schema; fixtures/dx-feeds.json holds their real output in DX's datafeed format.
// These tests check that the app reads those exact columns the way the views expect.
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { extractMetrics, parseDatafeed, teamResolver } from '../src/main/transform'
import { defaultConfig } from '../src/renderer/src/utils/aiSegments'
import { defaultDoraConfig } from '../src/renderer/src/utils/dora'

const feeds = JSON.parse(readFileSync(join(__dirname, 'fixtures/dx-feeds.json'), 'utf8'))
const base = { emailColumn: '', teamColumn: '', periodColumn: 'week', columnCategories: {} }
const today = '2026-12-03'

const delivery = extractMetrics(
  { ...base, id: 'delivery', name: 'Engineer delivery', category: 'Speed', grain: 'engineer' },
  parseDatafeed(feeds.delivery),
  today
)
const ai = extractMetrics(
  { ...base, id: 'ai', name: 'Engineer AI usage', category: 'AI', grain: 'engineer' },
  parseDatafeed(feeds.aiUsage),
  today
)
const dora = extractMetrics(
  { ...base, id: 'dora', name: 'Team DORA', category: 'DORA', grain: 'team' },
  parseDatafeed(feeds.dora),
  today,
  teamResolver([
    { id: '2', name: 'Web' },
    { id: '3', name: 'Platform' }
  ])
)
const metrics = [...delivery.metrics, ...ai.metrics, ...dora.metrics]

describe('DX datafeed queries', () => {
  it('read without warnings, keyed by lower-case email / DX team and by week', () => {
    expect([...delivery.warnings, ...ai.warnings, ...dora.warnings]).toEqual([])
    expect(delivery.points).toContainEqual({
      metric: 'delivery:prs_merged',
      email: 'ava@acme.com',
      period: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      value: 2
    })
    expect(new Set(dora.teamPoints.map((p) => p.team))).toEqual(new Set(['Web', 'Platform']))
  })

  it('creates every metric with the right category', () => {
    expect(Object.fromEntries(metrics.map((m) => [m.key, m.category]))).toEqual({
      'delivery:prs_merged': 'Speed',
      'delivery:cycle_time_hours': 'Speed',
      'delivery:time_to_first_review_hours': 'Speed',
      'delivery:revert_rate_pct': 'Speed',
      'delivery:lines_changed': 'Speed',
      'delivery:reviews_given': 'Speed',
      'delivery:review_response_hours': 'Speed',
      'ai:ai_active_days': 'AI',
      'ai:ai_tools_used': 'AI',
      'ai:ai_code_pct': 'AI',
      'ai:ai_tokens': 'AI',
      'ai:ai_spend_usd': 'AI',
      'dora:deployments_per_week': 'DORA',
      'dora:lead_time_hours': 'DORA',
      'dora:change_failure_pct': 'DORA',
      'dora:time_to_restore_hours': 'DORA'
    })
  })

  it('AI Impact picks AI active days, PRs merged (higher is better) and revert rate (lower is better)', () => {
    const config = defaultConfig(metrics)
    expect(config.aiMetric).toBe('ai:ai_active_days')
    expect(config.perfMetrics).toEqual([
      { key: 'delivery:prs_merged', higherIsBetter: true },
      { key: 'delivery:revert_rate_pct', higherIsBetter: false }
    ])
  })

  it('DORA maps all four keys with the right units', () => {
    const dataset = {
      metrics,
      points: [...delivery.points, ...ai.points],
      teamPoints: dora.teamPoints
    }
    expect(defaultDoraConfig(dataset)).toEqual({
      deploymentFrequency: { metric: 'dora:deployments_per_week', unit: 'per week' },
      leadTime: { metric: 'dora:lead_time_hours', unit: 'hours' },
      changeFailureRate: { metric: 'dora:change_failure_pct', unit: 'percent' },
      recoveryTime: { metric: 'dora:time_to_restore_hours', unit: 'hours' }
    })
  })
})
