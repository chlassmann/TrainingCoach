# P0 spikes (throwaway)

Minimal Apps Script project for `docs/webapp/08-migration-plan.md` MIG-01..03. Not part of the real
app; delete after the go/no-go (MIG-04, `docs/webapp/spikes.md`).

## Setup (owner only)
1. Enable the Apps Script API: https://script.google.com/home/usersettings
2. `npx @google/clasp login`
3. In this folder: `npx @google/clasp create --type standalone --title "P0-Spikes Trainingscoach" --rootDir .`
   (writes `.clasp.json`, git-ignored), then `npx @google/clasp push -f`.
4. Script editor → Project settings → Script properties: `LITELLM_BASE_URL`, `LITELLM_KEY`,
   optional `LITELLM_KEY_SMALLBUDGET` (separate virtual key with a tiny budget). Never commit them.
5. `npx @google/clasp create-deployment --description "P0"` (older clasp: `clasp deploy`).
   Web app: execute as me, access only myself (set in `appsscript.json`). Open the `/exec` URL once
   in a desktop browser and grant the scopes.
6. Redeploy for the MIG-01 version test: bump `BUILD` in `Code.js`, push, then update the **same**
   deployment (`create-deployment -i <deploymentId>` / `deploy -i <deploymentId>`).

## Pages (`/exec?page=...`)
- `mig01`: write 50 queue entries, check them later; every write and check is logged in localStorage and on the server (Script Properties), incl. origin and standalone flag.
- `mig02`: LiteLLM `/v1/models`, latency per model (server and client round trip), timeout and budget test.
- `mig03`: create a test sheet at 5x scale; button 2: bootstrap (full/reduced), 30-row write under ScriptLock (sequential and 3 in parallel), empty tick; button 3: batchGet, batchGet with payload to the phone, CacheService; buttons 4a/4b: real 1-min trigger (run 30+ min, billed time on the Executions page). Every run logs the actual sheet size first; run 0 of each series is marked `cold`.
  Delete the test sheet in Drive afterwards ("P0-Spike Trainingscoach (löschen)").

Scopes: `script.external_request`, `spreadsheets`, `script.scriptapp` (trigger test) only.
