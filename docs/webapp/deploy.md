# Deploy and airplane-mode test (MIG-30)

Steps marked **[USER]** can only be done by the owner (Google login, phone). Nothing here needs a secret in the repo.

## Build
`cd webapp && npm run check` (typecheck, lint, tests, bundle), then `node build.mjs` writes `webapp/dist/`: every `server/*.gs`, every `server/*_core.js` (shipped as a `*Core.gs` global, e.g. `ApiCore.gs`, `Api_opsCore.gs`), the rules bundle, `Index.html`, the client `js/*.html` files and `appsscript.json`. `build.mjs` is the list of record.
`BUILD_ID` (12 hex chars, SHA-256 over all dist files) replaces `__BUILD_ID__` in server and client files after `RULES_HASH` is computed; `RULES_HASH` never changes because of it.

## One-time setup
1. **[USER]** Enable the Apps Script API (https://script.google.com/home/usersettings), then `npx @google/clasp login`. **Project setting (23.11.2026): the clasp login is the Google account of user Christian (c.lassmann — the same account as `OWNER_EMAIL` and the Sheet owner).** The credentials live only locally in `~/.clasprc.json` — never commit them; every environment uses Christian's login, a different account would fail the owner check (D2) and Sheet access.
2. **[USER]** The Apps Script project of the rules bundle already exists. In `webapp/` create `.clasp.json` (git-ignored) with `{"scriptId":"<id>","rootDir":"dist"}` (or `npx @google/clasp clone <id> --rootDir dist`). Only `dist/` is uploaded; `.claspignore` just guards against stray `*.md`/`*.map` files.
3. **[USER]** Script properties (project settings): `OWNER_EMAIL` (your Google account, D2 owner check in `guard()`; set it BEFORE first use: without it every call is refused with FORBIDDEN, fail closed) and `TEST_SS_ID` (id of the test spreadsheet). Never commit them.
4. **[USER]** `npx @google/clasp push -f`, open the editor once, run `api_bootstrap(null, null)` (or open the deployed web app once) and grant the scopes (Sheets, userinfo.email). The bootstrap result shows the server `buildId`.

## Web app settings (`appsscript.json`)
`executeAs: USER_ACCESSING`, `access: MYSELF`. Reason: the owner check in 05 section 0 / D2 compares `Session.getActiveUser().getEmail()` with `OWNER_EMAIL`; with `USER_DEPLOYING` the email can be empty and every caller would run with the owner's rights. With `USER_ACCESSING` the identity is the real visitor and only the owner can open the app at all. The Sheet must then be owned by or shared with that same account.

## Each release
1. `npm run check`, `node build.mjs`. The CI workflow (`.github/workflows/clasp-push.yml`) does this and then pushes on every push to `main` under `webapp/**`; manually: `npx @google/clasp push -f`.
2. **[USER, one-time]** Under Settings > Secrets and variables > Actions > Variables set the repository variable `CLASP_DEPLOYMENT_ID` to the id of the existing web-app deployment. The workflow checks it as its first step, before `clasp push`: without the variable nothing is pushed and no second deployment is created.
3. CI updates that deployment after every successful push to `main`: `clasp deploy --deploymentId` creates a new immutable version and assigns it to the existing deployment, so the `/exec` URL stays the same. Manual fallback: **[USER]** `npx @google/clasp deploy -i <deploymentId> --description "<BUILD_ID>"`.
4. Prune old versions (limit 200): `npx @google/clasp list-versions`, delete via the editor (Deploy > Manage deployments / Project history) when above ~150.

## Airplane-mode acceptance test (MIG-30) **[USER, Pixel]**
The dev panel (`?page=dev`, Testsätze, Replay button) was removed from the production build in WP8 (22dcf56).
The MIG-30 gate already PASSED on 10.11.2026 (see handoff.md). For a manual offline-queue smoke test
without the dev panel: log a real set while offline (airplane mode), verify the status badge shows the
pending count, go back online and confirm the set arrives in the `Sets` tab exactly once (OpsDedup
prevents duplicates). Build-mismatch banner: deploy a new version, keep the old tab open until its next
bootstrap — the banner "Der Server hat eine neuere Version" appears; "Neu laden" refuses while operations
are queued.
