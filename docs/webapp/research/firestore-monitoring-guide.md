# Firestore-Zugriffe überwachen: Anleitung (Stand 31.12.2026)

Für dich als Nutzer mit Console-Zugang. Ziel: sehen, woher Reads/Writes kommen, und vor/nach einer Änderung vergleichen.
Hintergrund und Maßnahmen: `firestore-optimization-2026-12-31.md`.

Projekt: `gen-lang-client-0415943841`, Datenbank: `ai-studio-trainingcoach-fa55c9a9-f218-4c91-b591-da0545941452` (nicht `(default)`).
Freikontingent pro Tag: 50.000 Reads, 20.000 Writes, 20.000 Deletes ([Quotas](https://firebase.google.com/docs/firestore/quotas)).

## 1. Einmalig: Rules und Indizes deployen

Ohne diesen Schritt greift die Änderungsprüfung nicht (der Server lädt dann wie früher alle 120 s alles neu) und Schreib-Batches bleiben bei 8.

```powershell
npm install -g firebase-tools
firebase login
firebase deploy --only firestore --project gen-lang-client-0415943841
```

`firebase.json` nennt die Datenbank-ID, deployt werden `firestore.rules` und `firestore.indexes.json`. Der Composite-Index `tables(ownerId, updatedAt)` braucht nach dem Deploy einige Minuten („Building“ → „Enabled“), zu sehen unter Firebase Console → Firestore → Indexes.

## 2. Server-eigener Zähler (genaueste Quelle für diese App)

```powershell
$env:FS_USAGE_LOG='1'; node server.mjs
```

- Jede Firestore-Anfrage erscheint als `[fs-usage] <Art> reads=… writes=… | total …`, jeder Voll-Ladevorgang als `[fs-usage] full hydrate: reads=…`.
- Summen seit Serverstart, nach Art gruppiert: `GET /api/db/usage` (braucht wie jede API-Route ein gültiges Firebase-ID-Token im `Authorization`-Header). Ohne Token ist das Server-Log der einfachere Weg.
- Was der Zähler nicht sieht: Reads, die die Security Rules selbst auslösen (`get()`/`exists()`, nach dem neuen Deploy nur noch beim Anlegen).

**Vorher/nachher-Messung:** Server mit `FS_USAGE_LOG=1` starten, anmelden, App 10 Minuten offen lassen (einmal „Heute“, „Woche“, „Körper“ anklicken, sonst nichts), dann die `total reads` im Log notieren. Erwartung nach dem Deploy: ein Voll-Ladevorgang beim Start, danach etwa 4 Reads pro Minute (Änderungsprüfung alle 15 s), alle 30 min ein Sicherheits-Voll-Ladevorgang.

## 3. Usage-Dashboard (Firebase Console)

Firebase Console → Firestore → Reiter **Usage**: Reads/Writes/Deletes pro Tag bzw. Stunde.
Achtung: Abfragen ohne Treffer (je 1 Read) und Index-Reads von Aggregationen werden berechnet, erscheinen dort aber nicht ([Billing-Report](https://cloud.google.com/firestore/docs/billing-questions)). Die Rechnung kann also höher sein als das Dashboard.

## 4. Query Insights (Google Cloud Console)

Google Cloud Console → Firestore → Datenbank auswählen → **Query insights** ([Doku](https://cloud.google.com/firestore/docs/query-insights)).

- Lasttyp auf **Read operations** stellen: zeigt die Abfragen mit den meisten berechneten Reads, Zeitfenster 1 Minute bis 30 Tage.
- Was hier typischerweise oben steht:
  - `listChunks` (Collection `chunks`, Filter `ownerId` + `tableId`): Voll-Ladevorgänge. Viele davon = Änderungsprüfung greift nicht (Index fehlt?) oder Server startet oft neu.
  - Abfrage auf `tables` mit `updatedAt >`: die Änderungsprüfung, 1 Read pro Aufruf ist normal.
- Einzel-Dokument-Lesezugriffe (`GET` eines Dokuments) sind keine Queries und erscheinen dort nicht; dafür den Server-Zähler (Abschnitt 2) nutzen.

## 5. Alarm einrichten

- **Budget-Alarm** (begrenzt nichts, warnt nur): Cloud Console → Billing → Budgets & alerts → Budget für das Projekt, Schwellen z. B. 50 %, 90 %, 100 %.
- **Lese-Alarm**: Cloud Console → Monitoring → Alerting → Create policy → Metrik `firestore.googleapis.com/document/read_ops_count` (Firestore Instance), Rolling window 1 h, Summe, Schwelle z. B. 20.000. So fällt eine neue Lese-Schleife innerhalb einer Stunde auf statt erst auf der Rechnung ([Monitor usage](https://firebase.google.com/docs/firestore/monitor-usage)).

## 6. Typische Verursacher und ihre Spur

| Symptom | Wahrscheinliche Ursache | Spur |
|---|---|---|
| Alle 120 s ~100+ Reads | Index fehlt, Fallback aktiv | Server-Log: „Änderungsprüfung nicht verfügbar (400)“ |
| Reads bei jedem Klick | Server startet ständig neu (mehrere Instanzen, Dev-Neustarts, parallele Test-Sessions gegen die echte DB) | `full hydrate` gehäuft im Log |
| Viele Writes nachts/beim Start | Retention vor dem Fix bzw. ohne Kopf-Löschung | `writeTableChunks` mit vielen Writes nach `startup-hooks` |
| Reads ohne laufende App | Firebase-Console-Tab „Data“ offen | Usage steigt, Server-Log ruhig |
