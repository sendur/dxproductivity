# DX Productivity

A desktop app (Electron + React + TypeScript) that keeps pulling engineering
productivity metrics from [DX](https://getdx.com) and joins them with level,
role and promotion history from BambooHR. It never pulls salary or any other
pay information (see [No salary data](#no-salary-data)). You can slice the numbers by engineer,
team, level, role type, employment type and metric category, see who is
getting real value from AI, and track DORA metrics per team.

## Features

- **Scheduled sync and full reload.** Syncs on a schedule you pick (every hour,
  6 hours, day or week). If the app was closed or the Mac was asleep when a sync
  was due, it runs at launch and catches up on every missed week. **Full reload**
  re-fetches a chosen range (3 months to 3 years) from DX plus all of BambooHR.
  Everything goes into an encrypted local database, so trends build up over
  time. See [Where data is stored](#where-data-is-stored).
- **Explore.** Pick a metric, group by any dimension, and choose average,
  median, p75, total, min or max. You get a ranked bar chart, a trend line
  across the filtered engineers, and a breakdown table with headcount and
  promotion rate per group.
- **AI Impact.** A 2×2 with AI usage across and performance down, one dot per
  engineer. It splits engineers into **AI-accelerated** (use AI and outperform),
  **AI, not yet effective** (use AI but trail on speed or accuracy) and **not
  using AI** (split into strong and trailing). It also has segment counts, the
  mix per team/level/role, and a sortable list of engineers. See
  [How AI segments work](#how-ai-segments-work).
- **DORA.** The four keys (deployment frequency, lead time for changes,
  change failure rate, failed deployment recovery time) for the org and per
  team. Each is rated Elite / High / Medium / Low against the DORA benchmarks,
  with trends and each team's AI adoption alongside. See
  [How DORA works](#how-dora-works).
- **Scorecard.** A matrix of groups × metrics, filterable by metric category
  (Speed / Quality / Effectiveness / Impact / AI / Other) and sortable by any
  column.
- **Engineers.** A searchable, sortable roster. Click anyone to see their
  team path, level, job history (with promotions marked), and a sparkline per metric compared with the median for their level.
- **SQL.** Write raw SQL against the local database, with autocomplete for
  tables, columns and (inside quotes) metric, team and level names. Save and
  reopen queries, export results to CSV. See [SQL view](#sql-view).
- **Filters.** Time window, team group, team, level, role type and
  employment type apply to every view.
- CSV export from every view.
- **Explore with sample data** lets you try the app before entering any keys.

## Where each field comes from

| Field                      | Source                                                                                                                                    |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Metrics                    | DX Data Studio queries pulled through the `queries.datafeed` Web API, one row per engineer or one row per team                            |
| Team and team group        | DX teams (`teams.list` + `teams.info`). An engineer is placed on the deepest team they belong to, and the group is the top-level ancestor |
| Name, job title, hire date | BambooHR employee report                                                                                                                  |
| Level                      | A BambooHR field you choose. If none is set, it's derived from the job title (`L4`, `IC3`, Senior, Staff, Principal…)                     |
| Role type                  | A BambooHR field you choose. If none is set, ordered keyword rules are matched against the job title (editable in Settings)               |
| Employment type            | BambooHR `employmentHistoryStatus` by default (Full-Time, Contractor…)                                                                    |
| Promotions                 | Every job-title change between consecutive rows of the BambooHR **Job Information** table                                                 |

DX and BambooHR records are joined on **work email** (case-insensitive).

## Where data is stored

Everything synced from DX and BambooHR goes into one local SQLite database,
`dxproductivity.db`, in the app's data folder
(`~/Library/Application Support/dxproductivity/` on a Mac). The **whole file is
encrypted** with SQLCipher (AES-256). Its key is random, generated on first
launch, and kept in the OS keychain the same way the API keys are.

- **History is kept indefinitely.** Each sync adds new periods and replaces
  values for periods DX sends again. Nothing is pruned. A metric's history is
  only deleted when you remove its feed in Settings, not when a query
  temporarily stops returning a column.
- **Only the selected time window is loaded** into the app. Choose
  **All history** in the time-window menu to load everything. Trend charts
  cover the selected window.
- Versions before the database stored data in `metrics.json` and
  `people.json`. They are imported on first launch and then deleted.
- If the database ever can't be decrypted (for example, the keychain entry was
  removed), it's moved aside as `dxproductivity.unreadable-<time>.db`, and a
  fresh one is created and refilled by the next sync. History that DX no
  longer returns can't be recovered in that case.

## SQL view

**SQL** in the sidebar runs SQLite queries against the app's local database.

- **A copy of the data.** Queries never touch the database file. They run on
  an in-memory copy of the synced data, refreshed automatically after each
  sync; with years of data the first query after a sync can take a few seconds.
- **Read-only.** Anything other than a read (INSERT, UPDATE, DELETE, DROP,
  ATTACH, PRAGMA…) is refused.
- **Run** (⌘↵ / Ctrl+↵) runs the statement under the cursor, or the selected
  text, so one editor can hold several queries. Results show up to 5,000 rows;
  **Export CSV** saves them.
- **Stop** ends a slow query at once; queries also stop after 60 seconds. They
  run in a separate process, so the app stays responsive.
- **Autocomplete** suggests keywords, tables and columns as you type
  (including after an alias such as `e.`), and metric, feed, team and level
  names inside quotes. Ctrl+Space opens it.
- **Saved queries** are kept in the encrypted database. Deleting synced data
  keeps them; **Remove all keys & data** deletes them too. **Examples** has
  starter queries.

Start with these views; the raw tables (`points`, `metrics`, `engineers`…) are
also there.

| View                   | One row per                 | Columns                                                                                                        |
| ---------------------- | --------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `v_metric_values`      | engineer × metric × week    | week, email, engineer, team, level, role_type, feed, metric, category, value, metric_key                       |
| `v_team_metric_values` | team × metric × week (DORA) | week, team, feed, metric, category, value, metric_key                                                          |
| `v_engineers`          | engineer                    | email, name, team, team_group, level, role_type, employment_type, job_title, department, hire_date, promotions |
| `v_promotions`         | promotion                   | email, engineer, date, from_title, to_title                                                                    |
| `v_job_history`        | job change                  | email, engineer, date, job_title, department, division, location                                               |

`week` is the Monday the week starts, as `YYYY-MM-DD`, so `week >= date('now',
'-90 days')` works for date ranges.

## No salary data

The app doesn't pull salary, pay rates, bonuses or any other compensation from
BambooHR:

- It never requests BambooHR's Compensation table. The BambooHR client only
  allows the Job Information table.
- Pay fields (names like pay rate, salary, bonus, commission, equity, OTE) are
  never requested, even if one is entered as the level, role type or employment
  type field; Settings refuses to save one, and "Test & load fields" doesn't
  suggest them.
- Salary data stored by earlier versions is deleted the first time this version
  opens the database, and the file is rewritten so no copy is left behind.

## How AI segments work

The AI Impact view needs **one AI usage metric** from DX. Examples: AI tool
active days per week, % of AI-assisted code, or Copilot / Cursor / Claude Code
sessions. Any feed column named after an AI tool (`ai_…`, `copilot_…`,
`cursor_…`, `claude_…`) is put in the **AI** category automatically.

- **Using AI** means the AI metric is above a threshold (default: anything
  above 0). Engineers with no AI data count as non-users by default, because DX
  AI feeds usually list only active users. You can turn that off.
- **Performance** averages the metrics you pick. Use at least one
  **velocity** metric (e.g. PRs merged, higher is better) and one **accuracy**
  metric (e.g. change failure rate, lower is better). That way fast but
  error-prone AI use lands in "not yet effective". Defaults are picked from
  your metric names. You can adjust them under **Adjust method**.
- Choose one of two scoring modes:
  - **Percentile vs. peers** (default): each engineer is ranked against
    others **at the same level**, so seniors aren't compared with juniors. The
    split is the median.
  - **Change over the time window**: the % change from the first half of
    the window to the second, so the split is no change. This shows who
    actually got _faster_ after adopting AI. Use a 90-day or longer window and
    a datafeed with a period column.
- Global filters (team, level, role, employment type, time window) apply, so
  you can compare segments within one team or one level.

This shows correlation, not causation, so use it to start conversations
about coaching and enablement, not as a verdict on any one person.

## How DORA works

DORA metrics describe teams and their delivery pipeline, not individuals.
The best source is a DX datafeed with **one row per team** (in Settings,
set the feed's **Rows are** to _One per team_). It needs:

- a team column holding the DX team name or id (any column with "team" in
  its name is detected automatically)
- any of: deployments, lead time, change failure rate, time to restore
  (columns with those names are mapped and put in the **DORA** category
  automatically)
- ideally a period column (e.g. `week`) so trends build up

You can also map per-engineer metrics. They're rolled up by team:
deployments are added up, and the other keys use the team's typical value.
Units (per day/week/month, minutes/hours/days, % or 0–1 ratio) are guessed
from the column names and can be changed under **Adjust mapping**.

Levels follow the DORA State of DevOps benchmarks:

| Key                   | Elite         | High           | Medium          | Low               |
| --------------------- | ------------- | -------------- | --------------- | ----------------- |
| Deployment frequency  | daily or more | weekly or more | monthly or more | less than monthly |
| Lead time for changes | under a day   | under a week   | under a month   | a month or more   |
| Change failure rate   | 5% or less    | 10% or less    | 15% or less     | over 15%          |
| Recovery time         | under an hour | under a day    | under a week    | a week or more    |

A team's overall level is the middle of its four levels, rounding toward the
weaker one. The team and team-group filters apply to the DORA view. The level,
role and employment filters don't.

## 1. Get your keys

You'll enter these in the app's **Settings** screen. Nothing goes in this repo.

**DX API token.** In DX, go to Settings → Web API and create a token. It
needs to read teams (`snapshots:read`) and queries.

**DX datafeed tokens, one per query.** The three queries the app needs, with setup
steps, are in [`dx-queries/`](dx-queries/README.md): engineer delivery, engineer AI
usage, and team DORA. Save each one in DX Data Studio, copy its datafeed token from the
query's Share menu, and add it in **Settings → + Add feed**. Datafeeds return at most
1,000 rows, and the app warns you when a feed hits that limit.

**BambooHR API key and subdomain.** In BambooHR, click your avatar → API
Keys → Add New Key. The key has the same access you do, so it needs
permission to read the Job Information table. It doesn't need (and the app
never reads) compensation. Your
subdomain is the `acme` in `https://acme.bamboohr.com`. You can also paste
the whole URL. Click **Test & load fields** to check the key and get
suggestions for the level and role-type fields.

## 2. Install the app (Mac)

In Terminal, go to the folder you want the app in, then run the install command. For
example, for your Desktop:

```bash
cd ~/Desktop
curl -fsSL https://raw.githubusercontent.com/sendur/dxproductivity/main/scripts/install-mac.sh | bash
```

This downloads the latest release for your Mac (Apple Silicon or Intel) into that folder
as **DX Productivity**, then opens it. No admin rights are needed. Running it again in
the same folder replaces that copy.

**Updates:** new versions are built on a Mac and published as [GitHub
Releases](https://github.com/sendur/dxproductivity/releases) with `npm run release`
(see [Publish a release](#publish-a-release)). The app checks for one on launch and
every 4 hours, and shows a banner. Click
**Install & restart** to update. You can also use **Check for updates** in the
sidebar.

The app isn't signed with an Apple Developer ID, so it isn't notarized and macOS
blocks a copy downloaded through a browser. The install script avoids that.
If you install from the `.dmg` on the Releases page instead, open it once with
right-click → **Open** (on macOS 15 and later: System Settings → Privacy & Security →
**Open Anyway**). Updates install without any prompt.

Your settings, keys and data live outside the app (see
[Where data is stored](#where-data-is-stored)), so updates and reinstalls keep them.

## Run from source

```bash
npm install
npm run dev
```

Open **Settings**, enter the keys above and click **Save settings**. The
first sync starts a few seconds later.

- **Sync schedule** (Settings → DX): every hour, 6 hours, day or week. The top
  bar shows when the next sync is due. A sync that was missed while the app was
  closed runs at launch and fetches every week since the last one. A failed
  sync is retried after 15 minutes.
- **Sync now** (top bar): fetches this week and last week from DX and re-pulls
  BambooHR job history. Scheduled syncs re-pull job history at most every 12
  hours.
- **Full reload** (Settings → Data): pick a range and the app re-fetches every
  week in it from DX, one week per request, replacing what's stored for those
  weeks, and re-pulls all of BambooHR. Weeks older than the range are kept. Use
  it to load history the first time or after changing a DX query.

## Publish a release

Releases are built and uploaded from your Mac, not by GitHub Actions. You need
Node 22+ and the GitHub CLI signed in (`brew install gh && gh auth login`). Then, on
an up-to-date `main` with no uncommitted changes:

```bash
npm run release              # build, check, then ask before uploading
npm run release -- --dry-run # build and check only; upload nothing
```

The script will:

1. Refuse to run unless `main` is clean and matches GitHub, so only committed code
   ships.
2. Choose the next version (latest release + 1), install exact dependencies
   (`npm ci`), and run typecheck, lint and tests.
3. Build the app for Apple Silicon and Intel.
4. Verify the signature and security fuses, and run the app's self-test.
5. Run the **package check** on the build folder, then on the exact `.zip` and `.dmg`
   files it's about to upload (see below).
6. Ask before uploading, then publish the release on GitHub.

### What's in the app, and the package check

The app is built from an allowlist (`electron-builder.yml`): the compiled code in
`out/`, the icon, `package.json`, and the production libraries. Nothing else in the
project folder can be packaged. API keys, settings and synced data never live in the
project: they're in your user-data folder (see
[Where data is stored](#where-data-is-stored)).

`scripts/check-package.mjs` opens the built app's archive and fails if it finds:

- any file outside the allowlist
- data or secret files (databases, `secrets.json`, `db-key.json`, `settings.json`,
  `.env`, `.csv`, private keys and similar)
- anything that looks like a key or token (GitHub, AWS, Slack, Anthropic/OpenAI,
  private keys, hard-coded `Bearer`/`Basic` credentials, this repo's test
  credentials)
- email addresses in the app's code other than the sample data's `@example.com`

CI runs the same check on every push. Run it yourself any time with
`npm run build && npx electron-builder --mac --dir && npm run check:package`.

## Development

```bash
npm test          # unit tests for parsing, joins, AI segments, DORA, URLs and updater
npm run typecheck
npm run lint
```

## Project structure

```
src/
  main/              Electron main process
    sync.ts            Sync orchestration + continuous scheduler
    dxApi.ts           DX Web API client (teams, datafeeds)
    bambooApi.ts       BambooHR client (employee report, jobInfo table; never pay data)
    transform.ts       Pure parsing: datafeed rows → metrics, levels, role types, promotions
    secureStore.ts     Keychain-encrypted storage for API keys and the database key
    database.ts        Encrypted SQLite schema and queries (SQLCipher)
    dataStore.ts       Opens the database, migrates old JSON files, loads data by window
    settingsStore.ts   Non-secret settings
    sampleData.ts      Fake org for "Explore with sample data"
    sqlRunner.ts       SQL view: in-memory copy, views, query guard
    sqlService.ts      Runs SQL-view queries in a separate process (sqlWorker.ts)
    ipcHandlers.ts     IPC surface exposed to the renderer
  preload/           contextBridge bridge (window.api)
  renderer/          React UI (Explore, AI Impact, DORA, Scorecard, Engineers, SQL, Settings)
    src/utils/aiSegments.ts  AI usage × performance classification
    src/utils/dora.ts        DORA mapping, units, levels and team/org rollups
  shared/            Types and defaults shared by main and renderer
test/                Vitest unit tests
```

## Security notes

- The DX token, feed tokens and BambooHR key are encrypted with Electron's
  `safeStorage` (macOS Keychain / Windows DPAPI / libsecret). They're stored
  in the app's user-data folder and never sent to the UI process.
- All synced data (metrics, teams, engineers, job history) is in an
  encrypted database. See
  [Where data is stored](#where-data-is-stored).
- If the OS provides no keychain encryption (some headless Linux setups), the
  keys, including the database key, are stored base64-encoded instead. Treat
  that environment as less secure.
- The app talks only to `api.getdx.com` (or the base URL you set) and
  `api.bamboohr.com`.
- **Settings → Remove all keys & data** wipes everything from the computer.
- The DX token is only ever sent to `https` hosts on `getdx.com`/`getdx.net`, and API
  requests that carry a key never follow redirects.
- The app window is sandboxed with no Node.js access. It can't navigate away from the
  app, and links open in your browser only if they're `https`.
- Electron fuses are set so other programs can't run code inside the app
  (`ELECTRON_RUN_AS_NODE`, `NODE_OPTIONS` and `--inspect` are disabled, and the app
  verifies its own code archive). CI fails the release if any fuse isn't set.
- Updates are only downloaded from this repository's GitHub Releases. Because the app
  isn't signed with an Apple Developer ID, anyone who can push to `main` can ship an
  update. Protect `main` in GitHub (Settings → Branches → require pull request
  reviews) so no one can push to it directly.
- CSV exports neutralize text that would otherwise run as a spreadsheet formula.
