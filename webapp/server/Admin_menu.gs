// Admin menu (P18), start tab (P19) and target/actual dashboard (P20) for the live Sheet. Pure logic: MenuCore (menu_core.js). Reuses Api.gs helpers (one shared Apps Script global scope).
// UNVERIFIED in Apps Script: see docs/webapp/handoff/ui-patterns-user-checks.md (steps 11-13). Needs the script property WEBAPP_URL (the deployed /exec URL) for the web links; without it they stay grey "Noch nicht verfügbar".
var MENU_START_TAB = 'Start', MENU_DASH_TAB = 'Wochenstatus', MENU_READ_ROWS = 600;

/**
 * Run ONCE from the editor: the live project is standalone (not container-bound), so the simple trigger onOpen() would never fire. This installs the
 * same function as an installable "on open" trigger of the Sheet (scope script.scriptapp is already in appsscript.json). Idempotent: no second trigger.
 */
function installMenuTrigger() {
  var ss = Api_ss_();
  var has = ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'onOpen'; });
  if (has) return 'Menü-Trigger ist schon installiert (Ziel dieses Projekts: "' + ss.getName() + '").';
  ScriptApp.newTrigger('onOpen').forSpreadsheet(ss).onOpen().create();
  return 'Menü-Trigger installiert für das Sheet "' + ss.getName() + '" (' + ss.getId() + '). Falls das nicht das Live-Sheet ist: Script-Property SPREADSHEET_ID auf die Live-Sheet-ID setzen (Legacy TEST_SS_ID/SHEET_ID entfernen) und erneut ausführen. Sheet neu laden, dann erscheint das Menü "Training Coach".';
}

/** Runs when the Sheet is opened (installable trigger, see installMenuTrigger). Only adds the menu, never writes. */
function onOpen() {
  SpreadsheetApp.getUi().createMenu('Training Coach')
    .addItem('Wochenstatus aktualisieren', 'menuDashboard')
    .addSeparator()
    .addItem('Zielwert setzen …', 'menuSetTarget')
    .addItem('Markierte Zeile prüfen', 'menuCheckRow')
    .addItem('BodyMetrics auf Tageszeilen migrieren …', 'menuMigrateBodyDays')
    .addItem('Schema-Check (M8)', 'menuSchemaCheck')
    .addItem('Config-Defaults ergänzen (P3-2)', 'menuSeedConfigDefaults')
    .addItem('Config: Zeilen ohne Key aufräumen (P3-3)', 'menuCleanConfigRows')
    .addItem('Entfernte Tabs löschen (P4 — zuerst Backup!)', 'menuDropRemovedTabs')
    .addItem('Prompts: aus Code befüllen (P4-3)', 'menuSeedPrompts')
    .addItem('Wartung: Jobs/Config/DataQuality aufräumen (P4-10)', 'menuMaintenance')
    .addItem('Modellkatalog synchronisieren (P5)', 'menuCatalogSync')

    .addSeparator()
    .addItem('Bootstrap-Cache leeren', 'menuClearCache')
    .addToUi();
}
/** P5: syncs ModelCatalog from the live provider metadata and runs the price-drift check (backend Api_model_catalog.gs). */
function menuCatalogSync() { return Menu_run_('Modellkatalog', menuCatalogSync_); }
function menuDashboard() { Menu_run_('Wochenstatus', menuDashboard_); }
function menuSetTarget() { Menu_run_('Zielwert setzen', menuSetTarget_); }
function menuCheckRow() { Menu_run_('Markierte Zeile', menuCheckRow_); }

/** One-time migration (P7): legacy BodyMetrics week rows (Days_Json/Weights_Json) -> flat per-day rows in the reduced schema (ID..Note). The menu entry is this underscore-free wrapper (editor/menu-runnable); the work sits in menuMigrateBodyDays_. Dry-run report first, write only on explicit "ja". Run AFTER the header starts with the reduced columns (upload package B in A1 and manual row mapping): the appended rows use ScreensCore.BODY_COLS, so an old or reordered header would misalign them. Idempotent: ScreensCore.planBodyMigration skips existing targets. */
function menuMigrateBodyDays() { return Menu_run_('BodyMetrics migrieren', menuMigrateBodyDays_); }

function menuMigrateBodyDays_() {
  var ss = Api_ss_();
  var t = Menu_read_(ss, 'BodyMetrics', 4000);
  if (!t.header.length) throw new Error('Tab BodyMetrics fehlt oder ist leer.');
  var cols = ScreensCore.BODY_COLS;
  if (!cols.every(function (h, i) { return t.header[i] === h; })) throw new Error('BodyMetrics hat noch den alten Header oder einen unvollständigen Header. Die ersten ' + cols.length + ' Spalten m\u00fcssen exakt ID..SleepQuality lauten (Upload-Paket B in A1); Bestandszeilen vorher manuell mappen.');
  var rows = Menu_objects_(t);
  var plan = ScreensCore.planBodyMigration(rows);
  var ui = Menu_ui_();
  var text = plan.report.join('\n') + '\n\nReihenfolge: erst die Kopfzeile mit Upload-Paket B in A1 ersetzen und die Bestandszeilen manuell mappen, dann dieses Menü (Daten).\nZum Anhängen der Tageszeilen "ja" eingeben, sonst nur Bericht.';
  if (!plan.appends.length) { var none = plan.report.join('; ') + ' Nichts zu migrieren.'; ui.alert('BodyMetrics-Migration', none); return none; }
  var answer = MenuCore.uiPrompt(ui, 'BodyMetrics auf Tageszeilen migrieren', text);
  if (answer !== 'ja') return 'Abgebrochen – es wurde nichts geschrieben. Bericht: ' + plan.report.join('; ');
  var sh = Api_sheet_(ss, 'BodyMetrics');
  var grid = plan.appends.map(function (r) { return cols.map(function (h) { var v = r[h]; return v === undefined || v === null ? '' : v; }); });
  Api_append_(sh, grid, 'BodyMetrics', cols);
  // D191: deactivate what was replaced ATOMICALLY with the append (Date cleared -> every reader skips the row):
  // migrated legacy JSON rows and superseded duplicate day rows, so an upsert by Date addresses exactly one row.
  plan.deactivate.forEach(function (idx) { sh.getRange(idx + 2, 2).setValue(''); }); // column 2 = Date
  // postcondition, fail-closed: re-read the tab and require unique valid Dates and no active legacy row
  var chk = ScreensCore.checkBodyDayUniqueness(Menu_objects_(Menu_read_(ss, 'BodyMetrics', 4000)));
  if (!chk.ok) throw new Error('Postcondition verletzt: doppelte Daten ' + chk.duplicates.join(', ') + (chk.legacyActive ? ', aktive Legacy-Zeilen: ' + chk.legacyActive : '') + '. Bitte manuell prüfen.');
  return plan.appends.length + ' Tageszeilen angehängt (' + plan.legacy + ' Legacy-Zeilen, ' + plan.skipped + ' übersprungen). ' + plan.deactivated + ' Legacy-Zeilen und ' + plan.deduped + ' Dubletten wurden deaktiviert (Datum geleert) und sind für alle Leser unsichtbar; kein Supersedes_ID nötig.';
}

function menuClearCache() { Menu_run_('Cache leeren', menuClearCache_); }

/** D150: bumps dataVersion so the next api_bootstrap reads every tab fresh — for direct Sheet edits that no batchWrite saw (the 6 h cache otherwise hides them). */
function menuClearCache_() {
  Api_bumpVersion_();
  return 'Bootstrap-Cache geleert (dataVersion neu). Der nächste App-Start liest alle Tabs frisch.';
}

/** WP7/M8: read-only schema check of the whole sheet against tabs.json; new findings are appended to DataQuality (Status 'open').
 *  The menu entry is this underscore-free wrapper; the work sits in menuSchemaCheck_ / ApiSchemaCheck_run_ (Api_schema_check.gs). */
function menuSchemaCheck() { return Menu_run_('Schema-Check', menuSchemaCheck_); }
function menuSchemaCheck_() {
  var r = ApiSchemaCheck_run_(Api_ss_());
  if (r.writeError) return 'DataQuality-Tab fehlt — die Befunde konnten nicht geschrieben werden. Bitte den Tab gemäß tabs.json (TAB-27) anlegen und den Check wiederholen.';
  if (r.busy) return 'Ein anderer Lauf hält gerade den Script-Lock — bitte in wenigen Sekunden wiederholen.';
  var text = 'Schema-Check: ' + r.total + ' Befund(e) gefunden, ' + r.added + ' neu in DataQuality geschrieben';
  if (r.skipped) text += ', ' + r.skipped + ' bereits offen (übersprungen)';
  if (r.resolved) text += ', ' + r.resolved + ' erledigt (Re-Check bestanden — P4)';
  if (r.capped) text += ' — gekürzt: nur die ersten ' + SchemaCheckCore.MAX_FINDINGS + ' Befunde werden geschrieben';
  if (r.truncated && r.truncated.length) text += '. Nicht vollständig gelesen (Tab größer als das Lese-Fenster): ' + r.truncated.join(', ');
  return text + '. Keine automatische Korrektur am Fachinhalt — bitte die offenen Zeilen in DataQuality prüfen.';
}

/** P3-2: seeds missing Config default rows (ApiSet_seedDefaults_ in Api_settings.gs) — never overwrites a value the user set. */
function menuSeedConfigDefaults() { return Menu_run_('Config-Defaults', menuSeedConfigDefaults_); }
function menuSeedConfigDefaults_() {
  var res = ApiSet_seedDefaults_(Api_ss_());
  if (res.busy) return 'Ein anderer Lauf hält gerade den Script-Lock — bitte in wenigen Sekunden wiederholen.';
  if (res.seeded.length) return 'Ergänzt: ' + res.seeded.join(', ') + '. Bereits vorhanden: ' + res.existing.length + '.';
  return 'Alle ' + res.existing.length + ' Default-Keys sind bereits im Config-Tab — nichts zu ergänzen.';
}

/** P3-3: deletes Config rows with an EMPTY Key (the corrupt multi-line JSON row in the live sheet, 2026-12-22). Reports what was removed; rows with a Key are never touched. */
function menuCleanConfigRows() { return Menu_run_('Config aufräumen', menuCleanConfigRows_); }
function menuSeedPrompts() { return Menu_run_('Prompts befüllen', menuSeedPrompts_); } /* P4-3: backend in Api_prompts.gs */

/**
 * P4-10 one-time + repeatable maintenance of the live sheet's known debris (all counts verified in the MIG-05 snapshot):
 *  1. Jobs husks — rows with an empty Status AND Type (5 in the live sheet: JOB_OP_* crash remains) are DELETED; they carry
 *     only a Job_ID and can never run. Legitimate failed/queued rows are never touched.
 *  2. Config backfill — rows with a Key but an empty Updated_At/Rev get Updated_At=now, Rev=1 (5 in the live sheet), so the
 *     schema check's schema_empty_required noise disappears at the source.
 *  3. ChangeLog backlog — open schema_empty_required DataQuality rows on Tab ChangeLog are set to Status 'ignored' as historical (60 in the
 *     live sheet, all CHG_PR_* from the FL-08 development phase; every current writer fills Entity/Entity_ID/Action/Source).
 *     'ignored' (not 'resolved'): the Schema-Check dedups against open AND ignored rows, so the same legacy rows are not re-flagged every run
 *     (24.12.2026: 244 resolved rows were re-opened by the next check). A genuinely new empty row has another key and is still flagged.
 *  4. Triage report — the remaining open DataQuality rows are grouped by Tab+Type+Field and listed in the result message.
 * Everything under the script lock (scan + apply is one step); the fixed name/class filters are machine constants, never cell values.
 */
function menuMaintenance() { return Menu_run_('Wartung (P4)', menuMaintenance_); }
function menuMaintenance_() {
  var ss = Api_ss_(), nowIso = new Date().toISOString();
  var out = ApiJobs_withLock_(function () {
    // 1. Jobs husks
    var jobs = Api_readTail_(Api_sheet_(ss, 'Jobs'), 2000);
    var ji = jobs.header.indexOf('Status'), ti = jobs.header.indexOf('Type');
    /** @type {number[]} */ var husks = [];
    if (ji >= 0 && ti >= 0) {
      var jStart = Math.max(2, Api_sheet_(ss, 'Jobs').getLastRow() - jobs.rows.length + 1);
      jobs.rows.forEach(function (r, i) {
        if (String(r[ji] == null ? '' : r[ji]).trim() === '' && String(r[ti] == null ? '' : r[ti]).trim() === '') husks.push(jStart + i);
      });
      husks.slice().sort(function (a, b) { return b - a; }).forEach(function (row) { Api_sheet_(ss, 'Jobs').deleteRow(row); }); // bottom-up
    }
    // 2. Config backfill (Key present, Updated_At/Rev empty)
    var cfg = Api_readTail_(Api_sheet_(ss, 'Config'), API_CONFIG_WINDOW_ROWS);
    var ki = cfg.header.indexOf('Key'), ui = cfg.header.indexOf('Updated_At'), ri = cfg.header.indexOf('Rev');
    var cfgBackfilled = 0;
    if (ki >= 0 && ui >= 0 && ri >= 0) {
      var cStart = Math.max(2, Api_sheet_(ss, 'Config').getLastRow() - cfg.rows.length + 1);
      cfg.rows.forEach(function (r, i) {
        if (String(r[ki] == null ? '' : r[ki]).trim() === '') return;
        if (String(r[ui] == null ? '' : r[ui]).trim() !== '' && String(r[ri] == null ? '' : r[ri]).trim() !== '') return;
        var row = cStart + i;
        if (String(r[ui] == null ? '' : r[ui]).trim() === '') Api_sheet_(ss, 'Config').getRange(row, ui + 1).setValue(nowIso);
        if (String(r[ri] == null ? '' : r[ri]).trim() === '') Api_sheet_(ss, 'Config').getRange(row, ri + 1).setValue(1);
        cfgBackfilled++;
      });
    }
    // 3. ChangeLog historical backlog in DataQuality
    var dq = Api_readTail_(Api_sheet_(ss, 'DataQuality'), 2000);
    var dqSh = Api_sheet_(ss, 'DataQuality');
    var dqi = { Tab: dq.header.indexOf('Tab'), Type: dq.header.indexOf('Type'), Status: dq.header.indexOf('Status'), DQ: dq.header.indexOf('DQ_ID'), Field: dq.header.indexOf('Field') };
    var resolved = 0;
    /** @type {Record<string, number>} */ var open = {};
    if (dq.header.length) {
      var updates = [];
      dq.rows.forEach(function (r) {
        var tab = String(r[dqi.Tab]), type = String(r[dqi.Type]), status = String(r[dqi.Status] == null ? '' : r[dqi.Status]).trim();
        if (status === 'open') {
          var group = tab + '/' + type + '/' + String(dqi.Field >= 0 ? r[dqi.Field] : '') ;
          open[group] = (open[group] || 0) + 1;
          if (tab === 'ChangeLog' && type === 'schema_empty_required') updates.push({ tab: 'DataQuality', keyCol: 'DQ_ID', key: String(r[dqi.DQ]), all: true, values: { Status: 'ignored', Handling: 'P4-10: historisch (FL-08-Altbestand); jeder aktuelle ChangeLog-Writer fuellt Entity/Entity_ID/Action/Source' } }); /* review follow-up: all:true resolves duplicate DQ_IDs too */
        }
      });
      if (updates.length) { Api_applyUpdates_(ss, updates, { DataQuality: dq.header }); resolved = updates.length; }
    }
    return { husks: husks.length, cfgBackfilled: cfgBackfilled, resolved: resolved, open: open };
  });
  if (out.busy) return 'Ein anderer Lauf hält gerade den Script-Lock — bitte in wenigen Sekunden wiederholen.';
  if (out.husks || out.cfgBackfilled || out.resolved) Api_bumpVersion_(ss);
  var groups = Object.keys(out.open).sort().map(function (g) { return g + ' (' + out.open[g] + ')'; });
  var msg = 'Wartung: ' + out.husks + ' Job-Leichen gelöscht, ' + out.cfgBackfilled + ' Config-Zeilen ergänzt, ' + out.resolved + ' ChangeLog-Befunde auf ignoriert gesetzt.';
  if (groups.length) msg += ' Offen zur Prüfung: ' + groups.join(', ') + '.';
  return msg;
}
function menuCleanConfigRows_() {
  var ss = Api_ss_(), sh = Api_sheet_(ss, 'Config');
  var out = ApiJobs_withLock_(function () { /* P3-2 review: scan + delete under the script lock, like every Config write */
    var t = Api_readTail_(sh, API_CONFIG_WINDOW_ROWS);
    var ki = t.header.indexOf('Key');
    if (ki < 0) return { noKeyCol: true };
    var start = Math.max(2, sh.getLastRow() - t.rows.length + 1); // t.rows is the tail window: map the index back to the sheet row
    /** @type {number[]} */ var victims = [];
    t.rows.forEach(function (r, i) { if (String(r[ki] == null ? '' : r[ki]).trim() === '') victims.push(start + i); });
    victims.sort(function (a, b) { return b - a; }).forEach(function (row) { sh.deleteRow(row); }); // bottom-up: the row numbers above stay valid
    return { victims: victims };
  });
  if (out.busy) return 'Ein anderer Lauf hält gerade den Script-Lock — bitte in wenigen Sekunden wiederholen.';
  if (out.noKeyCol) return 'Config-Tab hat keine Key-Spalte — nichts gemacht.';
  if (!out.victims.length) return 'Keine Zeilen ohne Key gefunden — Config ist sauber.';
  Api_bumpVersion_(ss);
  return out.victims.length + ' Zeile(n) ohne Key gelöscht (Zeilen ' + out.victims.slice().sort(function (a, b) { return a - b; }).join(', ') + ').';
}

/**
 * P4 (refactoring 2026-12-22, decisions 1/3): Profile, WeekOverride and PlanHorizon left the schema (dead at runtime, see tabs.json TAB-02/09/10 —
 * retired; D206 HorizonTargets TAB-34 followed), Anchors was never in tabs.json (orphan; the runtime flag is Exercises.Is_Anchor). One-time cleanup after a manual backup export.
 * Deletes only the names in the fixed list, logs one ChangeLog row per deleted tab, bumps the data version so caches (Start links, bootstrap) rebuild.
 */
function menuDropRemovedTabs() { return Menu_run_('Entfernte Tabs löschen', menuDropRemovedTabs_); }
function menuDropRemovedTabs_() {
  var victims = ['Profile', 'Anchors', 'WeekOverride', 'PlanHorizon', 'LLM-Modelle', 'HorizonTargets']; // P4/D206: fixed list — never a name from a cell
  var ss = Api_ss_();
  var out = ApiJobs_withLock_(function () {
    /** @type {string[]} */ var gone = [];
    victims.forEach(function (name) {
      var sh = ss.getSheetByName(name);
      if (!sh) return;
      ss.deleteSheet(sh);
      gone.push(name);
    });
    return { gone: gone };
  });
  if (out.busy) return 'Ein anderer Lauf hält gerade den Script-Lock — bitte in wenigen Sekunden wiederholen.';
  if (!out.gone.length) return 'Nichts zu tun: keine der entfernten Tabs (Profile, Anchors, WeekOverride, PlanHorizon, LLM-Modelle, HorizonTargets) existiert mehr.';
  var sh = ss.getSheetByName('ChangeLog');
  if (sh) { // one audit row per deleted tab, like every other state change
    var h = Api_header_(sh), now = new Date().toISOString();
    var rows = out.gone.map(function (name) {
      var row = { Change_ID: 'CHG_' + Utilities.getUuid(), Ts: now, Entity: 'sheet', Entity_ID: name, Action: 'delete', Before_Json: '', After_Json: '', Source: 'user', Proposal_ID: '', Reason: 'P4: Tab aus Schema/Sheet entfernt (nach Backup)' };
      return h.map(function (c) { return row[c] === undefined ? '' : row[c]; });
    });
    Api_append_(sh, rows, 'ChangeLog', h);
  }
  Api_bumpVersion_(ss);
  return out.gone.length + ' Tab(s) gelöscht: ' + out.gone.join(', ') + '. Start-Tab bei nächster Gelegenheit neu aufbauen lassen (Menü: Bootstrap-Cache leeren).';
}

/** The UI adapter MenuCore expects ({prompt, alert}); a thrown action error ends up as one alert plus an AppLog-style console line. */
function Menu_ui_() {
  var ui = SpreadsheetApp.getUi();
  return {
    prompt: function (title, text) { var r = ui.prompt(title, text, ui.ButtonSet.OK_CANCEL); return { ok: r.getSelectedButton() === ui.Button.OK, text: r.getResponseText() }; },
    alert: function (title, text) { ui.alert(title, text, ui.ButtonSet.OK); },
  };
}
function Menu_run_(label, fn) {
  try {
    return MenuCore.uiRun(Menu_ui_(), label, fn, function (l, e) { console.error('menu ' + l + ': ' + (e && e.message)); if (typeof Api_log_ === 'function') Api_log_('ERROR', 'menu', String(l) + ': ' + String(e && e.message || e).slice(0, 200), {}); }); // error-only sheet log: a failed menu action is an ERROR row
  } finally { if (typeof Api_flushErrorLog_ === 'function') Api_flushErrorLog_(); } // after uiRun (its error is buffered by now); never throws
}

/** Header + up to maxRows last data rows as {header, rows}; a missing or empty tab gives empty lists. */
function Menu_read_(ss, name, maxRows) {
  var sh = ss.getSheetByName(name);
  if (!sh || sh.getLastRow() < 1 || sh.getLastColumn() < 1) return { header: [], rows: [] };
  var lr = sh.getLastRow(), lc = sh.getLastColumn();
  var header = sh.getRange(1, 1, 1, lc).getValues()[0].map(function (h) { return String(h).trim(); });
  if (lr < 2) return { header: header, rows: [] };
  var start = Math.max(2, lr - maxRows + 1);
  return { header: header, rows: sh.getRange(start, 1, lr - start + 1, lc).getValues() };
}
function Menu_objects_(t) {
  return t.rows.map(function (r) { var o = {}; t.header.forEach(function (h, i) { o[h] = r[i]; }); return o; });
}
function Menu_iso_(ss, v) {
  var tz = ss.getSpreadsheetTimeZone();
  return Rules.isoDateCell(v, function (d) { return Utilities.formatDate(d, tz, 'yyyy-MM-dd'); });
}
/** Config tab as key -> value map (later rows win). */
function Menu_config_(ss) {
  return ApiConfig_read_(ss); // P3-1: the ONE Config parser (Api_config.gs); values are trimmed strings now, no raw cell objects
}

/** P19: writes A1:B16 of the Start tab ONLY when the content differs from what is there (no flicker, no needless revision history), and never into a Start tab the app did not create (marker A1 "Training Coach"). */
function menuStart_() {
  var ss = Api_ss_(), gids = {};
  ss.getSheets().forEach(function (sh) { gids[sh.getName()] = sh.getSheetId(); });
  var rows = MenuCore.startRows({ webAppUrl: PropertiesService.getScriptProperties().getProperty('WEBAPP_URL') || '', tabs: gids });
  var next = rows.map(function (r) { return [r[0], MenuCore.startCell(r[1])]; });
  var sh = ss.getSheetByName(MENU_START_TAB) || ss.insertSheet(MENU_START_TAB, 0);
  var rng = sh.getRange(1, 1, 16, 2), vals = rng.getValues(), forms = rng.getFormulas();
  var cur = vals.map(function (r, i) { return r.map(function (v, c) { return forms[i][c] || v; }); });
  if (!MenuCore.startOwned(vals)) return 'Der Tab "' + MENU_START_TAB + '" wurde nicht von der App angelegt (A1 ist nicht "Training Coach"). Es wurde nichts geschrieben. Bitte den Tab umbenennen oder löschen und den Menüpunkt erneut ausführen.';
  if (!MenuCore.startChanged(cur, next)) return 'Start-Tab ist aktuell, es wurde nichts geschrieben.';
  rng.setFormulas(next);
  rng.setWrap(false);
  sh.getRange(1, 2, 16, 1).setFontColors(rows.map(function (r) { return [r[1] && r[1].grey ? '#888888' : '#000000']; }));
  sh.getRange(1, 1, 1, 2).setFontWeight('bold');
  sh.setColumnWidth(1, 260); sh.setColumnWidth(2, 220);
  return 'Start-Tab aktualisiert.';
}

/** P20: Soll/Ist of the last COMPLETE training week (Fri-Thu), from tabs the app already fills (Sessions, BodyMetrics) against Config targets. The tab is derived: it is rewritten completely. */
function menuDashboard_() {
  var ss = Api_ss_(), tz = ss.getSpreadsheetTimeZone();
  var today = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');
  var wk = MenuCore.lastFullWeek(today), cfg = Menu_config_(ss);
  var bad = []; // rows with an unreadable date, counted once each
  // Sessions keep their stored Week_Start (it includes WeekOverride moves); BodyMetrics has no Week_Start column anymore, its week is derived from Date. One unreadable date skips that row, it never aborts the dashboard
  var weekOfSession = function (o) {
    try { return (o.Week_Start === undefined || o.Week_Start === '') ? Rules.weekOf(Menu_iso_(ss, o.Date)) : Menu_iso_(ss, o.Week_Start); } catch (e) { if (bad.indexOf(o) < 0) bad.push(o); return ''; }
  };
  var weekOfMetric = function (o) {
    try { return Rules.weekOf(Menu_iso_(ss, o.Date)); } catch (e) { if (bad.indexOf(o) < 0) bad.push(o); return ''; }
  };
  var sessions = Menu_objects_(Menu_read_(ss, 'Sessions', MENU_READ_ROWS)).filter(function (o) { return o.Status === 'finished' && weekOfSession(o) === wk.weekStart; });
  var metrics = Menu_objects_(Menu_read_(ss, 'BodyMetrics', MENU_READ_ROWS));
  // flat per-day rows (one row per day, append-only): last row per date wins; week aggregates are computed from the day rows
  var byWeekDay = {};
  metrics.forEach(function (o) { var w = weekOfMetric(o); var d = ''; try { d = Menu_iso_(ss, o.Date); } catch (e) { return; } if (!w || !d) return; byWeekDay[w + '|' + d] = o; });
  var weekMean = function (ws, col) { var vals = Object.keys(byWeekDay).filter(function (k) { return k.indexOf(ws + '|') === 0; }).map(function (k) { return MenuCore.parseNum(byWeekDay[k][col]); }).filter(function (x) { return x !== null; }); return vals.length ? vals.reduce(function (a, b) { return a + b; }, 0) / vals.length : null; }; // full precision: the dashboard formats/rounds itself
  var rows = MenuCore.dashboardRows({ sessionsDone: sessions.length, weightMean: weekMean(wk.weekStart, 'Weight'), prevWeightMean: weekMean(wk.prevWeekStart, 'Weight'), kcal: weekMean(wk.weekStart, 'Kcal'), protein: weekMean(wk.weekStart, 'Protein'), cfg: cfg });
  var out = [['Wochenstatus: Trainingswoche ab ' + wk.weekStart + ' (Fr–Do)', '', '', '', '', ''], ['Kennzahl', 'Soll', 'Ist', 'Abweichung', 'Status', 'Datenbasis']]
    .concat(rows.map(function (r) { return [r.metric, r.target, r.actual, r.deviation, r.statusText, r.basis]; }));
  var sh = ss.getSheetByName(MENU_DASH_TAB) || ss.insertSheet(MENU_DASH_TAB);
  sh.clear();
  sh.getRange(1, 1, out.length, 6).setNumberFormat('@'); // plain text: "+0,3 %" or "4" must not be re-parsed as percent/number
  sh.getRange(1, 1, out.length, 6).setValues(out);
  sh.getRange(3, 1, rows.length, 6).setBackgrounds(rows.map(function (r) { return [r.color, r.color, r.color, r.color, r.color, r.color]; }));
  sh.getRange(1, 1, 2, 6).setFontWeight('bold');
  sh.setFrozenRows(2);
  return (bad.length ? bad.length + ' Zeile(n) mit unlesbarem Datum wurden übersprungen. ' : '') + 'Wochenstatus für die Woche ab ' + wk.weekStart + ' aktualisiert. Fehlende Ziele stehen als "Noch nicht verfügbar" (Menü: Zielwert setzen).';
}

/** P18: pick one of the whitelisted targets, enter a number, upsert it into Config (locked, Rev bumped). */
function menuSetTarget_() {
  var ui = Menu_ui_(), keys = MenuCore.TARGET_KEYS;
  var list = keys.map(function (k, i) { return (i + 1) + ' = ' + k.label; }).join('\n');
  var pick = MenuCore.uiNum(ui, 'Zielwert setzen', 'Welchen Wert? Nummer eingeben:\n' + list, { min: 1, max: keys.length });
  if (pick === null) return '';
  if (pick !== Math.floor(pick)) throw new Error('Bitte eine ganze Zahl aus der Liste eingeben.');
  var spec = keys[pick - 1];
  var v = MenuCore.uiNum(ui, spec.label, 'Neuer Wert (' + spec.min + ' bis ' + spec.max + '):', { min: spec.min, max: spec.max });
  if (v === null) return '';
  var ss = Api_ss_(), sh = Api_sheet_(ss, 'Config');
  var pc = MenuCore.pairCheck(spec.key, v, Menu_config_(ss));
  if (pc) throw new Error(pc);
  var lock = LockService.getScriptLock();
  var waitMs = typeof API_INTERACTIVE_LOCK_WAIT_MS === 'number' ? API_INTERACTIVE_LOCK_WAIT_MS : 250;
  if (!lock.tryLock(waitMs)) throw new Error('Config ist gerade gesperrt, bitte erneut versuchen.');
  try {
    var t = Menu_read_(ss, 'Config', 400);
    var u = MenuCore.configUpsert(t.header, t.rows, spec.key, v, new Date().toISOString());
    if (!u.ok) throw new Error(u.msg);
    var before = u.rowIndex === null ? null : t.rows[u.rowIndex];
    if (u.rowIndex === null) Api_append_(sh, [u.row], 'Config', t.header);
    else {
      var start = Math.max(2, sh.getLastRow() - t.rows.length + 1); // Menu_read_ returned the last rows: map the index back to the sheet row
      sh.getRange(start + u.rowIndex, 1, 1, t.header.length).setValues([u.row]);
    }
    Menu_changeLog_(ss, spec.key, before, u.row, t.header);
  } finally { lock.releaseLock(); }
  return spec.label + ' = ' + v + ' gespeichert. Wochenstatus über das Menü aktualisieren.';
}

/** One ChangeLog row (Entity config, Source user) like every other state change; skipped when the tab does not exist. */
function Menu_changeLog_(ss, key, beforeRow, afterRow, header) {
  var sh = ss.getSheetByName('ChangeLog');
  if (!sh) return;
  var obj = function (r) { if (!r) return ''; var o = {}; header.forEach(function (h, i) { o[h] = r[i]; }); return JSON.stringify(o); };
  var h = Api_header_(sh), row = {
    Change_ID: 'CHG_' + Utilities.getUuid(), Ts: new Date().toISOString(), Entity: 'config', Entity_ID: key, Action: beforeRow ? 'update' : 'create',
    Before_Json: obj(beforeRow), After_Json: obj(afterRow), Source: 'user', Proposal_ID: '', Reason: 'Menü: Zielwert setzen' };
  Api_append_(sh, [h.map(function (c) { return row[c] === undefined ? '' : row[c]; })], 'ChangeLog', h);
}

/** P18: read-only look at the marked row (Sessions, Sets, BodyMetrics), so a check does not need scrolling across 40 columns. */
function menuCheckRow_() {
  var tabs = ['Sessions', 'Sets', 'BodyMetrics'], act = SpreadsheetApp.getActive(), sel, ss = Api_ss_();
  var rng = act && act.getActiveRange && act.getActiveRange();
  if (act && rng) sel = { tab: act.getActiveSheet().getName(), row: rng.getRow(), rows: rng.getNumRows() };
  else { // standalone project: the UI selection may be unavailable, so ask for tab and row
    var ui = Menu_ui_(), tab = MenuCore.uiPrompt(ui, 'Markierte Zeile prüfen', 'Tab (' + tabs.join(', ') + '):');
    if (tab === null) return '';
    var n = MenuCore.uiNum(ui, 'Markierte Zeile prüfen', 'Zeilennummer (ab 2):', { min: 1, max: 100000 });
    if (n === null) return '';
    sel = { tab: tab, row: n, rows: 1 };
  }
  var s = MenuCore.uiSelected(sel, tabs);
  if (!s.ok) throw new Error(s.msg);
  var sh = ss.getSheetByName(sel.tab);
  if (!sh) throw new Error('Tab fehlt: ' + sel.tab);
  var lc = sh.getLastColumn(), header = sh.getRange(1, 1, 1, lc).getValues()[0], vals = sh.getRange(s.row, 1, 1, lc).getValues()[0];
  return sh.getName() + ', Zeile ' + s.row + ':\n' + header.map(function (h, i) { return h + ': ' + (vals[i] === '' ? '–' : vals[i]); }).join('\n');
}
