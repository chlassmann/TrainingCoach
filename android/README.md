# TC Health Sync (Android-App)

Schlanke, private Android-App (Kotlin) für dein Pixel: liest Health-Connect-Daten und synct sie gebündelt per POST an den
`doPost`-Endpunkt des Training-Coach-Apps-Scripts (`webapp/server/Api_health.gs`, gleicher Schreibpfad wie `api_batchWrite`).

## Was sie tut

- Liest über `HealthConnectClient`: `SleepSessionRecord`, `NutritionRecord`, `StepsRecord`, `WeightRecord`, `BodyFatRecord` (plus `READ_HEALTH_DATA_IN_BACKGROUND` für die WorkManager-Läufe im Hintergrund, Android 14+).
- Aggregiert pro lokalem Tag: Gewicht und KFA (je letzter Wert des Tages), kcal/Protein/KH/Fett (Summen), Schritte (Aggregat), Schlaf (Summe, Fenster Vortag 18:00 → Tag 15:00, überlappende Sessions mehrerer Apps werden vor dem Summieren gemerged).
- Mappt auf `body_week`-Ops (ein Op pro Freitag-Woche, `Rules.weekOf`): `days[<iso>] = {weight, bodyFat, kcal, protein, carbs, fat, sleep, sleepDeep, sleepRem, sleepLight, sleepAwake, sleepQuality, steps, waist, chest, arm, thigh}`
  (Schlaf = Minuten gesamt + Stages aus `SleepSessionRecord.stages`, `sleepQuality` = 0–100 Heuristik (Tief+REM-Anteil der Schlafzeit), `steps` als Anzahl; Umfänge (cm) sind manuelle Eingabe in der App — Health Connect liefert keine).
  Landet alles in `BodyMetrics.Days_Json`; serverseitig validiert über `DAY_KEYS`/`ShotCore.RANGE` (`screens_core.js`/`shot_core.js`).
- **Readiness automatisch:** pro Tag mit Schlafdaten ein `readiness`-Op mit `healthSync:true` und Sleep-Letter
  (A ≥ 7 h, B ≥ 6 h, sonst C) — landet in `Readiness.Sleep`/`Code` (letter-only, Energy bleibt leer bis zur manuellen
  Bewertung in der WebApp; `applyReadiness` wertet letter-only als neutral).
- Sendet ops gebündelt (max 20 = `ApiCore.MAX_OPS` pro Request) als `POST {"secret": …, "ops": […]}` an die `/exec`-URL,
  zusätzlich mit Header `Authorization: Bearer <secret>` (Apps Script liest keine Request-Header, deshalb das Body-Feld).
- **Offline-Queue:** Ops werden vor dem Senden in DataStore persistiert und erst nach Server-Ack entfernt; Replays sind
  server-seitig über die opId dedupliziert (opId enthält einen Hash des Payloads, damit geänderte Daten erneut syncen).
- **WorkManager:** tägliche Syncs 07:30 und 21:00 (re-armed nach jedem Lauf und nach Reboot via `BootReceiver`) plus
  „Jetzt syncen"-Button (expedited). Netzwerk erforderlich, Backoff exponentiell ab 10 min.

## Setup

1. **Apps Script:** Script-Property `HEALTH_SYNC_SECRET` setzen ( lange Zufallszeichenkette, z. B. `openssl rand -hex 32`).
   Web-App-Deployment auf **„Anyone"** stellen — sonst erreicht das Telefon `/exec` nicht (`access: MYSELF` in
   `docs/webapp/deploy.md` gilt nur für die Browser-App; das Secret ist dann der einzige Schutz des Endpunkts).
   Ohne gesetztes Secret sperrt sich der Endpunkt selbst (fail closed, `FORBIDDEN`).
2. **App bauen:** Android Studio öffnen (`android/`), Gradle-Sync abwarten, dann `./gradlew assembleDebug`
   (oder Run auf dem Pixel). Min SDK 29, Ziel 35. Health-Connect-Rationale: Manifest deklariert die
   `ACTION_SHOW_PERMISSIONS_RATIONALE`- und (Android 14+) `VIEW_PERMISSION_USAGE`-Aliase auf die MainActivity.
3. **App:** Server-URL (`https://script.google.com/macros/s/<deployment-id>/exec`) und das Secret eintragen, „Speichern",
   dann „Health-Connect-Berechtigungen erteilen" (Read: Sleep, Nutrition, Steps, Weight, Body Fat) und „Jetzt syncen".
4. **Health Connect App** auf dem Pixel installieren/aktualisieren, falls noch nicht geschehen.

## Dateien

```
android/app/src/main/java/com/trainingcoach/healthsync/
  MainActivity.kt        UI: URL/Secret, Berechtigungen, „Jetzt syncen“, Status
  SyncWorker.kt          WorkManager-Worker: lesen → mappen → queue → senden
  SyncScheduler.kt       tägliche Alarme 07:30 / 21:00
  BootReceiver.kt        re-armed nach BOOT_COMPLETED
  HealthRepository.kt    HealthConnectClient-Reads + Tages-Aggregation
  OpsMapper.kt           Days → body_week-Ops (Freitags-Woche wie Rules.weekOf)
  ApiClient.kt           OkHttp-POST, Chunking (20), Bearer+Body-Secret
  SyncPrefs.kt           DataStore: Config, letzter Sync, Pending-Queue
```

## Hinweise

- Der Server validiert alles wie ein normaler batchWrite (Plausibilität, Wochenfenster, Dedup) — die App verlässt sich darauf.
- `source` der body_week-Ops ist `manual` (Enum der Spalte `Source`), der Health-Connect-Ursprung steht im `note`-Feld.
- Gewichtssprünge > Schwelle werden serverseitig nur mit `confirm:true` akzeptiert; die App sendet kein `confirm`, solche
  Ops landen als `rejected` im Ergebnis und bleiben in der Queue — im Sheet bzw. AppLog nachsehen.
