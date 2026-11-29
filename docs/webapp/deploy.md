# Deploy and airplane-mode test (MIG-30)

Steps marked **[USER]** can only be done by the owner (Google login, phone). Nothing here needs a secret in the repo.

## Build
`cd webapp && npm run check` (typecheck, lint, tests, bundle), then `node build.mjs` writes `webapp/dist/`:
`rules.gs`, `ApiCore.gs`, `Api.gs`, `Config.gs`, `Crosscheck.gs`, `Index.html`, `js/rules.html`, `js/queue.html`, `appsscript.json`.
`BUILD_ID` (12 hex chars, SHA-256 over all dist files) replaces `__BUILD_ID__` in server and client files after `RULES_HASH` is computed; `RULES_HASH` never changes because of it.

## One-time setup
1. **[USER]** Enable the Apps Script API (https://script.google.com/home/usersettings), then `npx @google/clasp login`. **Project setting (23.11.2026): the clasp login is the Google account of user Christian (c.lassmann — the same account as `OWNER_EMAIL` and the Sheet owner).** The credentials live only locally in `~/.clasprc.json` — never commit them; every environment uses Christian's login, a different account would fail the owner check (D2) and Sheet access.
2. **[USER]** The Apps Script project of the rules bundle already exists. In `webapp/` create `.clasp.json` (git-ignored) with `{"scriptId":"<id>","rootDir":"dist"}` (or `npx @google/clasp clone <id> --rootDir dist`). Only `dist/` is uploaded; `.claspignore` just guards against stray `*.md`/`*.map` files.
3. **[USER]** Script properties (project settings): `OWNER_EMAIL` (your Google account, D2 owner check in `guard()`; set it BEFORE first use: without it every call is refused with FORBIDDEN, fail closed) and `TEST_SS_ID` (id of the test spreadsheet). Never commit them. Additionally `HEALTH_SYNC_SECRET` (random string, e.g. `openssl rand -hex 32`) for the Health Connect sync endpoint `doPost` in `Api_health.gs` used by the Android app in `android/` (Bearer/body secret instead of the owner session; fail closed when unset). Never commit it.
4. **[USER]** `npx @google/clasp push -f`, open the editor once, run `api_bootstrap(null, null)` (or open the deployed web app once) and grant the scopes (Sheets, userinfo.email). The bootstrap result shows the server `buildId`.

## Web app settings (`appsscript.json`)
`executeAs: USER_ACCESSING`, `access: MYSELF`. Reason: the owner check in 05 section 0 / D2 compares `Session.getActiveUser().getEmail()` with `OWNER_EMAIL`; with `USER_DEPLOYING` the email can be empty and every caller would run with the owner's rights. With `USER_ACCESSING` the identity is the real visitor and only the owner can open the app at all. The Sheet must then be owned by or shared with that same account.

**Exception — Health Connect sync (Android app, `android/`):** the phone cannot present the owner session, so for the `doPost` endpoint (`Api_health.gs`) the web app deployment must be `access: ANYONE` (a separate deployment also works). The only gate is then the `HEALTH_SYNC_SECRET` script property, checked constant-time in `ApiHealth_guard_`; `doGet` (the browser app) stays owner-only via `guard()`. Apps Script does not expose request headers to `doPost`, so the app sends the secret as JSON body field `secret` (plus `Authorization: Bearer` for intermediaries).

## Each release
1. `npm run check`, `node build.mjs`, `npx @google/clasp push -f`.
2. **[USER]** `npx @google/clasp create-deployment -i <deploymentId> --description "<BUILD_ID>"` (older clasp: `deploy -i`) so the `/exec` URL stays the same.
3. Prune old versions (limit 200): `npx @google/clasp list-versions`, delete via the editor (Deploy > Manage deployments / Project history) when above ~150.

## Airplane-mode acceptance test (MIG-30) **[USER, Pixel]**
Dev panel: open the `/exec` URL, tap "Dev-Panel" at the bottom (or `?page=dev` if `doGet` passes `page`).
1. Open the app online once (bootstrap cached), switch on airplane mode.
2. Tap "Alle 20 Testsätze": status line shows "Offline-Warteschlange: 20 offen". Close and reopen the tab: still 20 open.
3. Switch airplane mode off. Within ~30 s the queue drops to 0 (or tap "Jetzt senden"). Check the `Sets` tab of the test sheet: 20 rows `DEV-<date>`, set numbers once each; `OpsDedup` has 20 rows.
4. Tap "Gleiche Op-IDs erneut senden (Replay)": the queue returns to 0 and the sheet gains no rows.
5. Build mismatch: deploy a new version (any change), keep the old tab open until its next bootstrap (the server reports `serverBuildId` there; batchWrite does not): the banner "Der Server hat eine neuere Version" appears; "Neu laden" refuses while operations are queued.
Write results into the P3 status, not here.
