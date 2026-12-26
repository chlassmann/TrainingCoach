// @ts-check
'use strict';
/** P18-P20 tests: MenuCore (dialog helpers, Config upsert, start tab, dashboard) and the Admin_menu.gs wiring. Usage: node tests/menu_test.js */
const assert = require('assert');
const fs = require('fs'), path = require('path'), vm = require('vm');
const MenuCore = require('../server/menu_core.js');
const tabs = require('../schema/tabs.json');

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
}
/** @param {any[]} [prompts] answers in order @returns {any} */
const fakeUi = (prompts) => {
  const q = (prompts || []).slice(), alerts = /** @type {string[]} */ ([]);
  return { alerts, prompt: () => (q.length ? q.shift() : { ok: false, text: '' }), alert: (/** @type {string} */ _t, /** @type {string} */ m) => { alerts.push(m); } };
};

test('P18 uiPrompt/uiNum: cancel and blank give null, German comma accepted, out of range or text alerts and writes nothing', () => {
  assert.strictEqual(MenuCore.uiPrompt(fakeUi([{ ok: false, text: 'x' }]), 'T', 'q'), null);
  assert.strictEqual(MenuCore.uiPrompt(fakeUi([{ ok: true, text: '   ' }]), 'T', 'q'), null);
  assert.strictEqual(MenuCore.uiPrompt(fakeUi([{ ok: true, text: ' hi ' }]), 'T', 'q'), 'hi');
  assert.strictEqual(MenuCore.uiNum(fakeUi([{ ok: true, text: '0,25' }]), 'T', 'q', { min: 0, max: 1 }), 0.25);
  const ui = fakeUi([{ ok: true, text: '9' }, { ok: true, text: 'abc' }, { ok: true, text: '1.2.2026' }]);
  assert.strictEqual(MenuCore.uiNum(ui, 'T', 'q', { min: 0, max: 1 }), null);
  assert.strictEqual(MenuCore.uiNum(ui, 'T', 'q', { min: 0, max: 1 }), null);
  assert.strictEqual(MenuCore.uiNum(ui, 'T', 'q'), null, 'a date-like text is not a number');
  assert.strictEqual(ui.alerts.length, 3);
});

test('P18 uiRun: a thrown error becomes a short alert (no stack) and is logged; a string result is shown', () => {
  const ui = fakeUi(), logged = /** @type {string[]} */ ([]);
  const r = MenuCore.uiRun(ui, 'Aktion', () => { throw new Error('tab missing: Sets'); }, (/** @type {string} */ l, /** @type {any} */ e) => logged.push(l + ':' + e.message));
  assert.deepStrictEqual([r.ok, r.err], [false, 'tab missing: Sets']);
  assert.ok(ui.alerts[0].includes('tab missing: Sets') && !/\n\s+at /.test(ui.alerts[0]));
  assert.deepStrictEqual(logged, ['Aktion:tab missing: Sets']);
  assert.strictEqual(MenuCore.uiRun(ui, 'A', () => { throw new Error('x'); }, () => { throw new Error('log broken'); }).ok, false, 'a failing logger never masks the alert');
  assert.strictEqual(MenuCore.uiRun(ui, 'A', () => 'fertig').ok, true);
  assert.strictEqual(ui.alerts[ui.alerts.length - 1], 'fertig');
});

test('P18 uiSelected: right tab, data row, exactly one row', () => {
  assert.strictEqual(MenuCore.uiSelected({ tab: 'Config', row: 3, rows: 1 }, ['Sessions']).ok, false);
  assert.strictEqual(MenuCore.uiSelected({ tab: 'Sessions', row: 1, rows: 1 }, ['Sessions']).ok, false, 'header row');
  assert.strictEqual(MenuCore.uiSelected({ tab: 'Sessions', row: 2, rows: 3 }, ['Sessions']).ok, false, 'several rows');
  assert.deepStrictEqual(MenuCore.uiSelected({ tab: 'Sets', row: 5, rows: 1 }, ['Sessions', 'Sets']), { ok: true, row: 5 });
});

test('P18 configUpsert: only whitelisted keys inside their range; update bumps Rev, new row is appended', () => {
  const H = /** @type {any} */ (tabs.tabs.find((/** @type {any} */ t) => t.tab === 'Config')).columns.map((/** @type {any} */ c) => c.name);
  const rows = [['llm_budget_eur', 30, 'number', '', '', 2], ['target.kcal', 3000, 'number', 'x', '2026-11-01', 4]];
  assert.strictEqual(MenuCore.configUpsert(H, rows, 'llm_budget_eur', 5, 'now').ok, false, 'not a target key');
  assert.strictEqual(MenuCore.configUpsert(H, rows, 'target.kcal', 99999, 'now').ok, false, 'range');
  assert.strictEqual(MenuCore.configUpsert(H, rows, 'target.kcal', NaN, 'now').ok, false);
  const up = /** @type {any} */ (MenuCore.configUpsert(H, rows, 'target.kcal', 3300, 'NOW'));
  assert.strictEqual(up.rowIndex, 1); assert.deepStrictEqual(up.row, ['target.kcal', 3300, 'number', 'x', 'NOW', 5]);
  const add = /** @type {any} */ (MenuCore.configUpsert(H, rows, 'target.protein_min_g', 120, 'NOW'));
  assert.strictEqual(add.rowIndex, null); assert.strictEqual(add.row[0], 'target.protein_min_g'); assert.strictEqual(add.row[5], 1);
  assert.strictEqual(rows[1][1], 3000, 'input rows are not mutated');
});

test('P18 pairCheck: min may not exceed max (Config values only - no code default)', () => {
  const cfg = { 'target.protein_max_g': '152', 'dash.gain_min_pct': '0.25' };
  assert.match(MenuCore.pairCheck('target.protein_min_g', 160, cfg), /Untergrenze/);
  assert.strictEqual(MenuCore.pairCheck('target.protein_min_g', 120, cfg), '');
  assert.match(MenuCore.pairCheck('dash.gain_max_pct', 0.1, cfg), /Obergrenze/);
  assert.strictEqual(MenuCore.pairCheck('target.kcal', 3000, {}), '');
  assert.strictEqual(MenuCore.pairCheck('target.protein_min_g', 160, {}), '', 'no Config value -> no pair check, never a code default');
  const H = ['Key', 'Value', 'Type', 'Description', 'Updated_At', 'Rev'];
  assert.strictEqual(/** @type {any} */ (MenuCore.configUpsert(H, [], 'dash.sessions_target', 4, 'n')).row[2], 'int');
  assert.strictEqual(/** @type {any} */ (MenuCore.configUpsert(H, [], 'dash.gain_min_pct', 0.12345, 'n')).row[1], 0.12, 'two decimals');
});

test('P20 judge: inside = ok, near an edge = warn, far = off, no target/no actual = none (never green or red)', () => {
  const J = MenuCore.judge;
  assert.deepStrictEqual(J(0.3, 0.25, 0.5, 10), { status: 'ok', deviationPct: 0 });
  assert.strictEqual(J(0.23, 0.25, 0.5, 10).status, 'warn');
  assert.strictEqual(J(0.1, 0.25, 0.5, 10).status, 'off');
  assert.strictEqual(J(0.6, 0.25, 0.5, 10).status, 'off');
  assert.deepStrictEqual(J(2700, 3000, 3000, 10), { status: 'warn', deviationPct: -10 });
  assert.strictEqual(J(null, 3000, 3000, 10).status, 'none');
  assert.strictEqual(J(3000, null, null, 10).status, 'none');
  assert.strictEqual(J(5, 0, 0, 10).status, 'off', 'target 0 does not divide by zero');
  // target edge 0: no percentage exists, so the deviation is in the metric's own unit; tolerance = tol % of the target span (0 for a point target 0)
  assert.deepStrictEqual(J(-0.04, 0, 0.5, 10), { status: 'warn', deviationPct: null, deviationUnit: -0.04 }, 'span 0.5 x 10 % = 0.05 tolerance');
  assert.deepStrictEqual(J(-0.2, 0, 0.5, 10), { status: 'off', deviationPct: null, deviationUnit: -0.2 });
  assert.deepStrictEqual(J(3, 0, 0, 10), { status: 'off', deviationPct: null, deviationUnit: 3 }, 'point target 0: any deviation is off');
  assert.deepStrictEqual(J(0, 0, 0, 10), { status: 'ok', deviationPct: 0 });
});

test('P20 dashboardRows: a target edge of 0 shows the deviation in the metric unit (not abs(actual)*100)', () => {
  const rows = MenuCore.dashboardRows({ sessionsDone: 3, weightMean: 69.9, prevWeightMean: 70, kcal: null, protein: null, cfg: { 'dash.gain_min_pct': 0, 'dash.gain_max_pct': 0.5, 'dash.sessions_target': 0 } });
  const g = /** @type {any} */ (rows.find((r) => r.metric === 'Gewichtstrend pro Woche'));
  assert.strictEqual(g.deviation, '-0,14 %', 'gain -0.14 % vs lower edge 0 = -0,14 in percent points, not -14 %');
  assert.strictEqual(g.status, 'off');
  const e = /** @type {any} */ (rows.find((r) => r.metric === 'Einheiten'));
  assert.strictEqual(e.deviation, '+3', 'unitless metric: plain number, no percent sign');
});

test('P20 lastFullWeek: Fri-Thu windows (Thursday is still the previous week, Friday opens a new one)', () => {
  // 12.11.2026 is a Thursday: the week running Fri 06.11.-Thu 12.11. is not over, so the last FULL week is 30.10.-05.11.
  assert.deepStrictEqual(MenuCore.lastFullWeek('2026-11-12'), { weekStart: '2026-10-30', prevWeekStart: '2026-10-23' });
  assert.deepStrictEqual(MenuCore.lastFullWeek('2026-11-13'), { weekStart: '2026-11-06', prevWeekStart: '2026-10-30' }, 'Friday: the week ending yesterday is complete');
  assert.deepStrictEqual(MenuCore.lastFullWeek('2026-11-16'), { weekStart: '2026-11-06', prevWeekStart: '2026-10-30' }, 'Monday');
});

test('P20 dashboardRows: targets from Config (cfg), missing kcal target is grey "Noch nicht verfügbar", a date in a number cell = no target (no code default)', () => {
  const CFG = { 'dash.sessions_target': '5', 'dash.gain_min_pct': '0.25', 'dash.gain_max_pct': '0.5', 'dash.tolerance_pct': '10', 'target.protein_min_g': '110', 'target.protein_max_g': '152' };
  const rows = MenuCore.dashboardRows({ sessionsDone: 5, weightMean: 70.3, prevWeightMean: 70, kcal: 3100, protein: 160, cfg: CFG });
  const by = (/** @type {string} */ m) => /** @type {any} */ (rows.find((r) => r.metric === m));
  assert.strictEqual(by('Einheiten').status, 'ok');
  assert.strictEqual(by('Gewichtstrend pro Woche').status, 'ok', '+0,43 % lies in 0,25-0,5');
  assert.strictEqual(by('Kalorien Ø pro Tag').statusText, 'Noch nicht verfügbar'); assert.strictEqual(by('Kalorien Ø pro Tag').grey, true);
  assert.strictEqual(by('Kalorien Ø pro Tag').target, 'Ziel fehlt');
  assert.strictEqual(by('Protein Ø pro Tag').status, 'warn', '160 g vs 152 g = +5,3 %');
  const r2 = MenuCore.dashboardRows({ sessionsDone: 4, weightMean: null, prevWeightMean: 70, kcal: 2700, protein: null, cfg: { 'target.kcal': '3.000', 'dash.sessions_target': '2026-01-31T23:00:00.000Z', 'dash.tolerance_pct': '15' } });
  const by2 = (/** @type {string} */ m) => /** @type {any} */ (r2.find((r) => r.metric === m));
  assert.strictEqual(by2('Einheiten').target, 'Ziel fehlt', 'date-shaped cell ignored, no code default');
  assert.strictEqual(by2('Einheiten').status, 'none', 'no target -> none, never a guessed default');
  assert.strictEqual(by2('Gewichtstrend pro Woche').actual, 'Keine Daten'); assert.strictEqual(by2('Gewichtstrend pro Woche').status, 'none');
  assert.strictEqual(by2('Kalorien Ø pro Tag').target, 'Ziel fehlt', '"3.000" is not a plain number: no target rather than a wrong one');
  rows.forEach((r) => assert.ok(r.statusText && r.basis, 'status is also text (not colour only) and every row names its data basis'));
});

test('P19 startRows: exactly 16 x 2, missing web app URL / tab = grey text, no formula injection, write only on change', () => {
  const none = MenuCore.startRows({ webAppUrl: '', tabs: {} });
  assert.strictEqual(none.length, 16);
  assert.ok(none.every((r) => r.length === 2));
  assert.deepStrictEqual(none[1][1], { text: 'Noch nicht verfügbar', grey: true });
  const full = MenuCore.startRows({ webAppUrl: 'https://script.google.com/macros/s/X/exec?x=1', tabs: { Sessions: 7, Sets: null } });
  assert.strictEqual(MenuCore.startCell(full[1][1]), '=HYPERLINK("https://script.google.com/macros/s/X/exec","Öffnen")');
  assert.ok(MenuCore.startCell(full[2][1]).includes('/exec?tab=woche&view=tabelle'));
  const sess = full.find((r) => r[0] === 'Einheiten'), sets = full.find((r) => r[0] === 'Sätze');
  assert.strictEqual(MenuCore.startCell(sess && sess[1]), '=HYPERLINK("#gid=7","Öffnen")');
  assert.deepStrictEqual(sets && sets[1], { text: 'Noch nicht verfügbar', grey: true });
  assert.strictEqual(MenuCore.startCell({ text: '=1+1' }), "'=1+1");
  assert.strictEqual(MenuCore.startCell({ link: { url: 'u"x', label: 'a"b' } }), '=HYPERLINK("u""x","a""b")');
  const next = full.map((r) => [r[0], MenuCore.startCell(r[1])]);
  assert.strictEqual(MenuCore.startChanged(next.map((r) => r.slice()), next), false, 'identical content: no write');
  const cur = next.map((r) => r.slice()); cur[3][1] = 'old';
  assert.strictEqual(MenuCore.startChanged(cur, next), true);
  assert.strictEqual(MenuCore.startChanged([], next), true);
});

/** Loads menu_core.js + Admin_menu.gs into one vm context with Apps Script stubs (one shared global scope, like the real project). @param {any} stubs */
function loadGs(stubs) {
  const ctx = vm.createContext({ console, ...stubs });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../server/menu_core.js'), 'utf8').replace(/if \(typeof module[\s\S]*$/, ''), ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../server/screens_core.js'), 'utf8').replace(/if \(typeof module[\s\S]*$/, ''), ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../server/Admin_menu.gs'), 'utf8'), ctx);
  return ctx;
}

/** Fake Sheet (Apps Script surface used by Admin_menu.gs) over plain arrays + scripted prompts. @param {Record<string, any[][]>} data @param {boolean=} noUiSelection */
function harness(data, noUiSelection) {
  const state = { writes: 0, alerts: /** @type {string[]} */ ([]), answers: /** @type {Array<string|null>} */ ([]), appended: /** @type {any[][]} */ ([]), triggers: /** @type {string[]} */ ([]), items: /** @type {string[][]} */ ([]) };
  /** @type {any} */ let active = { name: 'Sessions', row: 2, rows: 1 };
  /** @param {string} name @returns {any} */
  const mkSheet = (name) => {
    const d = () => data[name];
    /** one range object over the sheet data (P3-1: getRangeList added for Api_readTail_ — Menu_config_ reads Config through the ONE parser now) */
    const mkRange = (/** @type {number} */ r, /** @type {number} */ c, /** @type {number=} */ nr, /** @type {number=} */ nc) => {
      const get = () => d().slice(r - 1, r - 1 + (nr || 1)).map((x) => { const o = x.slice(c - 1, c - 1 + (nc || 1)); while (o.length < (nc || 1)) o.push(''); return o; });
      const put = (/** @type {any[][]} */ v) => { state.writes++; v.forEach((row, i) => { d()[r - 1 + i] = d()[r - 1 + i] || []; row.forEach((x, k) => { d()[r - 1 + i][c - 1 + k] = x; }); }); return {}; };
      return { getA1Notation: () => [r, c, nr || 1, nc || 1].join(','), getValues: get, getFormulas: () => get().map((row) => row.map((v) => (String(v).startsWith('=') ? String(v) : ''))), setFormulas: put, setValues: put, setValue: (/** @type {any} */ v) => put([[v]]),
        setFontColors: () => ({}), setBackgrounds: () => ({}), setFontWeight: () => ({}), setWrap: () => ({}), setNumberFormat: () => ({}) };
    };
    return { getSheetId: () => 11, getName: () => name, getLastRow: () => d().length, getLastColumn: () => Math.max(0, ...d().map((r) => r.length)),
      getRange: (/** @type {number} */ r, /** @type {number} */ c, /** @type {number=} */ nr, /** @type {number=} */ nc) => mkRange(r, c, nr, nc),
      getRangeList: (/** @type {string[]} */ list) => ({ getRanges: () => list.map((a) => { const [r, c, n, m] = a.split(',').map(Number); return mkRange(r, c, n, m); }) }), deleteRow: (/** @type {number} */ r) => { d().splice(r - 1, 1); }, clear: () => { data[name] = []; }, setColumnWidth: () => {}, setFrozenRows: () => {} }; /* P3-3: deleteRow for menuCleanConfigRows_ */
  };
  const ss = { getSheetByName: (/** @type {string} */ n) => (n in data ? mkSheet(n) : null), insertSheet: (/** @type {string} */ n) => { data[n] = []; return mkSheet(n); }, deleteSheet: (/** @type {any} */ sh) => { delete data[sh.getName()]; }, /* P4: menuDropRemovedTabs_ */ getSheets: () => Object.keys(data).map(mkSheet), getSpreadsheetTimeZone: () => 'Europe/Berlin', getName: () => 'Live', getId: () => 'SID',
    getActiveSheet: () => mkSheet(active.name), getActiveRange: () => ({ getRow: () => active.row, getNumRows: () => active.rows }) };
  const menu = { addItem: (/** @type {string} */ l, /** @type {string} */ f) => { state.items.push([l, f]); return menu; }, addSeparator: () => menu, addToUi: () => {} };
  const ui = { createMenu: () => menu, alert: (/** @type {string} */ _t, /** @type {string} */ m) => { state.alerts.push(m); }, ButtonSet: { OK: 1, OK_CANCEL: 2 }, Button: { OK: 'OK', CANCEL: 'CANCEL' },
    prompt: () => { const a = state.answers.shift(); return { getSelectedButton: () => (a === null || a === undefined ? 'CANCEL' : 'OK'), getResponseText: () => a || '' }; } };
  /** @type {any[]} */ const trig = [];
  const ctx = loadGs({
    SpreadsheetApp: { getUi: () => ui, getActive: () => (noUiSelection ? null : ss), openById: () => ss }, PropertiesService: { getScriptProperties: () => ({ getProperty: (/** @type {string} */ k) => (k === 'WEBAPP_URL' ? 'https://script.google.com/macros/s/X/exec' : null) }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) }, Utilities: { formatDate: () => '2026-11-12', getUuid: () => 'u1' }, Rules: { isoDateCell: (/** @type {any} */ v) => { if (!/^\d{4}-\d\d-\d\d$/.test(String(v))) throw new Error('not an ISO date'); return String(v); }, weekOf: (/** @type {any} */ v) => require('../rules/volumeWeek.js').weekOf(String(v)) },
    ScriptApp: { getProjectTriggers: () => trig, newTrigger: (/** @type {string} */ fn) => ({ forSpreadsheet: () => ({ onOpen: () => ({ create: () => { trig.push({ getHandlerFunction: () => fn }); state.triggers.push(fn); } }) }) }) },
    ApiCore: { safeText: (/** @type {any} */ v, /** @type {any} */ max) => { const t = String(v == null ? '' : v).trim().slice(0, max || 5000); return /^[=+\-@\t\r]/.test(t) ? "'" + t : t; } },
    ApiConfig_read_: () => { const m = /** @type {Record<string, string>} */ ({}); (data.Config || []).slice(1).forEach((/** @type {any[]} */ r) => { if (r[0]) m[String(r[0])] = r[1] == null ? '' : String(r[1]).trim(); }); return m; }, /* P3-1: Menu_config_ delegates to the ONE parser; stubbed here like Api_append_ (loading Api.gs would override the write-capture stubs) */
    Api_ss_: () => ss, Api_header_: (/** @type {any} */ sh) => sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0], Api_sheet_: (/** @type {any} */ _ss, /** @type {string} */ n) => mkSheet(n),
    Api_readTail_: (/** @type {any} */ sh, /** @type {number} */ _maxRows) => ({ header: sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String), rows: sh.getLastRow() > 1 ? sh.getRange(2, 1, sh.getLastRow() - 1, sh.getLastColumn()).getValues() : [] }), /* P3-3: menuCleanConfigRows_ reads Config through Api_readTail_ */
    ApiJobs_withLock_: (/** @type {any} */ fn) => fn(), /* P3-2 review: the cleanup runs under the script lock in production; the menu harness stubs the lock like Api_append_ */
    API_CONFIG_WINDOW_ROWS: 400, /* P3-3: Api_config.gs is not loaded here; the window constant comes from the stub */
    Api_append_: (/** @type {any} */ _sh, /** @type {any[][]} */ rows, /** @type {string} */ tab) => { state.appended.push(...rows); data[tab].push(...rows); },
    Api_applyUpdates_: (/** @type {any} */ _ss, /** @type {any[]} */ updates, /** @type {any} */ columns) => { /* P4-10: naive in-memory apply, same semantics as Api.gs (last matching key wins) */
      updates.forEach((/** @type {any} */ u) => {
        const t = data[u.tab]; if (!t) return;
        const header = (columns && columns[u.tab]) || t[0];
        const ki = header.indexOf(u.keyCol); if (ki < 0) return;
        for (let i = 1; i < t.length; i++) {
          if (String(t[i][ki]) !== String(u.key)) continue;
          header.forEach((/** @type {string} */ h, /** @type {number} */ c) => { if (u.values[h] !== undefined) t[i][c] = u.values[h]; });
          break;
        }
      });
    }, console });
  return { ctx, state, data, setActive: (/** @type {any} */ a) => { active = a; } };
}
/** @returns {Record<string, any[][]>} seed shaped like the live tabs (Status 'finished', weekly BodyMetrics rows, as in migration/out) */
const seed = () => ({
  Sessions: [['Session_ID', 'Date', 'Week_Start', 'Status'], ['a', '2026-10-30', '2026-10-30', 'finished'], ['b', '2026-10-31', '2026-10-30', 'finished'], ['c', '2026-11-01', '2026-10-30', 'open'], ['d', '2026-11-06', '2026-11-06', 'finished']],
  BodyMetrics: [['ID', 'Date', 'Weight', 'Kcal', 'Protein'], ['m1', '2026-10-23', 70, 3000, 140], ['m2', '2026-10-30', 70.2, 3000, 150], ['m3', '2026-10-30', 70.35, 2950, 151]], // one row per day; last row per Date wins (m3 over m2)
  Config: [['Key', 'Value', 'Type', 'Description', 'Updated_At', 'Rev'], ['llm_budget_eur', 30, 'num', '', '', 1], ['target.kcal', 3000, 'num', 'x', '2026-11-01', 4], ['dash.sessions_target', 5, 'int', '', '', 1], ['dash.gain_min_pct', 0.25, 'num', '', '', 1], ['dash.gain_max_pct', 0.5, 'num', '', '', 1], ['dash.tolerance_pct', 10, 'num', '', '', 1], ['target.protein_min_g', 110, 'int', '', '', 1], ['target.protein_max_g', 152, 'int', '', '', 1]],
  ChangeLog: [['Change_ID', 'Ts', 'Entity', 'Entity_ID', 'Action', 'Before_Json', 'After_Json', 'Source', 'Proposal_ID', 'Reason']],
});

test('P18 wiring: onOpen builds the menu with existing handler functions; installMenuTrigger is idempotent (the live project is standalone)', () => {
  const h = harness(seed());
  vm.runInContext('onOpen()', h.ctx);
  ['menuDashboard', 'menuSetTarget', 'menuCheckRow', 'menuMigrateBodyDays', 'menuClearCache'].forEach((f) => assert.ok(h.state.items.some((i) => i[1] === f), f));
  h.state.items.forEach((i) => assert.strictEqual(vm.runInContext('typeof ' + i[1], h.ctx), 'function', i[1]));
  assert.ok(/installiert für das Sheet "Live" \(SID\)/.test(vm.runInContext('installMenuTrigger()', h.ctx)), 'names the target sheet (TEST_SS_ID could point elsewhere)');
  assert.ok(/schon installiert/.test(vm.runInContext('installMenuTrigger()', h.ctx)));
  assert.deepStrictEqual(h.state.triggers, ['onOpen'], 'exactly one trigger');
});

test('P19 wiring: start tab is created, written only on change, and rewritten when a tab appears', () => {
  const h = harness(seed());
  assert.ok(/aktualisiert/.test(vm.runInContext('menuStart_()', h.ctx)));
  const w = h.state.writes;
  assert.ok(/nichts geschrieben/.test(vm.runInContext('menuStart_()', h.ctx)));
  assert.strictEqual(h.state.writes, w, 'identical content: zero writes');
  assert.strictEqual(h.data.Start.length, 16);
  h.data.AppLog = [['Log_ID']];
  assert.ok(/aktualisiert/.test(vm.runInContext('menuStart_()', h.ctx)), 'a new tab changes the link rows');
});

test('P20 wiring: dashboard of the last complete week from Sessions/BodyMetrics (last row per day wins, open session not counted)', () => {
  const h = harness(seed());
  h.data.BodyMetrics.push(['m9', '', 99, 1, 1]); h.data.Sessions.push(['z', '31.10.2026', '', 'finished']); h.data.Sessions.push(['y', '2026-10-25', '2026-10-30', 'finished']); // stored week move (pre-P4 WeekOverride data): Date in week 2026-10-23, stored Week_Start 2026-10-30
  const msg = vm.runInContext('menuDashboard_()', h.ctx);
  assert.ok(msg.includes('2026-10-30') && /2 Zeile\(n\) mit unlesbarem Datum/.test(msg), 'unreadable dates are skipped and reported, not fatal');
  const t = h.data.Wochenstatus, row = (/** @type {string} */ m) => /** @type {any[]} */ (t.find((r) => r[0] === m));
  assert.deepStrictEqual(row('Einheiten').slice(1, 3), ['5', '3'], '3 finished in the week of 30.10. (incl. the stored week move y); the open one and the next week do not count');
  assert.strictEqual(row('Einheiten')[4], 'Abweichung');
  assert.strictEqual(row('Gewichtstrend pro Woche')[2], '0,5 %', 'm3 is the last row of 30.10.: (70,35-70)/70 = 0,5 %');
  assert.strictEqual(row('Gewichtstrend pro Woche')[4], 'OK');
  assert.strictEqual(row('Kalorien Ø pro Tag')[2], '2950 kcal'); assert.strictEqual(row('Kalorien Ø pro Tag')[3], '-1,7 %');
  assert.strictEqual(row('Protein Ø pro Tag')[4], 'OK');
  assert.ok(t.every((r) => r.length === 6) && t[0][0].startsWith('Wochenstatus'));
  const noCfg = harness(seed()); noCfg.data.Config = [['Key', 'Value']];
  vm.runInContext('menuDashboard_()', noCfg.ctx);
  assert.strictEqual(/** @type {any[]} */ (noCfg.data.Wochenstatus.find((r) => r[0] === 'Kalorien Ø pro Tag'))[4], 'Noch nicht verfügbar');
});

test('P18 wiring: menuSetTarget updates an existing Config row (row mapped back, Rev+1), appends a new one, and writes nothing on cancel or bad input', () => {
  const h = harness(seed());
  h.state.answers.push('1', '3300');
  assert.ok(/gespeichert/.test(vm.runInContext('menuSetTarget_()', h.ctx)));
  assert.deepStrictEqual(h.data.Config[2].slice(0, 2).concat(h.data.Config[2][5]), ['target.kcal', 3300, 5]);
  assert.strictEqual(h.data.Config[1][1], 30, 'the row above is untouched');
  const cl = h.data.ChangeLog[1]; assert.deepStrictEqual([cl[2], cl[3], cl[4], cl[7]], ['config', 'target.kcal', 'update', 'user'], 'audit row like every other state change');
  assert.ok(cl[5].includes('3000') && cl[6].includes('3300'));
  const n0 = h.data.Config.length;
  h.state.answers.push('2', '120,5');
  vm.runInContext('menuSetTarget_()', h.ctx);
  assert.strictEqual(h.data.Config.length, n0, 'key already in the seed Config -> update in place, no append'); const pRow = /** @type {any[]} */ (h.data.Config.find((r) => r[0] === 'target.protein_min_g')); assert.deepStrictEqual(pRow.slice(0, 2), ['target.protein_min_g', 120.5], 'updated in place');
  assert.strictEqual(h.data.ChangeLog[2][4], 'update', 'key was already seeded in Config -> update, not create');
  const before = JSON.stringify(h.data.Config);
  h.state.answers.push('1', 'abc'); vm.runInContext('menuSetTarget_()', h.ctx);
  h.state.answers.push('99'); vm.runInContext('menuSetTarget_()', h.ctx);
  h.state.answers.push('1,5'); assert.throws(() => vm.runInContext('menuSetTarget_()', h.ctx), /ganze Zahl/, 'picker needs an integer');
  h.state.answers.push('2', '200'); assert.throws(() => vm.runInContext('menuSetTarget_()', h.ctx), /Untergrenze/, 'min above max (152) is refused');
  h.state.answers.push(null); vm.runInContext('menuSetTarget_()', h.ctx);
  assert.strictEqual(JSON.stringify(h.data.Config), before, 'nothing written');
  assert.ok(h.state.alerts.length >= 2);
});

test('P18 wiring: menuCheckRow lists the marked row; header row, several rows or another tab are explained, not acted on', () => {
  const h = harness(seed());
  h.setActive({ name: 'Sessions', row: 3, rows: 1 });
  const out = vm.runInContext('menuCheckRow_()', h.ctx);
  assert.ok(out.includes('Session_ID: b') && out.includes('Zeile 3'));
  h.setActive({ name: 'Sessions', row: 1, rows: 1 }); assert.throws(() => vm.runInContext('menuCheckRow_()', h.ctx), /Kopfzeile/);
  h.setActive({ name: 'Sessions', row: 2, rows: 3 }); assert.throws(() => vm.runInContext('menuCheckRow_()', h.ctx), /genau eine/);
  h.setActive({ name: 'Config', row: 2, rows: 1 }); assert.throws(() => vm.runInContext('menuCheckRow_()', h.ctx), /Tab/);
  const r = vm.runInContext("Menu_run_('x', menuCheckRow_)", h.ctx);
  assert.strictEqual(r.ok, false);
  const g = harness(seed(), true); // standalone: no UI selection -> asks for tab and row
  g.state.answers.push('Sessions', '3');
  assert.ok(vm.runInContext('menuCheckRow_()', g.ctx).includes('Session_ID: b'));
  g.state.answers.push(null); assert.strictEqual(vm.runInContext('menuCheckRow_()', g.ctx), '');
});

test('error-only sheet log: a failed menu action is logged as ERROR and flushed after the alert logic; a good action only flushes', () => {
  const h = harness(seed());
  vm.runInContext('globalThis.__flushes = 0; globalThis.__logs = []; var Api_flushErrorLog_ = function () { globalThis.__flushes++; }; var Api_log_ = function (lvl, fn, msg) { globalThis.__logs.push(lvl + "|" + fn + "|" + msg); };', h.ctx);
  vm.runInContext("Menu_run_('ok', function () { return 'x'; })", h.ctx);
  assert.strictEqual(vm.runInContext('globalThis.__flushes', h.ctx), 1);
  assert.strictEqual(vm.runInContext('globalThis.__logs.length', h.ctx), 0, 'no ERROR row for a good action');
  const r = vm.runInContext("Menu_run_('boom', function () { throw new Error('kaputt'); })", h.ctx);
  assert.strictEqual(r.ok, false, 'the menu still reports the error');
  assert.strictEqual(vm.runInContext('globalThis.__flushes', h.ctx), 2, 'flushed after a throwing action');
  assert.strictEqual(vm.runInContext('globalThis.__logs.join(";")', h.ctx), 'ERROR|menu|boom: kaputt', 'the failure is buffered before the flush');
});

test('D150 wiring: menu "Bootstrap-Cache leeren" bumps dataVersion via Api_bumpVersion_ (direct Sheet edits become visible)', () => {
  const h = harness(seed());
  let bumps = 0;
  vm.runInContext('var Api_bumpVersion_ = () => { bumpsHook(); };', Object.assign(h.ctx, { bumpsHook: () => { bumps++; } }));
  vm.runInContext('onOpen()', h.ctx);
  assert.ok(h.state.items.some((i) => i[1] === 'menuClearCache'), 'menu item registered');
  assert.strictEqual(vm.runInContext('typeof menuClearCache', h.ctx), 'function');
  const msg = vm.runInContext('menuClearCache_()', h.ctx);
  assert.strictEqual(bumps, 1, 'exactly one dataVersion bump');
  assert.ok(/Cache geleert/.test(msg), msg);
});

test('guard: dashboard targets are Config-only - MenuCore has no DEFAULTS, cfgNum returns null for a missing key (no restore from code)', () => {
  assert.strictEqual(/** @type {any} */ (MenuCore).DEFAULTS, undefined, 'no hard-coded dashboard defaults in code');
  assert.strictEqual(MenuCore.cfgNum({}, 'target.protein_min_g'), null, 'missing Config key -> null, never a code default');
  assert.strictEqual(MenuCore.cfgNum({ 'target.protein_min_g': '120' }, 'target.protein_min_g'), 120);
});

if (failed) { console.log(failed + ' failed'); process.exit(1); }
console.log('menu tests passed');

test('P19 start tab ownership: an existing "Start" tab the app did not create is never overwritten (marker = A1 "Training Coach"; blank sheet is fine)', () => {
  assert.strictEqual(MenuCore.startOwned([['Training Coach', 'Start'], ['Web-App', '']]), true);
  assert.strictEqual(MenuCore.startOwned([['', ''], ['', '']]), true, 'empty tab');
  assert.strictEqual(MenuCore.startOwned([['Meine Notizen', ''], ['x', 'y']]), false);
  assert.strictEqual(MenuCore.startOwned([['', ''], ['x', '']]), false, 'blank A1 but content below is the user content');
  const h = harness(seed());
  h.data.Start = [['Meine Notizen', 'wichtig'], ['Budget', '12']];
  const before = JSON.stringify(h.data.Start), w = h.state.writes;
  const msg = vm.runInContext('menuStart_()', h.ctx);
  assert.ok(/nicht von der App angelegt/.test(msg) && /nichts geschrieben/.test(msg), msg);
  assert.strictEqual(JSON.stringify(h.data.Start), before); assert.strictEqual(h.state.writes, w);
  const own = harness(seed()); vm.runInContext('menuStart_()', own.ctx);
  assert.strictEqual(own.data.Start[0][0], 'Training Coach'); assert.ok(/nichts geschrieben/.test(vm.runInContext('menuStart_()', own.ctx)), 'own tab: normal update path still works');
});

test('P7 migration wiring: menuMigrateBodyDays (underscore-free menu entry) expands a legacy JSON week row into flat day rows once; a second run is a no-op; cancel writes nothing', () => {
  // intermediate state after migrateLive added the flat columns but before the data migration (both column sets present)
  const mkLegacy = () => ({ ...seed(), BodyMetrics: [
    ['ID', 'Date', 'Weight', 'BodyFat', 'Waist', 'Arm', 'Thigh', 'Kcal', 'Protein', 'Fat', 'Carbs', 'Muscle_Mass', 'Steps', 'Chest', 'Note', 'Sleep', 'SleepQuality', 'Weights_Json', 'Days_Json', 'Waist_cm', 'Chest_cm', 'Measure_Date'],
    ['B_old', '2026-11-10', '', '', '', '', '', '', '', '', '', '', '', '', 'woche 1', '', '', '[80,null,81]', '{"2026-11-08":{"kcal":2900,"weight":81.5}}', '84', '98', '2026-11-08']] });
  // the public wrapper must exist and be underscore-free (editor dropdown rule)
  const h0 = harness(mkLegacy());
  assert.strictEqual(vm.runInContext('typeof menuMigrateBodyDays', h0.ctx), 'function');
  assert.ok(!/menuMigrateBodyDays_/.test('menuMigrateBodyDays'), 'menu entry has no trailing underscore');
  vm.runInContext('onOpen()', h0.ctx);
  assert.ok(h0.state.items.some((i) => i[0].includes('Tageszeilen') && i[1] === 'menuMigrateBodyDays'), 'menu item points at the public wrapper');
  const h = harness(mkLegacy());
  h.state.answers.push('ja');
  const msg = /** @type {any} */ (vm.runInContext('menuMigrateBodyDays()', h.ctx)).result;
  assert.ok(/2 Tageszeilen angehängt/.test(msg), msg);
  assert.ok(/1 Legacy-Zeilen und 0 Dubletten wurden deaktiviert/.test(msg), msg);
  const added = h.data.BodyMetrics.slice(1);
  assert.strictEqual(added.length, 3); // legacy row + 2 migrated day rows
  assert.strictEqual(added[0][1], '', 'D191: the migrated legacy row is deactivated atomically (Date cleared)');
  assert.strictEqual(added[1][0], 'B_mig_B_old_20261106');
  assert.strictEqual(added[1][1], '2026-11-06');
  assert.strictEqual(added[1][2], 80); // Weight
  assert.strictEqual(added[2][1], '2026-11-08');
  assert.strictEqual(added[2][2], 81.5); // Weight from Days_Json
  assert.strictEqual(added[2][7], 2900); // Kcal
  assert.strictEqual(added[2][4], 84); // Waist on the measure-date row
  assert.strictEqual(added[2][13], 98); // Chest on the measure-date row
  assert.strictEqual(added[1][14], 'woche 1'); // Note is carried onto every migrated day row
  assert.strictEqual(added[2][14], 'woche 1');
  h.state.answers.push('ja');
  const msg2 = /** @type {any} */ (vm.runInContext('menuMigrateBodyDays()', h.ctx)).result;
  assert.ok(/Nichts zu migrieren/.test(msg2), msg2);
  assert.strictEqual(h.data.BodyMetrics.length, 4, 'second run appended nothing (idempotent: header + legacy + 2 day rows)');
  // old header (pre package B): the data migration refuses instead of writing misaligned rows
  const hOld = harness({ ...seed(), BodyMetrics: [['Metric_ID', 'Date', 'Week_Start', 'Weight_Kg', 'Weights_Json', 'Days_Json'], ['B_old', '2026-11-10', '2026-11-06', '', '[80]', '']] });
  assert.throws(() => vm.runInContext('menuMigrateBodyDays_()', hOld.ctx), /alten Header/);
  assert.strictEqual(hOld.data.BodyMetrics.length, 2, 'nothing appended on the old header');
  const hPartial = harness({ ...seed(), BodyMetrics: [['ID', 'Date', 'Weight', 'Weights_Json'], ['B_old', '2026-11-10', '', '[80]']] });
  assert.throws(() => vm.runInContext('menuMigrateBodyDays_()', hPartial.ctx), /ersten 17 Spalten/);
  assert.strictEqual(hPartial.data.BodyMetrics.length, 2, 'nothing appended on a partial reduced header');
  const h3 = harness(mkLegacy()); // fresh copy: the first harness mutated its own seed
  h3.state.answers.push('nein');
  const msg3 = /** @type {any} */ (vm.runInContext('menuMigrateBodyDays()', h3.ctx)).result;
  assert.ok(/Abgebrochen/.test(msg3) && h3.data.BodyMetrics.length === 2, 'cancel writes nothing (header + legacy row only)');
});

test('P3-3 menuCleanConfigRows: deletes ONLY rows with an empty Key (the corrupt live row), rows with a Key survive, version bumped', () => {
  const data = seed();
  data.Config.push(['', '{"multiline":', 'json', '', '', 0]); /* the corrupt row from the live sheet, 2026-12-22 */
  data.Config.push(['ops_retention_days', '60', 'int', 'x', '', 1]);
  const h = harness(data);
  let bumps = 0;
  vm.runInContext('var Api_bumpVersion_ = () => { bumpsHook(); };', Object.assign(h.ctx, { bumpsHook: () => { bumps++; } }));
  const msg = vm.runInContext('menuCleanConfigRows_()', h.ctx);
  assert.ok(/1 Zeile/.test(msg), msg);
  assert.ok(h.data.Config.every((/** @type {any[]} */ r) => String(r[0]).trim() !== ''), 'no empty-Key row left');
  assert.ok(h.data.Config.some((/** @type {any[]} */ r) => r[0] === 'ops_retention_days'), 'rows with a Key survive');
  assert.ok(h.data.Config.some((/** @type {any[]} */ r) => r[0] === 'llm_budget_eur'), 'untouched rows survive');
  assert.strictEqual(bumps, 1, 'dataVersion bumped so clients refetch');
  const msg2 = vm.runInContext('menuCleanConfigRows_()', h.ctx);
  assert.ok(/sauber/.test(msg2), 'second run: nothing to delete');
  assert.strictEqual(bumps, 1, 'no bump without a change');
});

test('P4 menuDropRemovedTabs: deletes exactly the six retired tabs, one ChangeLog row per tab, idempotent, version bumped once', () => {
  const data = seed();
  data.Profile = [['Key', 'Value', 'Source', 'Updated_At', 'Rev']];
  data.Anchors = [['Anchor_ID', 'Muscle', 'Exercise_ID', 'Gym_ID', 'Active', 'Updated_At', 'Rev']];
  data.WeekOverride = [['Override_ID', 'Date', 'Session_ID', 'Week_Start_Override', 'Reason', 'Stated_On'], ['WO_001', '2026-10-27', 's', '2026-10-30', 'r', '2026-10-26']];
  data.PlanHorizon = [['Horizon_ID']];
  data['LLM-Modelle'] = [['Modell', 'Preis']];
  data.HorizonTargets = [['Week_Start', 'Session_Type', 'Muscle', 'Target_Sets', 'Notes', 'Rev']];
  const h = harness(data);
  let bumps = 0;
  vm.runInContext('var Api_bumpVersion_ = () => { bumpsHook(); };', Object.assign(h.ctx, { bumpsHook: () => { bumps++; } }));
  const msg = vm.runInContext('menuDropRemovedTabs_()', h.ctx);
  assert.ok(/6 Tab/.test(msg) && msg.includes('Profile') && msg.includes('Anchors'), msg);
  ['Profile', 'Anchors', 'WeekOverride', 'PlanHorizon', 'LLM-Modelle', 'HorizonTargets'].forEach((t) => assert.ok(!(t in h.data), t + ' deleted'));
  assert.ok('Sessions' in h.data && 'Config' in h.data, 'productive tabs survive');
  const drops = h.state.appended.filter((/** @type {any[]} */ r) => r[2] === 'sheet');
  assert.strictEqual(drops.length, 6, 'one ChangeLog row per deleted tab');
  assert.ok(drops.every((/** @type {any[]} */ r) => r[4] === 'delete' && r[7] === 'user'), 'audit shape Entity/Action/Source');
  assert.strictEqual(bumps, 1, 'dataVersion bumped so clients refetch');
  const msg2 = vm.runInContext('menuDropRemovedTabs_()', h.ctx);
  assert.ok(/Nichts zu tun/.test(msg2), 'second run: idempotent no-op');
  assert.strictEqual(bumps, 1, 'no bump without a change');
});

test('P4-10 menuMaintenance: deletes Jobs husks, backfills Config, resolves the historical ChangeLog DQ backlog, reports the rest', () => {
  const data = seed();
  data.Jobs = [['Job_ID', 'Type', 'Status', 'Op_ID'], ['JOB_OP_hs-1', '', '', ''], ['JOB_OP_hs-2', '', '', ''], ['JOB_real', 'health_sync', 'failed', 'op-1']];
  data.Config = [['Key', 'Value', 'Type', 'Description', 'Updated_At', 'Rev'], ['llm_budget_eur', '30', 'num', '', '', ''], ['nl_budget_ms', '30000', 'int', '', '2026-12-01', '2']];
  data.DataQuality = [['DQ_ID', 'Ts', 'Tab', 'Row_Key', 'Field', 'Type', 'Raw_Value', 'Handling', 'Status'],
    ['DQ-1', '2026-11-28', 'ChangeLog', 'CHG_PR_fl08-a', 'Entity', 'schema_empty_required', '(leer)', '', 'open'],
    ['DQ-2', '2026-11-29', 'ChangeLog', 'CHG_PR_fl08-b', 'Action', 'schema_empty_required', '(leer)', '', 'open'],
    ['DQ-3', '2026-12-01', 'Sets', 'S_x', 'Exercise_ID', 'schema_empty_required', '(leer)', '', 'open'],
    ['DQ-4', '2026-11-28', 'ChangeLog', 'CHG_PR_fl08-c', 'Entity', 'schema_empty_required', '(leer)', '', 'resolved']];
  const h = harness(data);
  let bumps = 0;
  vm.runInContext('var Api_bumpVersion_ = () => { bumpsHook(); };', Object.assign(h.ctx, { bumpsHook: () => { bumps++; } }));
  const msg = vm.runInContext('menuMaintenance_()', h.ctx);
  assert.ok(/2 Job-Leichen/.test(msg), msg);
  assert.deepStrictEqual(h.data.Jobs.map((/** @type {any[]} */ r) => r[0]), ['Job_ID', 'JOB_real'], 'only the husks are deleted, the failed job stays');
  const cfg = /** @type {any[]} */ (h.data.Config.find((/** @type {any[]} */ r) => r[0] === 'llm_budget_eur'));
  assert.ok(String(cfg[4]).length > 0 && String(cfg[5]) === '1', 'Config row backfilled (Updated_At + Rev)');
  assert.strictEqual((/** @type {any[]} */ (h.data.Config.find((/** @type {any[]} */ r) => r[0] === 'nl_budget_ms')))[5], '2', 'complete rows untouched');
  const dq = (/** @type {string} */ id) => /** @type {any[]} */ (h.data.DataQuality.find((/** @type {any[]} */ r) => r[0] === id));
  assert.strictEqual(dq('DQ-1')[8], 'ignored', 'historical ChangeLog row ignored (not resolved: the schema check would re-open a resolved one)');
  assert.strictEqual(dq('DQ-2')[8], 'ignored', 'historical ChangeLog row ignored');
  assert.strictEqual(dq('DQ-4')[8], 'resolved', 'already-resolved row not touched twice (no update sent)');
  assert.strictEqual(dq('DQ-3')[8], 'open', 'the genuine Sets gap stays open for the user');
  assert.ok(/2 ChangeLog-Befunde auf ignoriert gesetzt/.test(msg) && /Sets\/schema_empty_required\/Exercise_ID \(1\)/.test(msg), 'report names the remaining open groups: ' + msg);
  assert.strictEqual(bumps, 1, 'dataVersion bumped once');
  const msg2 = vm.runInContext('menuMaintenance_()', h.ctx);
  assert.ok(/0 Job-Leichen/.test(msg2), 'second run: nothing to do');
  assert.strictEqual(bumps, 1, 'no bump without a change');
});

test('P4-3 menuSeedPrompts wrapper reports the seed result (core covered in prompt_catalog_test, adapter in Api_prompts.gs)', () => {
  const h = harness(seed());
  vm.runInContext('var menuSeedPrompts_ = () => "3 Prompt(s) ergaenzt, 0 aktualisiert, 0 unveraendert.";', h.ctx);
  const msg = /** @type {any} */ (vm.runInContext('menuSeedPrompts()', h.ctx)).result;
  assert.ok(/3 Prompt/.test(msg), String(msg));
  vm.runInContext('var menuSeedPrompts_ = () => "Prompts bereits aktuell: 9 Eintrag/Eintraege stimmen mit dem Code ueberein.";', h.ctx);
  const msg2 = /** @type {any} */ (vm.runInContext('menuSeedPrompts()', h.ctx)).result;
  assert.ok(/bereits aktuell/.test(msg2), String(msg2));
});

test('P3-2 menuSeedConfigDefaults wrapper reports the seed result (core covered in api_settings_test)', () => {
  const h = harness(seed());
  vm.runInContext('var ApiSet_seedDefaults_ = () => ({ seeded: ["ops_retention_days"], existing: ["nl_budget_ms"] });', h.ctx);
  assert.ok(/ops_retention_days/.test(vm.runInContext('menuSeedConfigDefaults_()', h.ctx)));
  vm.runInContext('var ApiSet_seedDefaults_ = () => ({ seeded: [], existing: ["a", "b"] });', h.ctx);
  assert.ok(/2 Default-Keys/.test(vm.runInContext('menuSeedConfigDefaults_()', h.ctx)));
});
