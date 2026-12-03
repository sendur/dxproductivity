# DX datafeeds

These three DX Data Studio queries give the app everything it uses from DX.
Teams and team membership come from the DX Web API automatically, so they don't need
a feed.

| #   | Query                                                | App setting "Rows are" | Default category | Used by                                                           |
| --- | ---------------------------------------------------- | ---------------------- | ---------------- | ----------------------------------------------------------------- |
| 1   | [`1-engineer-delivery.sql`](1-engineer-delivery.sql) | One per engineer       | Speed            | Explore, Scorecard, Engineers, AI Impact (performance)            |
| 2   | [`2-engineer-ai-usage.sql`](2-engineer-ai-usage.sql) | One per engineer       | AI               | AI Impact (AI usage), Explore, Scorecard, DORA (team AI adoption) |
| 3   | [`3-team-dora.sql`](3-team-dora.sql)                 | One per team           | DORA             | DORA                                                              |

What each one returns, per week:

- **Engineer delivery:** PRs merged, median cycle time (hours), median time to first
  review, revert rate %, lines changed, reviews given, and median review response time.
- **Engineer AI usage:** AI active days (0–7, across every enabled AI tool in DX),
  number of AI tools used, % of merged-PR code DX attributes to AI, tokens and spend
  (USD).
- **Team DORA:** production deployments, median lead time (first PR commit to
  deploy), change failure % (incidents ÷ deployments, DX's definition), and median
  time to restore.

## Set up each feed

1. In DX, open **Data Studio**, create a new query, and paste the SQL file's contents.
2. Run it to check the results, then **Save** it with the same name.
3. Open the query's **Share** menu and copy its datafeed token (`feed_token`).
4. In the app, go to **Settings → + Add feed**, then fill in:
   - **Name:** the query name
   - **Feed token:** the token from step 3
   - **Rows are:** as in the table above
   - **Default metric category:** as in the table above
   - **Period column:** `week`
   - Leave the email/team column blank (they're detected automatically) and leave
     template variables empty
5. Click **Test feed**, then **Save settings**.

Add the delivery feed before the AI usage feed. The AI Impact view uses the first
AI metric it finds as AI usage, and `ai_active_days` should be that metric.

## Limits and history

- **1,000 rows per feed:** DX's datafeed returns at most 1,000 rows. The engineer
  feeds return the current and previous week, so `developers × 2` rows. That fits up to
  500 developers. With more, change `interval '1 week'` in the `weeks` section to
  `interval '0 weeks'` (current week only, up to 1,000 developers). The app warns you
  if a feed reaches the limit.
- **History builds up:** every sync stores the weeks it receives and replaces any week
  it already had. Run it hourly (the default) and each week ends up complete.
- **Backfilling older history:** to load past weeks once, temporarily widen the
  `weeks` range in the saved query (for example `interval '12 weeks'` in DORA, or
  fewer weeks for large engineer feeds so you stay under 1,000 rows). Then click
  **Sync now** and change the query back.

## Prerequisites in DX

- **Engineers:** only DX users marked as developers are included. Deleted users and
  users whose metrics are protected in DX are left out.
- **DORA:** deployments and incidents are attributed to teams through **service
  ownership in the DX catalog**. Deployment and incident service identifiers must
  match catalog services, and each service needs an owner team (see DX's guide, [How
  should I set up the DX catalog for DORA
  metrics?](https://docs.getdx.com/knowledgebase/how-should-i-set-up-the-dx-catalog-for-dora-metrics/)).
  If DX's own DORA report shows data by team, this query will too.
- **AI usage:** comes from the AI tools connected in DX (Copilot, Cursor, Claude
  Code, Codex, bespoke tools and others). Disabled tools are ignored.

## Not covered by these feeds

- **DX survey (snapshot) scores, such as DXI:** DX only exposes these per team, never
  per engineer. The app doesn't show team-level metrics outside the DORA view yet.

## How these queries were checked

The table and column names come from DX's schema reference
([docs.getdx.com/schema](https://docs.getdx.com/schema/)). Each query was run
against a PostgreSQL copy of those tables with sample data covering bots, drafts,
deleted and protected users, staging and failed deployments, and declined incidents,
and every number was checked by hand. `test/fixtures/dx-feeds.json` holds that output
in DX's datafeed format, and `test/dxQueries.test.ts` checks that the app reads it
correctly. They haven't been run against a live DX account yet.
