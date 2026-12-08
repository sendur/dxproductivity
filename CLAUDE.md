# DX Productivity: notes for Claude

Read this first, then `README.md` (features, data model, SQL view, release steps) and
`dx-queries/README.md` (the DX Data Studio queries).

## What this is

A macOS Electron app (also builds on Linux/Windows) for an engineering leader. It:

- pulls engineering productivity metrics from **DX** (Web API `queries.datafeed`, one
  week per request via the `$weeks_ago` template variable) on a schedule (hourly up
  to weekly), with **Full reload** of up to 3 years;
- pulls **levels, role/employment type, job history and promotions** from **BambooHR**
  (promotions = job-title changes in the `jobInfo` table);
- slices metrics by engineer, team (from DX), level (BambooHR) and type, and has
  Explore, AI Impact (2×2), DORA, Scorecard, Engineers and SQL views.

Stack: Electron 45, electron-vite, React 19, TypeScript, vitest, electron-builder,
`better-sqlite3-multiple-ciphers` (SQLCipher), CodeMirror 6 for the SQL editor.

## The owner's standing rules (do not break these)

- **No salary or pay data, ever.** The app must not request BambooHR's Compensation
  table or any pay field (pay rate, salary, bonus, commission, equity, OTE…). The
  BambooHR client allow-lists only `jobInfo` (`src/main/bambooApi.ts`), pay fields are
  refused in Settings and skipped in sync (`isPayField` in `src/main/transform.ts`),
  and database v2 deletes any salary stored by old versions (`src/main/database.ts`).
  Don't add salary back to any view, export, sample data or the SQL view.
- **API keys are entered in the app's Settings only**, stored encrypted with
  `safeStorage` (Keychain). Never ask for keys in chat or put them in files.
- **All synced data stays local and encrypted** (SQLCipher database; key in the
  Keychain). History is kept indefinitely.
- **Build locally, then upload to GitHub.** Releases are built on the Mac with
  `npm run release`, which checks the package for keys, tokens, user data and
  unexpected files before uploading. Always triple-check no keys or data are in a build.
- **Work locally; push only when the owner says so.** Commit locally as you go.
- Use `npm ci` (not `npm install`) so `package-lock.json` isn't rewritten, unless you
  are deliberately changing dependencies.

## Commands

```
npm ci                 # install exactly what package-lock.json lists
npm run dev            # run the app with hot reload
npm run typecheck      # node + web tsconfig
npm run lint
npm test               # vitest (121 tests)
npm run build          # typecheck + electron-vite build into out/
npm run release -- --dry-run   # Mac: build, self-test, package check, no upload
npm run release        # Mac: same, then upload to GitHub Releases with gh
```

Before committing: `npm run typecheck && npm run lint && npm test`.
CI (`.github/workflows/ci.yml`, Ubuntu) runs typecheck, lint, test, a Linux build and
`npm run check:package`.

`dist/<app> --self-test` (used by the release script) checks that the packaged app
can create and reopen the encrypted database and that the SQL view's query process
starts, reads, refuses writes and never shows salaries.

## Where things are

```
src/main/
  sync.ts          scheduler (timestamp-based, catch-up after sleep), DX + BambooHR sync
  schedule.ts      nextSyncTime / weeksToFetch (pure, tested)
  transform.ts     datafeed parsing, period-column detection, levels, role types,
                   promotions, isPayField
  database.ts      SQLCipher schema (v2), Store, saved SQL queries, salary purge
  dataStore.ts     opens the DB, legacy JSON migration
  sqlRunner.ts     SQL view: in-memory copy of the data (allow-listed engineer
                   fields), v_* views, read-only guard
  sqlService.ts    runs queries in an Electron utility process (sqlWorker.ts),
                   60 s limit, Stop kills the process
  bambooApi.ts, dxApi.ts, http.ts, urls.ts (URL allow-lists), updater.ts
  selfTest.ts      --self-test
src/renderer/src/components/   one file per view (SqlView/SqlEditor for SQL)
src/shared/        types, defaults (sync intervals, role rules), sql.ts (splitter)
dx-queries/        the three DX Data Studio SQL queries the feeds use
scripts/           release-mac.sh, check-package.mjs, install-mac.sh
test/              vitest unit tests
```

## Current state (handoff from the cloud session, Dec 2026)

Everything below is committed and on `main` (last commit `75c1869`):

- Weekly (or hourly/6-hourly/daily) sync schedule; Full reload from DX and BambooHR.
- Fix: a blank Period column is auto-detected as `week`; previously each feed stored
  only one week. After updating, the owner should run **Settings → Data → Full
  reload → Last 3 years** once so Explore's trend has every week.
- SQL view with autocomplete (tables, columns, aliases, metric/team/level names in
  quotes), saved queries, examples, CSV export, Stop.
- Salary removed everywhere (see rules above).

## Open items

1. **Electron binary missing on the owner's Mac.** `npm run dev` fails with
   `Error: Electron uninstall`: the Electron download during install was skipped or
   blocked (likely a corporate network/certificate). Next step: run
   `node node_modules/electron/install.js` and read its error. Likely fixes:
   `npm config get ignore-scripts` → set to `false` and `npm ci`; or
   `NODE_EXTRA_CA_CERTS=<company root cert>`; or `ELECTRON_MIRROR=<internal mirror>`.
   Check with `ls node_modules/electron/dist` (should list `Electron.app`).
2. **Downloaded app showed no window** on the owner's Mac (earlier report, not yet
   diagnosed). Once `npm run dev` works, see whether the dev app opens; if the
   installed app still doesn't, run it from Terminal
   (`"<path>/DX Productivity.app/Contents/MacOS/DX Productivity"`) and read the output.
3. **First release from the Mac:** run `npm run release -- --dry-run` and fix anything
   Mac-specific before the first real `npm run release`.
4. The DX queries have been checked against a PostgreSQL copy of DX's schema, not yet
   against the live DX account. Verify the three feeds with **Test feed** in Settings.
5. Minor: `safeStorage.isEncryptionAvailable` deprecation warning; GitHub Actions in CI
   are pinned to versions that run on Node 20 and should be bumped.
