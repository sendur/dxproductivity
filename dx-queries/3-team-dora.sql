-- DX Productivity datafeed 3 of 3: DORA metrics per team (drives the DORA view)
-- In the app: Rows are "One per team", period column "week", default category "DORA".
--
-- One row per team for one week, chosen by $weeks_ago (see 1-engineer-delivery.sql).
-- Follows DX's system-based DORA
-- definitions: production deployments and incidents are attributed to teams through
-- service ownership in the DX catalog (deployment/incident service identifiers must match
-- catalog service identifiers, and each service needs an owner team).
--   deployments_per_week   successful production deployments
--   lead_time_hours        median time from first PR commit to deployment
--   change_failure_pct     incidents / deployments x 100 (DX's definition)
--   time_to_restore_hours  median time from incident start to resolution
WITH weeks AS (
  -- The one week to return: $weeks_ago = 0 is this week (Monday start), 1 is last week,
  -- and so on. The app sets it; when previewing in Data Studio, enter 0.
  SELECT date_trunc('week', now()) - make_interval(weeks => ($weeks_ago)::int) AS week,
         date_trunc('week', now()) - make_interval(weeks => ($weeks_ago)::int - 1) AS week_end
),
service_teams AS (
  SELECT DISTINCT e.id AS entity_id, e.identifier AS service_identifier, t.name AS team
  FROM dx_catalog_entities e
  JOIN dx_catalog_entity_owners o ON o.entity_id = e.id AND o.team_id IS NOT NULL
  JOIN dx_teams t ON t.id = o.team_id AND t.deleted_at IS NULL
  WHERE e.entity_type_identifier = 'service'
),
deploys AS (
  SELECT DISTINCT st.team,
         date_trunc('week', d.deployed_at) AS week,
         d.id,
         extract(epoch FROM d.deployed_at - d.first_pr_commit_at) / 3600.0 AS lead_hours
  FROM deployments d
  JOIN deployment_service_memberships m ON m.deployment_id = d.id
  JOIN deployment_services s ON s.id = m.deployment_service_id
  JOIN service_teams st ON st.service_identifier = s.identifier
  WHERE d.deployed_at >= (SELECT week FROM weeks)
    AND d.deployed_at < (SELECT week_end FROM weeks)
    AND lower(COALESCE(d.environment, 'production')) = 'production'
    AND COALESCE(d.success, true)
),
deploy_stats AS (
  SELECT team, week,
         count(*) AS deployments,
         percentile_cont(0.5) WITHIN GROUP (ORDER BY lead_hours) AS lead_time_hours
  FROM deploys
  GROUP BY 1, 2
),
incs AS (
  -- started_at / started_to_resolved are text in DX's docs but timestamp/number in some
  -- accounts; going through ::text handles both (and treats blanks as missing).
  SELECT DISTINCT st.team,
         date_trunc('week', NULLIF(i.started_at::text, '')::timestamptz) AS week,
         i.id,
         NULLIF(i.started_to_resolved::text, '')::numeric / 3600.0 AS restore_hours
  FROM incidents i
  JOIN dx_catalog_entity_incidents ei ON ei.incident_id = i.id
  JOIN service_teams st ON st.entity_id = ei.entity_id
  WHERE NULLIF(i.started_at::text, '')::timestamptz >= (SELECT week FROM weeks)
    AND NULLIF(i.started_at::text, '')::timestamptz < (SELECT week_end FROM weeks)
    AND COALESCE(i.accepted, true)
    AND NOT COALESCE(i.deleted, false)
),
incident_stats AS (
  SELECT team, week,
         count(*) AS incidents,
         percentile_cont(0.5) WITHIN GROUP (ORDER BY restore_hours) AS time_to_restore_hours
  FROM incs
  GROUP BY 1, 2
)
SELECT t.team,
       to_char(w.week, 'YYYY-MM-DD') AS week,
       COALESCE(ds.deployments, 0) AS deployments_per_week,
       round(ds.lead_time_hours::numeric, 1) AS lead_time_hours,
       CASE WHEN ds.deployments > 0
            THEN round(100.0 * COALESCE(i.incidents, 0) / ds.deployments, 1) END AS change_failure_pct,
       round(i.time_to_restore_hours::numeric, 1) AS time_to_restore_hours
FROM (SELECT DISTINCT team FROM service_teams) t
CROSS JOIN weeks w
LEFT JOIN deploy_stats ds ON ds.team = t.team AND ds.week = w.week
LEFT JOIN incident_stats i ON i.team = t.team AND i.week = w.week
ORDER BY t.team, w.week;
