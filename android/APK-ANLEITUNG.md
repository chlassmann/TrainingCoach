# APK bauen & installieren (Android Studio)

Anleitung für den Health-Connect-Sync (`com.trainingcoach.healthsync`), Stand nach dem Fix
„per-op results sichtbar" (Branch `vibe/sync-op-results-logging`, gemerged in `main`).

## 1. Voraussetzungen

- **Android Studio** (aktuell, z. B. Narwhal+) mit dem **bundled JDK 17** (Projekt braucht Java 17:
  `compileOptions`/`kotlinOptions` in `app/build.gradle.kts`).
- **Android SDK 35** (compileSdk = 35): in Android Studio unter *Settings > Languages & Frameworks >
  Android SDK > SDK Platforms* installieren, falls nicht vorhanden.
- **Health Connect** auf dem Zielgerät: die App „Health Connect“ (Google) aus dem Play Store
  installieren und öffnen (einmalig einrichten).
- Zielgerät: Android 10+ (minSdk = 29), USB-Debugging an (*Entwickleroptionen > USB-Debugging*) oder WLAN-Debugging.

## 2. Projekt öffnen

- *File > Open* → Ordner `android/` dieses Repos wählen (nicht das Repo-Root).
- `local.properties` enthält bereits `sdk.dir=...`; falls Studio meckert: *Settings > Android SDK*
  kontrollieren oder `sdk.dir` auf den eigenen SDK-Pfad setzen (Windows:
  `sdk.dir=C:\Users\<user>\AppData\Local\Android\Sdk`).
- Beim ersten Öffnen macht Gradle einen Sync (*Gradle Sync* oben rechts / Elefanten-Icon). Warten bis
  „BUILD SUCCESSFUL“.

## 3. Code-Stand

Die geänderten Dateien liegen auf `main` (Commit `937d6cf`):

- `app/src/main/java/com/trainingcoach/healthsync/ApiClient.kt` (per-op `results` auswerten)
- `.../SyncPrefs.kt` (`removePendingOpIds`)
- `.../SyncWorker.kt` (Queue nur um serverseitig erledigte Ops räumen, Ablehnungen im Status)

Vor dem Bauen: *Git > Update Project* auf `main`, damit der Stand stimmt.

## 4. Debug-APK bauen & installieren (schnellster Weg zum Testen)

1. Gerät per USB verbinden, Debugging erlauben.
2. Oben rechts Run-Konfiguration `app` wählen, Gerät wählen.
3. Grüner Pfeil **Run 'app'** klicken — Studio baut `app-debug.apk`, installiert und startet die App.
   - APK liegt danach unter `android/app/build/outputs/apk/debug/app-debug.apk`
   - Manuell installieren: `adb install -r app/build/outputs/apk/debug/app-debug.apk`

## 5. Release-APK (signiert)

Kein `signingConfig` im `build.gradle.kts` — Release muss daher über den Studio-Dialog signiert werden:

1. *Build > Generate Signed Bundle / APK…* → **APK** → *Next*.
2. **Key store path**: entweder vorhandenen Keystore wählen oder *Create new…* (z. B.
   `android/keystore/healthsync.jks`, Passwort merken, Alias z. B. `healthsync`).
3. *Next* → Build Variant **release** → *Finish*.
4. APK liegt unter `android/app/build/outputs/apk/release/app-release.apk`.
5. Installieren: `adb install -r app/build/outputs/apk/release/app-release.apk`
   (alte Version vorher deinstallieren, falls Signaturen differieren: `adb uninstall com.trainingcoach.healthsync`).

Hinweis: `isMinifyEnabled = false` für release — das APK wird nicht verkleinert.

## 6. App einrichten & Sync testen

1. App starten → **Einstellungen**: Server-URL der Web-App-Deployment (`…/exec`) und
   `HEALTH_SYNC_SECRET` eintragen (Script-Property im Apps-Script-Projekt).
2. **Berechtigungen** erteilen, wenn danach gefragt wird (Gewicht, Körperfett, Schlaf, Schritte,
   Ernährung — siehe `SyncWorker.REQUIRED_PERMISSIONS`).
3. *Jetzt syncen* klicken.
4. **Statuszeile prüfen** — neu seit dem Fix: `Sync OK: N Op(s) gesichert.` und falls etwas nicht
   durchging `ACHTUNG … Op(s) abgelehnt: <opId>: <Server-Meldung>`. Steht dort eine Ablehnung, steht
   der Grund ab jetzt auch im Server-**AppLog** (Tab `AppLog`, `Fn = batchWrite`, `Level = warn`).

## 7. Troubleshooting

- **„JAVA_HOME is set to an invalid directory“**: in Android Studio *Settings > Build > Gradle >
  Gradle JDK* das **bundled JDK** (z. B. `jbr-17`) wählen; in `gradle.properties` oder als
  Umgebungsvariable ein gültiges JDK 17 setzen.
- **SDK fehlt**: *SDK Platforms* → Android 15 (API 35) installieren; *SDK Tools* → Platform-Tools (adb).
- **Gradle-Sync hängt**: *File > Invalidate Caches / Restart*.
- **Compile-Fehler nach Pull**: sicherstellen, dass wirklich `main` ausgecheckt ist
  (`git log --oneline -1` → `f367ee2` Merge bzw. `937d6cf` Commit).
- **App startet, aber kein Sync**: Health Connect installiert? Berechtigungen erteilt? Server-URL
  erreichbar (nur HTTPS, `usesCleartextTraffic="false"`)? Secret korrekt?
- **Alte Sync-Daten bleiben in der Warteschlange**: Statuszeile lesen — `failed` (retryable) bleibt
  absichtlich in der Queue und wird beim nächsten Lauf erneut versucht; `rejected` (permanent) wird
  gemeldet und entfernt.
