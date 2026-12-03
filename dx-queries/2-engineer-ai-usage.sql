-- DX Productivity datafeed 2 of 3: engineer AI usage (drives the AI Impact view)
-- In the app: Rows are "One per engineer", period column "week", default category "AI".
--
-- One row per developer for one week, chosen by $weeks_ago (see 1-engineer-delivery.sql),
-- across every enabled AI tool DX tracks (Copilot, Cursor, Claude Code, Codex, bespoke
-- tools, ...). Developers with no AI usage get 0 active days, which the AI Impact view
-- treats as "not using AI". Rows = developers (up to 1,000 fit the datafeed limit).
WITH weeks AS (
  -- The one week to return: $weeks_ago = 0 is this week (Monday start), 1 is last week,
  -- and so on. The app sets it; when previewing in Data Studio, enter 0.
  SELECT date_trunc('week', now()) - make_interval(weeks => ($weeks_ago)::int) AS week,
         date_trunc('week', now()) - make_interval(weeks => ($weeks_ago)::int - 1) AS week_end
),
devs AS (
  SELECT id, lower(email) AS email
  FROM dx_users
  WHERE deleted_at IS NULL
    AND email IS NOT NULL
    AND COALESCE(developer::text, 'false') IN ('true', 't')
    AND NOT COALESCE(protected, false)
),
usage AS (
  SELECT m.dx_user_id,
         date_trunc('week', m.date) AS week,
         count(DISTINCT m.date) FILTER (WHERE m.is_active) AS ai_active_days,
         count(DISTINCT m.ai_tool_id) FILTER (WHERE m.is_active) AS ai_tools_used,
         sum(COALESCE(m.input_tokens, 0) + COALESCE(m.output_tokens, 0)
             + COALESCE(m.cache_write_tokens, 0) + COALESCE(m.cache_read_tokens, 0)) AS ai_tokens,
         sum(m.spend_cents) / 100.0 AS ai_spend_usd
  FROM ai_tool_daily_metrics m
  JOIN ai_tools t ON t.id = m.ai_tool_id AND COALESCE(t.enabled, true)
  WHERE m.date >= (SELECT week FROM weeks)
    AND m.date < (SELECT week_end FROM weeks)
    AND m.dx_user_id IS NOT NULL
  GROUP BY 1, 2
),
ai_code AS (
  -- Share of each merged PR's code that DX attributes to AI, averaged per week.
  SELECT dx_user_id,
         date_trunc('week', merged) AS week,
         avg(pct_ai) AS ai_code_pct
  FROM pull_requests
  WHERE merged >= (SELECT week FROM weeks)
    AND merged < (SELECT week_end FROM weeks)
    AND pct_ai IS NOT NULL
    AND NOT COALESCE(bot_authored, false)
    AND NOT COALESCE(deleted, false)
    AND NOT COALESCE(draft, false)
  GROUP BY 1, 2
)
SELECT d.email,
       to_char(w.week, 'YYYY-MM-DD') AS week,
       COALESCE(u.ai_active_days, 0) AS ai_active_days,
       COALESCE(u.ai_tools_used, 0) AS ai_tools_used,
       round(a.ai_code_pct::numeric, 1) AS ai_code_pct,
       COALESCE(u.ai_tokens, 0) AS ai_tokens,
       round(COALESCE(u.ai_spend_usd, 0)::numeric, 2) AS ai_spend_usd
FROM devs d
CROSS JOIN weeks w
LEFT JOIN usage u ON u.dx_user_id = d.id AND u.week = w.week
LEFT JOIN ai_code a ON a.dx_user_id = d.id AND a.week = w.week
ORDER BY d.email, w.week;
