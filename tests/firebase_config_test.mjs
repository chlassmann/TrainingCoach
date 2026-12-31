// Regression: an OAuth setup that rewrites firebase-applet-config.json can drop firestoreDatabaseId.
// The server then silently used '(default)' and the client called getFirestore(app, undefined): wrong database, no error.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadFirebaseConfig } from '../firestore_store.mjs';
import { resolveFirebaseConfig, PIN_FILE } from '../firebase_config.mjs';

const DB = 'ai-studio-trainingcoach-test';
const BASE = { projectId: 'p1', apiKey: 'k', appId: 'a' };

function tmpRoot(applet, pin) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-fbcfg-'));
  if (applet) fs.writeFileSync(path.join(dir, 'firebase-applet-config.json'), JSON.stringify(applet));
  if (pin) fs.writeFileSync(path.join(dir, PIN_FILE), JSON.stringify(pin));
  return dir;
}

test('applet config without firestoreDatabaseId falls back to the pinned file, never to (default)', () => {
  const cfg = loadFirebaseConfig(tmpRoot(BASE, { firestoreDatabaseId: DB }));
  assert.equal(cfg.firestoreDatabaseId, DB);
  assert.equal(cfg.projectId, 'p1');
});

test('both sources missing -> fail closed with a clear message', () => {
  assert.throws(() => loadFirebaseConfig(tmpRoot(BASE, null)), /firestoreDatabaseId/);
  assert.throws(() => resolveFirebaseConfig(BASE, {}), /firestoreDatabaseId/);
});

test('both sources set but different -> fail closed (never write into the wrong database)', () => {
  assert.throws(() => resolveFirebaseConfig({ ...BASE, firestoreDatabaseId: 'other' }, { firestoreDatabaseId: DB }), /unterschiedlich/);
});

test('applet config alone (pin missing) still works', () => {
  assert.equal(resolveFirebaseConfig({ ...BASE, firestoreDatabaseId: DB }, null).firestoreDatabaseId, DB);
});

test('(default) or blank is not accepted as a pinned id', () => {
  assert.throws(() => resolveFirebaseConfig(BASE, { firestoreDatabaseId: '  ' }), /firestoreDatabaseId/);
  assert.throws(() => resolveFirebaseConfig(BASE, { firestoreDatabaseId: '(default)' }), /firestoreDatabaseId/);
});

test('repo: the pin file exists and matches the applet config when the latter carries the id', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const pin = JSON.parse(fs.readFileSync(path.join(root, PIN_FILE), 'utf8'));
  const applet = JSON.parse(fs.readFileSync(path.join(root, 'firebase-applet-config.json'), 'utf8'));
  assert.ok(pin.firestoreDatabaseId);
  if (applet.firestoreDatabaseId) assert.equal(applet.firestoreDatabaseId, pin.firestoreDatabaseId);
});
