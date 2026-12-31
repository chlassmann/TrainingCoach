# Handoff an Gemini: Firestore-Einstellungen für den Trainingscoach (31.12.2026)

Diesen Text komplett an Gemini geben (Firebase Console / Google Cloud Console mit Zugriff auf das Projekt).

---

## Auftrag

Du richtest in Firestore drei Dinge ein, prüfst sie und meldest das Ergebnis zurück. **Keine Daten ändern oder löschen**, nur Rules, Indizes und Überwachung.

- **Projekt:** `gen-lang-client-0415943841`
- **Datenbank:** `ai-studio-trainingcoach-fa55c9a9-f218-4c91-b591-da0545941452` (benannte Datenbank, **nicht** `(default)`; alles unten gilt nur für diese Datenbank)
- **Edition:** Firestore Native mode. Ob es Standard- oder Enterprise-Edition ist, ist UNVERIFIED: bitte zuerst prüfen und melden. Single-Field-Index-Ausnahmen (Schritt 2b) gibt es laut Doku nur in der Standard-Edition.

## Hintergrund (kurz)

Die App (Node-Server, spricht Firestore per REST mit dem Firebase-ID-Token des Nutzers an) hatte zehntausende Reads in kurzer Zeit. Grund: Der Server las alle 120 s den ganzen Datenbestand neu. Der neue Code (bereits gemergt) fragt stattdessen alle 15 s nur „welche Tabellen haben sich seit X geändert?“ ab. Diese Abfrage braucht einen Composite-Index. Ohne ihn fällt der Server auf das alte, teure Verhalten zurück. Die neuen Rules sparen zusätzlich einen bezahlten Read pro Lese-, Änderungs- und Lösch-Zugriff.

Datenmodell:
- `users/{uid}`: Workspace-Dokument
- `users/{uid}/tables/{tableId}`: Tabellen-Meta mit `ownerId`, `tableName`, `headers`, `rowCount`, `chunkCount`, `chunkSize`, `createdAt`, `updatedAt`
- `users/{uid}/tables/{tableId}/chunks/{chunkId}`: bis zu 150 Zeilen im Array-Feld `rows`, dazu `ownerId`, `tableId`, `chunkIndex`, `createdAt`, `updatedAt`

## Schritt 1: Security Rules ersetzen

Die aktiven Rules der Datenbank vollständig durch den folgenden Text ersetzen und veröffentlichen.

Vorher bitte die aktuell aktiven Rules sichern, also den Text kopieren und mir zurückgeben (für einen Rollback).

Änderung gegenüber vorher: `parentWorkspaceOwned()` und `parentTableOwned()` (je ein `exists()` + `get()`) stehen nur noch in den `create`-Regeln, nicht mehr in `get`/`update`/`delete`.

```
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    // Pillar 0: Global default-deny safety net
    match /{document=**} {
      allow read, write: if false;
    }

    // ---- Global Hardened Primitives ----

    function isSignedIn() {
      return request.auth != null;
    }

    function isVerified() {
      return isSignedIn() && request.auth.token.email_verified == true;
    }

    function isValidId(id) {
      return id is string && id.size() >= 1 && id.size() <= 128 && id.matches('^[a-zA-Z0-9_\\-]+$');
    }

    function incoming() {
      return request.resource.data;
    }

    function existing() {
      return resource.data;
    }

    function isOwner(userId) {
      return isVerified() && request.auth.uid == userId;
    }

    // Parent lookups cost one billed read each (also on denied requests) and count toward the 20-lookups-per-batch limit.
    // They guard relational integrity on CREATE only (no orphaned tables/chunks, security_spec.md case 8); get/update/delete are
    // already owner-bound by the path (isOwner(userId)) and the stored ownerId, so they do without.
    function parentWorkspaceOwned(userId) {
      return exists(/databases/$(database)/documents/users/$(userId)) &&
        get(/databases/$(database)/documents/users/$(userId)).data.ownerId == request.auth.uid;
    }

    function parentTableOwned(userId, tableId) {
      return exists(/databases/$(database)/documents/users/$(userId)/tables/$(tableId)) &&
        get(/databases/$(database)/documents/users/$(userId)/tables/$(tableId)).data.ownerId == request.auth.uid;
    }

    // ---- Validation Blueprints (Anti-Update-Gap) ----

    function isValidUserWorkspace(data, userId) {
      return data.keys().hasAll([
          'ownerId', 'email', 'displayName', 'storageMode',
          'sourceSheetId', 'sourceSheetTitle', 'tabCount',
          'schemaVersion', 'createdAt', 'updatedAt'
        ]) &&
        data.keys().hasOnly([
          'ownerId', 'email', 'displayName', 'storageMode',
          'sourceSheetId', 'sourceSheetTitle', 'tabCount',
          'schemaVersion', 'createdAt', 'updatedAt'
        ]) &&
        isValidId(data.ownerId) &&
        data.ownerId == request.auth.uid &&
        data.ownerId == userId &&
        data.email is string && data.email.size() <= 254 &&
        data.displayName is string && data.displayName.size() <= 128 &&
        data.storageMode is string && data.storageMode.size() <= 32 &&
        data.storageMode == 'firestore' &&
        data.sourceSheetId is string && data.sourceSheetId.size() <= 128 &&
        data.sourceSheetTitle is string && data.sourceSheetTitle.size() <= 200 &&
        data.tabCount is int && data.tabCount >= 0 && data.tabCount <= 200 &&
        data.schemaVersion is int && data.schemaVersion >= 1 && data.schemaVersion <= 100 &&
        data.createdAt is timestamp &&
        data.updatedAt is timestamp;
    }

    function isValidTableMeta(data, userId) {
      return data.keys().hasAll([
          'ownerId', 'tableName', 'headers', 'rowCount',
          'chunkCount', 'chunkSize', 'createdAt', 'updatedAt'
        ]) &&
        data.keys().hasOnly([
          'ownerId', 'tableName', 'headers', 'rowCount',
          'chunkCount', 'chunkSize', 'createdAt', 'updatedAt'
        ]) &&
        isValidId(data.ownerId) &&
        data.ownerId == request.auth.uid &&
        data.ownerId == userId &&
        data.tableName is string && data.tableName.size() >= 1 && data.tableName.size() <= 128 &&
        data.headers is list && data.headers.size() <= 80 &&
        (data.headers.size() == 0 || (data.headers[0] is string && data.headers[0].size() <= 128)) &&
        data.rowCount is int && data.rowCount >= 0 && data.rowCount <= 100000 &&
        data.chunkCount is int && data.chunkCount >= 0 && data.chunkCount <= 1000 &&
        data.chunkSize is int && data.chunkSize >= 1 && data.chunkSize <= 150 &&
        data.createdAt is timestamp &&
        data.updatedAt is timestamp;
    }

    function isValidTableChunk(data, userId, tableId) {
      return data.keys().hasAll([
          'ownerId', 'tableId', 'chunkIndex', 'rows', 'createdAt', 'updatedAt'
        ]) &&
        data.keys().hasOnly([
          'ownerId', 'tableId', 'chunkIndex', 'rows', 'createdAt', 'updatedAt'
        ]) &&
        isValidId(data.ownerId) &&
        data.ownerId == request.auth.uid &&
        data.ownerId == userId &&
        isValidId(data.tableId) &&
        data.tableId == tableId &&
        data.chunkIndex is int && data.chunkIndex >= 0 && data.chunkIndex <= 1000 &&
        data.rows is list && data.rows.size() <= 150 &&
        (data.rows.size() == 0 || data.rows[0] is map) &&
        data.createdAt is timestamp &&
        data.updatedAt is timestamp;
    }

    // ---- Collection Rules ----

    // PII Isolation: /users/{userId} is strictly owner-only; list is forbidden.
    match /users/{userId} {
      allow get: if isOwner(userId) && isValidId(userId) && (resource == null || existing().ownerId == request.auth.uid);
      allow list: if false;

      allow create: if isOwner(userId) &&
        isValidId(userId) &&
        isValidUserWorkspace(incoming(), userId) &&
        incoming().createdAt == request.time &&
        incoming().updatedAt == request.time;

      allow update: if isOwner(userId) &&
        isValidId(userId) &&
        isValidUserWorkspace(incoming(), userId) &&
        incoming().ownerId == existing().ownerId &&
        incoming().createdAt == existing().createdAt &&
        incoming().updatedAt == request.time && (
          // Action: Update sync metadata after table mutations
          incoming().diff(existing()).affectedKeys().hasOnly(['tabCount', 'schemaVersion', 'updatedAt']) ||
          // Action: Record one-time Google Sheet import metadata
          incoming().diff(existing()).affectedKeys().hasOnly(['sourceSheetId', 'sourceSheetTitle', 'tabCount', 'schemaVersion', 'updatedAt']) ||
          // Action: Refresh profile info from verified Auth token
          incoming().diff(existing()).affectedKeys().hasOnly(['email', 'displayName', 'updatedAt'])
        );

      allow delete: if isOwner(userId) && isValidId(userId) && existing().ownerId == request.auth.uid;

      // Subcollection: Trainingscoach domain tables (e.g. Sets, Sessions, WeekPlan, Config)
      match /tables/{tableId} {
        allow get: if isOwner(userId) &&
          isValidId(userId) &&
          isValidId(tableId) &&
          (resource == null || existing().ownerId == request.auth.uid);

        allow list: if isOwner(userId) &&
          isValidId(userId) &&
          resource.data.ownerId == request.auth.uid;

        allow create: if isOwner(userId) &&
          isValidId(userId) &&
          isValidId(tableId) &&
          isValidTableMeta(incoming(), userId) &&
          incoming().createdAt == request.time &&
          incoming().updatedAt == request.time &&
          parentWorkspaceOwned(userId);

        allow update: if isOwner(userId) &&
          isValidId(userId) &&
          isValidId(tableId) &&
          isValidTableMeta(incoming(), userId) &&
          incoming().ownerId == existing().ownerId &&
          incoming().createdAt == existing().createdAt &&
          incoming().updatedAt == request.time &&
          incoming().diff(existing()).affectedKeys().hasOnly([
            'tableName', 'headers', 'rowCount', 'chunkCount', 'chunkSize', 'updatedAt'
          ]);

        allow delete: if isOwner(userId) &&
          isValidId(userId) &&
          isValidId(tableId) &&
          existing().ownerId == request.auth.uid;

        // Subcollection: Bounded row chunks (max 150 row maps per chunk)
        match /chunks/{chunkId} {
          allow get: if isOwner(userId) &&
            isValidId(userId) &&
            isValidId(tableId) &&
            isValidId(chunkId) &&
            (resource == null || (existing().ownerId == request.auth.uid && existing().tableId == tableId));

          allow list: if isOwner(userId) &&
            isValidId(userId) &&
            isValidId(tableId) &&
            resource.data.ownerId == request.auth.uid &&
            resource.data.tableId == tableId;

          allow create: if isOwner(userId) &&
            isValidId(userId) &&
            isValidId(tableId) &&
            isValidId(chunkId) &&
            isValidTableChunk(incoming(), userId, tableId) &&
            incoming().createdAt == request.time &&
            incoming().updatedAt == request.time &&
            parentTableOwned(userId, tableId);

          allow update: if isOwner(userId) &&
            isValidId(userId) &&
            isValidId(tableId) &&
            isValidId(chunkId) &&
            isValidTableChunk(incoming(), userId, tableId) &&
            incoming().ownerId == existing().ownerId &&
            incoming().tableId == existing().tableId &&
            incoming().chunkIndex == existing().chunkIndex &&
            incoming().createdAt == existing().createdAt &&
            incoming().updatedAt == request.time &&
            incoming().diff(existing()).affectedKeys().hasOnly(['rows', 'updatedAt']);

          allow delete: if isOwner(userId) &&
            isValidId(userId) &&
            isValidId(tableId) &&
            isValidId(chunkId) &&
            existing().ownerId == request.auth.uid &&
            existing().tableId == tableId;
        }
      }
    }
  }
}
```

Prüfen:
- Im Rules Playground ein `get` auf `/users/<uid>/tables/Sets` als angemeldeter Nutzer mit `email_verified: true` und gleicher uid. Erwartet: erlaubt.
- Dasselbe mit fremder uid. Erwartet: verweigert.

## Schritt 2: Indizes

### 2a. Composite-Index anlegen (Pflicht)

| Feld | Wert |
|---|---|
| Collection ID | `tables` |
| Query scope | Collection |
| Feld 1 | `ownerId`, Ascending |
| Feld 2 | `updatedAt`, Ascending |

Warten, bis der Status „Enabled“ ist (nicht „Building“), und den Endstatus melden.

### 2b. Single-Field-Index-Ausnahmen (empfohlen, nur Standard-Edition)

Automatische Indizierung **ausschalten** (Ascending, Descending, Array-contains) für:
- Collection group `chunks`, Feld `rows`: großes Array, wird nie abgefragt
- Collection group `tables`, Feld `headers`: wird nie abgefragt

**Nicht** ausnehmen: `ownerId`, `tableId`, `updatedAt`, `chunkIndex`, denn diese werden abgefragt.

Zum Abgleich die Definition, wie sie im Repo liegt (`firestore.indexes.json`, Format der Firebase CLI):

```json
{
  "indexes": [
    {
      "collectionGroup": "tables",
      "queryScope": "COLLECTION",
      "fields": [
        { "fieldPath": "ownerId", "order": "ASCENDING" },
        { "fieldPath": "updatedAt", "order": "ASCENDING" }
      ]
    }
  ],
  "fieldOverrides": [
    {
      "collectionGroup": "chunks",
      "fieldPath": "rows",
      "indexes": []
    },
    {
      "collectionGroup": "tables",
      "fieldPath": "headers",
      "indexes": []
    }
  ]
}
```

Falls du stattdessen deployen kannst: Im Repo liegt `firebase.json` mit dieser Datenbank-ID. `firebase deploy --only firestore --project gen-lang-client-0415943841` deployt Rules und Indizes zusammen. Ob du die CLI ausführen kannst, ist UNVERIFIED. Wenn nicht, nimm den manuellen Weg oben.

## Schritt 3: Überwachung einrichten

1. **Budget-Alarm**
   - Wo: Billing → Budgets & alerts, für das Projekt.
   - Schwellen: 50 %, 90 % und 100 %.
   - Betrag: bitte vorschlagen. Wenn keiner gesetzt ist, ein kleines Monatsbudget, z. B. 5 €.
2. **Lese-Alarm**
   - Wo: Cloud Monitoring → Alerting → neue Policy.
   - Metrik: `firestore.googleapis.com/document/read_ops_count`, gefiltert auf diese Datenbank.
   - Auswertung: Rolling window 1 h, Summe.
   - Schwelle: 20.000.
   - Benachrichtigung: an die E-Mail des Projektinhabers.

## Schritt 4: Ist-Zustand messen und melden

Nach 24 h, bzw. sofort für den bisherigen Zeitraum:
- **Usage-Reiter** der Datenbank: Reads, Writes und Deletes pro Tag der letzten 7 Tage.
- **Query Insights** (Lasttyp „Read operations“, letzte 24 h und 7 Tage): die Top-5-Abfragen mit Collection, Filtern und Anzahl Reads.
  - Erwartet nach dem Umbau: Abfragen auf `tables` mit `updatedAt >` dominieren mit wenigen Reads je Aufruf.
  - `chunks`-Abfragen sollten nur noch selten erscheinen: Serverstart, alle 30 min, bei Änderungen von einem zweiten Gerät.

## Was du zurückmelden sollst (eine Nachricht)

1. Edition der Datenbank (Standard/Enterprise).
2. Gesicherte alte Rules (Text) und Bestätigung, dass die neuen Rules veröffentlicht sind, plus das Ergebnis der zwei Playground-Tests.
3. Status des Composite-Index `tables(ownerId, updatedAt)` sowie der zwei Feld-Ausnahmen: angelegt ja/nein, Status, Grund falls nicht möglich.
4. Budget- und Lese-Alarm: angelegt ja/nein, mit gewählten Schwellen.
5. Zahlen aus Schritt 4.
6. Alles, was du abweichend gemacht oder nicht geschafft hast, mit Grund.

## Nicht tun

- Keine Dokumente lesen, ändern oder löschen, abgesehen vom Rules Playground.
- Keine TTL-Policy anlegen (die App macht die Retention selbst).
- Die Datenbank `(default)` nicht anfassen.
- Keine Rules „vereinfachen“ oder erweitern: genau den Text oben verwenden.
