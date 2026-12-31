# Build, run and deploy

Stand 31.12.2026. The app is a Node/Express server (`server.mjs`) that runs the Apps Script sources (`webapp/server/*.gs`) in an emulator (`gas_runtime.mjs`) against Firestore. It is hosted as a Google AI Studio app (`metadata.json`, `firebase-applet-config.json`). clasp, the Apps Script project and its CI deploy were removed on 2026-12-31. Steps marked **[USER]** need the owner's Google login.

## Checks
- Root: `npm run lint` (node --check of the server modules) and `node --test tests/*.mjs`.
- Webapp: `cd webapp && npm run check` (typecheck, eslint, all tests incl. bundle and build).

## Build
`npm run build` runs `node webapp/build.mjs` and the client bundle (`npm run build:client` -> `public/workspace_client.js`).
`webapp/build.mjs` writes `webapp/dist/`: every `server/*.gs`, every `server/*_core.js` (as a `*Core.gs` global, e.g. `ApiCore.gs`), the rules bundle, `report_data.gs`, `Index.html` and the client `js/*.html` files. It deletes every `dist/` file it did not produce, because the runtime loads every `dist/*.gs`. `build.mjs` is the list of record.
`BUILD_ID` (12 hex chars, SHA-256 over all dist files) replaces `__BUILD_ID__` in server and client files after `RULES_HASH` is computed; `RULES_HASH` never changes because of it.

## Run locally
`npm run dev` (client bundle + server) or `npm start`; port from `PORT`. The Firestore database id is pinned in `firestore-database.json` (see the pitfall on tool-managed config files in `handoff.md`).

## Deploy **[USER]**
Publish the current state from Google AI Studio. After the deploy, open the app once: the bootstrap result shows the server `buildId`, and the startup hooks (`/api/db/startup-hooks`) catch up the week plan, log retention and pending jobs.

## Offline-queue smoke test **[USER, phone]**
Log a real set while offline (airplane mode), check that the status badge shows the pending count, go back online and confirm the set is saved exactly once (OpsDedup prevents duplicates). Build-mismatch banner: deploy a new version and keep the old tab open until its next bootstrap; the banner "Der Server hat eine neuere Version" appears, and "Neu laden" refuses while operations are queued.
