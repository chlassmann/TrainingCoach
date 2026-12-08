# Live-Sheet-Migration (Phase E) — TC-migrateLive-E-2026-11-23

Throwaway Apps-Script-Projekt: `1F8oXxuVCE_WOH1GDFlgzYKR1D5B-hDgETXY3OVuWPgsuVk5_PjS9kGyI` (standalone, NICHT an das Sheet gebunden).

## Deploy (einmalig, von einem Rechner mit clasp-Login)

```bash
# Paket assembeln
mkdir /tmp/tc-migrate && cp webapp/schema/kit/Code.gs webapp/schema/kit/appsscript.json migration/live-migrate/setSs.gs /tmp/tc-migrate/
cat > /tmp/tc-migrate/.clasp.json <<'JSON'
{ "scriptId": "1F8oXxuVCE_WOH1GDFlgzYKR1D5B-hDgETXY3OVuWPgsuVk5_PjS9kGyI", "rootDir": "/tmp/tc-migrate" }
JSON
cd /tmp/tc-migrate && clasp push -f && clasp version -d "TC-migrateLive-E: Phase-E-Schema (TAB-35 OutlookDays, GymEquipment.Load_Share, Sets.Equipment_ID, Enums)"
```

`clasp run` ist in dieser Umgebung NOT_FOUND (API-Executions nicht freigegeben) — der Lauf passiert im Editor.

## Lauf im Editor (Reihenfolge!)

1. Script Property `LIVE_SS_ID` auf die Live-Sheet-Id setzen (aus der Sheet-URL; die Id steht nicht im Repo), dann `setSs` einmal ausführen (setzt `TEST_SS_ID`).
2. `verifySchema` (read-only, loggt den Plan) → `applySchema` (ggf. mehrfach bis `partial=false`). Erwartet: TAB-35 `OutlookDays` neu, Spalten `GymEquipment.Load_Share` + `Sets.Equipment_ID`, Enum-Dropdowns (Jobs.Type + `post_review`, Proposals.Kind + neue Kinds, ChangeLog.Entity + `outlook`), keine `header_mismatch`.
3. `migrateLiveDryRun` → Log lesen; `migrateLiveApply` → erwartet 0 Zeilen Änderung (D115-Migration lief schon), danach idempotent.
4. Config-Keys (`docs/webapp/handoff/upload/config_phase_e.tsv`, alle E-Config-Keys inkl. `loadcheck_llm=TRUE` D154, `safety_keywords`) und ModelRouting-Zeilen (`migration/out/ModelRouting.csv`, AG-10/AG-11) manuell im Sheet ergänzen. Der CSV-Import (adminImportCsv_/importApply) ist entfernt (D173): kein Importpfad mehr, neue Zeilen von Hand in die Tabs `Config` und `ModelRouting` eintragen.
5. Re-Auth: erster Lauf einer Funktion mit `MailApp.sendMail` (E-7, `post_review_notify=banner+mail`) triggert den OAuth-Consent für `script.send_mail` (Scope ist im Manifest).

## Aufräumen

Projekt ist danach inaktiv; in Drive löschbar. Reports `tc-migrate-*.json` liegen im Drive-Root (Nachweis).
