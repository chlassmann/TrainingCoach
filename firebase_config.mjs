// Single source of truth for the Firebase/Firestore config, shared by server (firestore_store.mjs) and browser (workspace_client.mjs).
// Known pitfall: an AI Studio OAuth setup rewrites firebase-applet-config.json and can drop `firestoreDatabaseId`. The database id is
// therefore pinned in a second file (firestore-database.json) that no setup flow touches. Both sources are merged here; a missing or
// conflicting id fails closed instead of silently falling back to the '(default)' database.
// Pure module (no node: imports) so esbuild can bundle it for the browser.

export const PIN_FILE = 'firestore-database.json';

/** @param {any} v @returns {string} */
function cleanId(v) {
  const s = String(v == null ? '' : v).trim();
  return s === '(default)' ? '' : s;
}

/**
 * @param {Record<string, any>|null|undefined} applet parsed firebase-applet-config.json
 * @param {Record<string, any>|null|undefined} pin parsed firestore-database.json
 * @returns {Record<string, any> & {firestoreDatabaseId: string}}
 */
export function resolveFirebaseConfig(applet, pin) {
  const a = applet && typeof applet === 'object' ? applet : {};
  const fromApplet = cleanId(a.firestoreDatabaseId);
  const fromPin = cleanId(pin && pin.firestoreDatabaseId);
  if (fromApplet && fromPin && fromApplet !== fromPin) {
    throw new Error(
      `firestoreDatabaseId unterschiedlich: firebase-applet-config.json="${fromApplet}", ${PIN_FILE}="${fromPin}". ` +
        'Bitte beide Dateien auf dieselbe Datenbank setzen.'
    );
  }
  const id = fromPin || fromApplet;
  if (!id) {
    throw new Error(
      `firestoreDatabaseId fehlt (weder in firebase-applet-config.json noch in ${PIN_FILE}). ` +
        'Ein OAuth-Setup hat die Datei vermutlich überschrieben; ID in ' + PIN_FILE + ' eintragen.'
    );
  }
  if (!a.projectId) throw new Error('firebase-applet-config.json: projectId fehlt.');
  if (pin && pin.projectId && String(pin.projectId) !== String(a.projectId)) {
    throw new Error(`projectId unterschiedlich: firebase-applet-config.json="${a.projectId}", ${PIN_FILE}="${pin.projectId}".`);
  }
  return { ...a, firestoreDatabaseId: id };
}
