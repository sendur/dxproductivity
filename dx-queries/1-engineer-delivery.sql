-- DX Productivity datafeed 1 of 3: engineer delivery (speed, reviews, accuracy)
-- In the app: Rows are "One per engineer", period column "week", default category "Speed".
--
-- One row per developer for one week, chosen by $weeks_ago. The app asks for this week and
-- last week on every sync, and walks further back with Settings → Data → Full reload. It keeps
-- every week it has seen; re-syncing a week replaces it. Rows = developers, so up to 1,000
-- developers fit DX's 1,000-row datafeed limit.
WITH weeks AS (
  -- The one week to return: $weeks_ago = 0 is this week (Monday start), 1 is last week,
  -- and so on. The app sets it; when previewing in Data Studio, enter 0.
  SELECT date_trunc('week', now()) - make_interval(weeks => ($weeks_ago)::int) AS week,
         date_trunc('week', now()) - make_interval(weeks => ($weeks_ago)::int - 1) AS week_end
),
devs AS (
  -- Developers only; skips deleted users and anyone whose metrics are protected in DX.
  SELECT id, lower(email) AS email
  FROM dx_users
  WHERE deleted_at IS NULL
    AND email IS NOT NULL
    AND COALESCE(developer::text, 'false') IN ('true', 't')
    AND NOT COALESCE(protected, false)
),
prs AS (
  -- Pull requests the developer authored, by the week they merged (bots, drafts and
  -- deleted PRs excluded).
  SELECT dx_user_id,
         date_trunc('week', merged) AS week,
         count(*) AS prs_merged,
         percentile_cont(0.5) WITHIN GROUP (ORDER BY open_to_merge) / 3600.0 AS cycle_time_hours,
         percentile_cont(0.5) WITHIN GROUP (ORDER BY open_to_first_review) / 3600.0 AS time_to_first_review_hours,
         100.0 * avg(CASE WHEN reverted THEN 1 ELSE 0 END) AS revert_rate_pct,
         sum(COALESCE(additions, 0) + COALESCE(deletions, 0)) AS lines_changed
  FROM pull_requests
  WHERE merged >= (SELECT week FROM weeks)
    AND merged < (SELECT week_end FROM weeks)
    AND NOT COALESCE(bot_authored, false)
    AND NOT COALESCE(deleted, false)
    AND NOT COALESCE(draft, false)
  GROUP BY 1, 2
),
reviews AS (
  -- Reviews the developer gave to others, by the week they were submitted.
  SELECT r.dx_user_id,
         date_trunc('week', r.created) AS week,
         count(*) AS reviews_given,
         percentile_cont(0.5) WITHIN GROUP (ORDER BY r.time_since_request) / 3600.0 AS review_response_hours
  FROM pull_request_reviews r
  WHERE r.created >= (SELECT week FROM weeks)
    AND r.created < (SELECT week_end FROM weeks)
    AND NOT COALESCE(r.bot_authored, false)
  GROUP BY 1, 2
)
SELECT d.email,
       to_char(w.week, 'YYYY-MM-DD') AS week,
       COALESCE(p.prs_merged, 0) AS prs_merged,
       round(p.cycle_time_hours::numeric, 1) AS cycle_time_hours,
       round(p.time_to_first_review_hours::numeric, 1) AS time_to_first_review_hours,
       round(p.revert_rate_pct::numeric, 1) AS revert_rate_pct,
       COALESCE(p.lines_changed, 0) AS lines_changed,
       COALESCE(r.reviews_given, 0) AS reviews_given,
       round(r.review_response_hours::numeric, 1) AS review_response_hours
FROM devs d
CROSS JOIN weeks w
LEFT JOIN prs p ON p.dx_user_id = d.id AND p.week = w.week
LEFT JOIN reviews r ON r.dx_user_id = d.id AND r.week = w.week
ORDER BY d.email, w.week;
