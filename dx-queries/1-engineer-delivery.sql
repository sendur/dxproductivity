-- DX Productivity datafeed 1 of 3: engineer delivery (speed, reviews, accuracy)
-- In the app: Rows are "One per engineer", period column "week", default category "Speed".
--
-- One row per developer per week for the current and previous week (Monday-start).
-- The app keeps every week it has seen, so history builds up as it syncs; re-syncing a
-- week replaces it. Rows = developers x 2, which stays under DX's 1,000-row datafeed limit
-- up to 500 developers.
WITH weeks AS (
  SELECT generate_series(
           date_trunc('week', now()) - interval '1 week',
           date_trunc('week', now()),
           interval '1 week'
         ) AS week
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
  WHERE merged >= (SELECT min(week) FROM weeks)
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
  WHERE r.created >= (SELECT min(week) FROM weeks)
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
