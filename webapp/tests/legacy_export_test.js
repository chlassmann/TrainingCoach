// @ts-check
'use strict';
/**
 * P5 one-way export (docs/webapp/08-migration-plan.md P5, MIG-50/51): LegacyExportCore turns live Sets rows into the legacy training_log.csv shape.
 * (a) round trip on real sessions: log rows -> app rows -> export -> scratch union (log without those days + export) -> tools/training_tools.py
 *     validate / volume / unmapped / last agree with the untouched log; (b) decimal comma quoting, superseded + deleted rows excluded, Datum format,
 *     name resolution through data/exercise_map.csv. Never touches data/training_log.csv (the scratch copy lives in the OS temp dir).
 * Usage: node tests/legacy_export_test.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const LegacyExportCore = require('../server/legacy_export_core.js');

const ROOT = path.join(__dirname, '..', '..', 'fixtures', 'legacy-snapshot');
const LOG = path.join(ROOT, 'data', 'training_log.csv');
/* D196/H1: liest fixtures/legacy-snapshot (lokale Trainingsdaten, bewusst nicht im oeffentlichen Repo) —
   ohne die Daten wird der ganze File sichtbar uebersprungen statt rot zu werden. */
if (!fs.existsSync(LOG)) { console.log('legacy_export_test: skipped (fixtures/legacy-snapshot nicht im Checkout — lokale Daten)'); process.exit(0); }
const LEGACY_COLUMNS = ['Week', 'Day', 'Training_Phase', 'Session_Type', 'Exercise', 'Sets', 'Reps', 'Weight', 'Intensity', 'Rest_Period', 'Notes', 'RPE', 'Datum', 'Gym', 'New_Device', 'Session_Min', 'Readiness'];

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
}

/** Minimal RFC-4180 parser. @param {string} text @returns {string[][]} */
function parseCsv(text) {
  const out = []; let row = []; let cell = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); cell = ''; out.push(row); row = []; }
    else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); out.push(row); }
  return out;
}
/** @param {string[][]} rows */
const quote = (rows) => rows.map((r) => r.map((c) => (/[",\n\r]/.test(c) ? '"' + c.replace(/"/g, '""') + '"' : c)).join(',')).join('\n') + '\n';

const logRows = parseCsv(fs.readFileSync(LOG, 'utf8').replace(/^\uFEFF/, '')).filter((r) => r.length > 1);
const keywordsCsv = fs.readFileSync(path.join(ROOT, 'data', 'exercise_map.csv'), 'utf8').replace(/^\uFEFF/, '');
const keywords = parseCsv(keywordsCsv).slice(1).filter((r) => r.length > 1).map((r) => r[0].toLowerCase());

const isoOf = (/** @type {string} */ de) => { const [d, m, y] = de.split('.'); return `${y}-${m}-${d}`; };
const weekStartOf = (/** @type {string} */ iso) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 2) % 7)); return d.toISOString().slice(0, 10); };
const slug = (/** @type {string} */ s) => 'EX_' + s.toLowerCase().replace(/[^a-z0-9]+/g, '_');

/**
 * Real log rows of the given dates -> app rows (Sets/Sessions/Exercises/Gyms/Readiness) exactly as the app writes them: one row per set, Weight_Raw verbatim.
 * Only rows whose per-set lists match Sets are used (older rows carry plan ranges; they are not app-shaped).
 * @param {string[]} dates TT.MM.JJJJ
 */
function appRowsFromLog(dates) {
  const used = [];
  const sets = []; const readiness = [];
  /** @type {Record<string, any>} */
  const sessions = {};
  /** @type {Record<string, any>} */
  const exercises = {};
  /** @type {Record<string, any>} */
  const gyms = {};
  for (const r of logRows.slice(1)) {
    const rec = /** @type {Record<string, string>} */ (Object.fromEntries(LEGACY_COLUMNS.map((c, i) => [c, r[i]])));
    if (!dates.includes(rec.Datum)) continue;
    const n = Number(rec.Sets); const w = rec.Weight.split(';'); const reps = rec.Reps.split(';');
    const rirs = (rec.Intensity.match(/^RIR\s*(.*)$/) || [])[1];
    const rirList = rirs === undefined ? null : rirs.split(';').map((x) => x.trim());
    if (!(n >= 1) || reps.length !== n || w.length !== n || !rirList || rirList.length !== n || rirList.some((x) => !/^\d+(\.\d+)?$/.test(x))) continue; // ranges like "1-2" are not exact app values
    used.push(rec);
    const iso = isoOf(rec.Datum); const sid = 'SES_' + iso;
    sessions[sid] = { Session_ID: sid, Date: iso, Week_Start: weekStartOf(iso), Session_Type: rec.Session_Type, Gym_ID: rec.Gym ? 'GYM_' + slug(rec.Gym) : '', Block_Week: Number(rec.Week), Status: 'finished', Session_Min: rec.Session_Min ? Number(rec.Session_Min) : '', Readiness_ID: rec.Readiness ? 'RD_' + iso : '' };
    if (rec.Gym) gyms['GYM_' + slug(rec.Gym)] = { Gym_ID: 'GYM_' + slug(rec.Gym), Name: rec.Gym };
    if (rec.Readiness) readiness.push({ Readiness_ID: 'RD_' + iso, Date: iso, Session_ID: sid, Code: rec.Readiness });
    exercises[slug(rec.Exercise)] = { Exercise_ID: slug(rec.Exercise), Name_Canonical: rec.Exercise, Name_DE: '' };
    const slot = 'SL_' + iso + '_' + slug(rec.Exercise);
    for (let i = 0; i < n; i++) {
      sets.push({ Set_ID: `S_${slot}_${i + 1}`, Granularity: 'set', Session_ID: sid, Slot_ID: slot, Date: iso, Week_Start: weekStartOf(iso), Exercise_ID: slug(rec.Exercise), Exercise_Typed: rec.Exercise, Set_No: i + 1,
        Exercise_Order: used.length, Role: 'work', Status: 'done', Weight_Raw: w[i], Weight_Kg: Number(w[i].replace(',', '.')), Weight_Parse: 'ok', Reps: reps[i], RIR: Number(rirList[i]),
        RPE: '', New_Device: rec.New_Device === 'ja', Hard_Set: Number(rirList[i]) <= 4, Block_Week: Number(rec.Week), Notes: i === 0 ? rec.Notes : '', Rest_Raw: '' });
    }
  }
  return { used, sets, sessions: Object.values(sessions), exercises: Object.values(exercises), gyms: Object.values(gyms), readiness };
}

/** @param {string[]} args @param {string} root scratch root holding tools/ and data/ */
function runTool(root, args) {
  const r = spawnSync('python', ['-I', path.join(root, 'tools', 'training_tools.py'), ...args], { encoding: 'utf8' });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
}
/** Scratch copy of tools + map + log (without the rows that were turned into app rows) + export file appended; the real log is never written. @param {string[]} dropDates @param {string} exportCsv */
function scratchUnion(dropDates, exportCsv) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-export-'));
  fs.mkdirSync(path.join(root, 'tools')); fs.mkdirSync(path.join(root, 'data'));
  fs.copyFileSync(path.join(ROOT, 'tools', 'training_tools.py'), path.join(root, 'tools', 'training_tools.py'));
  fs.copyFileSync(path.join(ROOT, 'data', 'exercise_map.csv'), path.join(root, 'data', 'exercise_map.csv'));
  const usedKeys = new Set(src.used.map((u) => u.Datum + '|' + u.Exercise));
  const kept = logRows.filter((r, i) => i === 0 || !(dropDates.includes(r[12]) && usedKeys.has(r[12] + '|' + r[4])));
  const exp = parseCsv(exportCsv).slice(1);
  fs.writeFileSync(path.join(root, 'data', 'training_log.csv'), quote([...kept, ...exp]));
  return root;
}

const DATES = ['09.11.2026', '10.11.2026', '11.11.2026'];
const realBefore = fs.readFileSync(LOG);
const src = appRowsFromLog(DATES);
const exportInput = () => ({ sets: src.sets, sessions: src.sessions, exercises: src.exercises, gyms: src.gyms, readiness: src.readiness, keywords });

test('fixture: the real log has app-shaped rows on the chosen days', () => {
  assert.ok(src.used.length >= 6, 'rows used: ' + src.used.length);
});

test('round trip: export has the legacy header, one row per exercise and session, validate passes on the union', () => {
  const res = LegacyExportCore.legacyExport(exportInput());
  const rows = parseCsv(res.csv);
  assert.deepStrictEqual(rows[0], LEGACY_COLUMNS);
  assert.strictEqual(rows.length - 1, src.used.length);
  const root = scratchUnion(DATES, res.csv);
  const v = runTool(root, ['validate']);
  assert.strictEqual(v.code, 0, v.out);
  const u = runTool(root, ['unmapped']);
  assert.strictEqual(u.code, 0, u.out);
});

test('round trip: volume of every touched week is identical on the union and on the untouched log', () => {
  const res = LegacyExportCore.legacyExport(exportInput());
  const root = scratchUnion(DATES, res.csv);
  const orig = fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-orig-'));
  fs.mkdirSync(path.join(orig, 'tools')); fs.mkdirSync(path.join(orig, 'data'));
  for (const f of ['tools/training_tools.py', 'data/exercise_map.csv', 'data/training_log.csv']) fs.copyFileSync(path.join(ROOT, f), path.join(orig, f));
  for (const d of DATES) {
    const a = runTool(root, ['volume', d]); const b = runTool(orig, ['volume', d]);
    assert.strictEqual(a.code, 0, a.out);
    assert.strictEqual(a.out, b.out, `volume ${d}`);
  }
});

test('round trip: `last` finds the exported sets with the same weights, reps, RIR and gym as the original rows', () => {
  const res = LegacyExportCore.legacyExport(exportInput());
  const root = scratchUnion(DATES, res.csv);
  const orig = fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-orig-'));
  fs.mkdirSync(path.join(orig, 'tools')); fs.mkdirSync(path.join(orig, 'data'));
  for (const f of ['tools/training_tools.py', 'data/exercise_map.csv', 'data/training_log.csv']) fs.copyFileSync(path.join(ROOT, f), path.join(orig, f));
  for (const rec of src.used) {
    const a = runTool(root, ['last', rec.Exercise, '--gym', rec.Gym || 'x']); const b = runTool(orig, ['last', rec.Exercise, '--gym', rec.Gym || 'x']);
    // Notes/RPE may differ (RPE is derived from RIR); compare date, gym, sets x reps @ weight, intensity of the line for this day
    const pick = (/** @type {string} */ t) => t.split('\n').filter((l) => l.startsWith(rec.Datum)).map((l) => l.split(' | ').slice(0, 5).join(' | '));
    assert.deepStrictEqual(pick(a.out), pick(b.out), rec.Exercise);
  }
});

test('the real training_log.csv is never touched', () => {
  assert.ok(realBefore.equals(fs.readFileSync(LOG)));
});

/** @param {Record<string, any>} o */
const S = (o) => ({ Granularity: 'set', Session_ID: 'SES-1', Slot_ID: 'SL1', Date: '2026-11-13', Week_Start: '2026-11-13', Exercise_ID: 'EX_bench', Exercise_Typed: 'Barbell Bench Press', Role: 'work', Status: 'done', Weight_Parse: 'ok', Block_Week: 5, ...o });
const EX = [{ Exercise_ID: 'EX_bench', Name_Canonical: 'Barbell Bench Press', Name_DE: 'Bankdrücken' }];
const SES = [{ Session_ID: 'SES-1', Date: '2026-11-13', Session_Type: 'Pull', Gym_ID: 'GYM_a', Block_Week: 5, Status: 'finished', Session_Min: 48, Readiness_ID: 'RD1' }];
const GYM = [{ Gym_ID: 'GYM_a', Name: 'Sportpark Elz' }];
const RD = [{ Readiness_ID: 'RD1', Session_ID: 'SES-1', Code: 'B2' }];
/** @param {any[]} sets @param {any=} extra */
const base = (sets, extra) => LegacyExportCore.legacyExport({ sets, sessions: SES, exercises: EX, gyms: GYM, readiness: RD, keywords, ...(extra || {}) });
const dataRows = (/** @type {{csv:string}} */ r) => parseCsv(r.csv).slice(1).map((c) => Object.fromEntries(LEGACY_COLUMNS.map((k, i) => [k, c[i]])));

test('decimal comma: weights with comma are quoted, lists use ";", single values stay plain', () => {
  const r = base([S({ Set_ID: 'a', Set_No: 1, Weight_Raw: '62,5', Weight_Kg: 62.5, Reps: 8, RIR: 2 }), S({ Set_ID: 'b', Set_No: 2, Weight_Raw: '60', Weight_Kg: 60, Reps: 9, RIR: 1 })]);
  assert.ok(r.csv.includes('"62,5;60"'), r.csv);
  const [row] = dataRows(r);
  assert.deepStrictEqual([row.Sets, row.Reps, row.Weight, row.Intensity], ['2', '8;9', '62,5;60', 'RIR 2;1']);
  const r1 = base([S({ Set_ID: 'a', Set_No: 1, Weight_Raw: '60', Weight_Kg: 60, Reps: 8, RIR: 2 })]);
  assert.strictEqual(dataRows(r1)[0].Weight, '60');
});

test('decimal point input (Weight_Raw 62.5) is exported with a comma; free text weight stays verbatim', () => {
  const r = base([S({ Set_ID: 'a', Set_No: 1, Weight_Raw: '62.5', Weight_Kg: 62.5, Reps: 8, RIR: 2 }), S({ Set_ID: 'b', Set_No: 2, Weight_Raw: 'Stufe 7', Weight_Kg: '', Weight_Parse: 'text', Reps: 8, RIR: 2 })]);
  assert.strictEqual(dataRows(r)[0].Weight, '62,5;Stufe 7');
});

test('Datum is TT.MM.JJJJ, Day is the German weekday, Week is n.0, Session meta (gym, minutes, readiness, device) is joined', () => {
  const [row] = dataRows(base([S({ Set_ID: 'a', Set_No: 1, Weight_Raw: '60', Weight_Kg: 60, Reps: 8, RIR: 2, New_Device: true })]));
  assert.deepStrictEqual([row.Datum, row.Day, row.Week, row.Gym, row.Session_Min, row.Readiness, row.New_Device, row.Session_Type, row.Training_Phase],
    ['13.11.2026', 'Freitag', '5.0', 'Sportpark Elz', '48', 'B2', 'ja', 'Pull', 'Block 1']);
});

test('superseded rows are replaced by their correction, deleted sets (skip row with Supersedes_ID) vanish, plain skips and warmups are not counted', () => {
  const sets = [
    S({ Set_ID: 'a', Set_No: 1, Weight_Raw: '60', Weight_Kg: 60, Reps: 8, RIR: 2 }),
    S({ Set_ID: 'a2', Set_No: 1, Weight_Raw: '62,5', Weight_Kg: 62.5, Reps: 8, RIR: 2, Supersedes_ID: 'a' }),
    S({ Set_ID: 'b', Set_No: 2, Weight_Raw: '60', Weight_Kg: 60, Reps: 7, RIR: 1 }),
    S({ Set_ID: 'b2', Set_No: 2, Status: 'skipped', Weight_Raw: '', Reps: '', RIR: '', Supersedes_ID: 'b', Notes: 'gelöscht' }),
    S({ Set_ID: 'c', Set_No: 3, Status: 'skipped', Weight_Raw: '', Reps: '', RIR: '' }),
    S({ Set_ID: 'w', Set_No: 0, Role: 'warmup', Weight_Raw: '20', Weight_Kg: 20, Reps: 10, RIR: '' }),
    S({ Set_ID: 'd', Set_No: 4, Weight_Raw: '60', Weight_Kg: 60, Reps: 6, RIR: 1 }),
  ];
  const rows = dataRows(base(sets));
  assert.strictEqual(rows.length, 1);
  assert.deepStrictEqual([rows[0].Sets, rows[0].Reps, rows[0].Weight, rows[0].Intensity], ['2', '8;6', '62,5;60', 'RIR 2;1']);
});

test('a second correction (chain a -> a2 -> a3) leaves only the latest row; a fully deleted exercise yields no row', () => {
  const chain = [S({ Set_ID: 'a', Set_No: 1, Weight_Raw: '60', Reps: 8, RIR: 2 }), S({ Set_ID: 'a2', Set_No: 1, Weight_Raw: '61', Reps: 8, RIR: 2, Supersedes_ID: 'a' }), S({ Set_ID: 'a3', Set_No: 1, Weight_Raw: '62', Reps: 8, RIR: 2, Supersedes_ID: 'a2' })];
  assert.strictEqual(dataRows(base(chain))[0].Weight, '62');
  const gone = [S({ Set_ID: 'a', Set_No: 1, Weight_Raw: '60', Reps: 8, RIR: 2 }), S({ Set_ID: 'a2', Set_No: 1, Status: 'skipped', Weight_Raw: '', Reps: '', RIR: '', Supersedes_ID: 'a' })];
  assert.strictEqual(dataRows(base(gone)).length, 0);
});

test('legacy_exercise rows (already in training_log.csv) are not exported; a `since` date limits the export to newer sessions', () => {
  const legacy = S({ Set_ID: 'L', Granularity: 'legacy_exercise', Sets_Count: 3, Weight_Raw: '60', Reps: '8', RIR: '' });
  assert.strictEqual(dataRows(base([legacy])).length, 0);
  const sets = [S({ Set_ID: 'a', Set_No: 1, Weight_Raw: '60', Reps: 8, RIR: 2 })];
  assert.strictEqual(dataRows(base(sets, { since: '2026-11-14' })).length, 0);
  assert.strictEqual(dataRows(base(sets, { since: '2026-11-13' })).length, 1);
});

test('unknown RIR is exported as "-" per set (counts as hard in tools/training_tools.py); all-empty RIR leaves Intensity empty', () => {
  const some = dataRows(base([S({ Set_ID: 'a', Set_No: 1, Weight_Raw: '60', Reps: 8, RIR: 2 }), S({ Set_ID: 'b', Set_No: 2, Weight_Raw: '60', Reps: 8, RIR: '' })]))[0];
  assert.strictEqual(some.Intensity, 'RIR 2;-');
  const none = dataRows(base([S({ Set_ID: 'a', Set_No: 1, Weight_Raw: '60', Reps: 8, RIR: '' })]))[0];
  assert.strictEqual(none.Intensity, '');
});

test('exercise name: Typed name if the legacy map knows it, else canonical, else DE; nothing mapped -> warning, row kept with the typed name', () => {
  /** @param {string} t @param {any=} ex */
  const typed = (t, ex) => base([S({ Set_ID: 'a', Set_No: 1, Weight_Raw: '60', Reps: 8, RIR: 2, Exercise_Typed: t })], ex ? { exercises: ex } : undefined);
  assert.strictEqual(dataRows(typed('Schulterdrücken KH'))[0].Exercise, 'Schulterdrücken KH');
  const r2 = typed('qqq zzz');
  assert.strictEqual(dataRows(r2)[0].Exercise, 'Barbell Bench Press');
  const r3 = typed('qqq zzz', [{ Exercise_ID: 'EX_bench', Name_Canonical: 'xyzzy', Name_DE: 'Bankdrücken' }]);
  assert.strictEqual(dataRows(r3)[0].Exercise, 'Bankdrücken');
  const r4 = typed('qqq zzz', [{ Exercise_ID: 'EX_bench', Name_Canonical: 'xyzzy', Name_DE: '' }]);
  assert.strictEqual(dataRows(r4)[0].Exercise, 'qqq zzz');
  assert.ok(r4.warnings.some((/** @type {string} */ w) => /qqq zzz/.test(w)), r4.warnings.join('|'));
});

test('Sets column is always numeric (Top-Set/Back-off structure goes to Notes), weeks without Block_Week export a valid n.0 and a warning', () => {
  const r = base([S({ Set_ID: 'a', Set_No: 1, Role: 'top', Weight_Raw: '60', Reps: 5, RIR: 1, Block_Week: '' }), S({ Set_ID: 'b', Set_No: 2, Role: 'backoff', Weight_Raw: '55', Reps: 8, RIR: 2, Block_Week: '' })],
    { sessions: [{ ...SES[0], Block_Week: '' }] });
  const [row] = dataRows(r);
  assert.strictEqual(row.Sets, '2');
  assert.match(row.Week, /^\d+\.0$/);
  assert.ok(r.warnings.length >= 1);
  assert.match(row.Notes, /Top-Set/);
});

test('notes with comma, quote and newline survive a CSV round trip; formula-like cell text is not altered (legacy CSV is read by Python only)', () => {
  const nasty = 'Satz "1", leicht\nzweite Zeile';
  const [row] = dataRows(base([S({ Set_ID: 'a', Set_No: 1, Weight_Raw: '60', Reps: 8, RIR: 2, Notes: nasty })]));
  assert.ok(row.Notes.includes(nasty));
});

test('export is deterministic and sorted by Datum, then exercise order', () => {
  const sets = [S({ Set_ID: 'x', Slot_ID: 'SL2', Exercise_Order: 2, Exercise_Typed: 'Leg Press', Set_No: 1, Weight_Raw: '80', Reps: 8, RIR: 2 }), S({ Set_ID: 'y', Slot_ID: 'SL1', Exercise_Order: 1, Set_No: 1, Weight_Raw: '60', Reps: 8, RIR: 2 })];
  const a = base(sets); const b = base([...sets].reverse());
  assert.strictEqual(a.csv, b.csv);
  assert.deepStrictEqual(dataRows(a).map((r) => r.Exercise), ['Barbell Bench Press', 'Leg Press']);
});

test('fileName(date) is app_export_<date>.csv', () => {
  assert.strictEqual(LegacyExportCore.fileName('2026-11-14'), 'app_export_2026-11-14.csv');
});

test('adapter: only fixed-argument public entries (pitfall P22), writes via createFile into exports, never the legacy log', () => {
  const gs = fs.readFileSync(path.join(__dirname, '..', 'server', 'Api_export.gs'), 'utf8');
  const pub = [...gs.matchAll(/^function\s+([A-Za-z0-9_]+)\s*\(([^)]*)\)/gm)].filter((m) => !m[1].endsWith('_'));
  assert.deepStrictEqual(pub.map((m) => m[1] + '(' + m[2].trim() + ')'), ['export_legacy_csv()']);
  assert.ok(/createFile\(name, res\.csv/.test(gs) && !/training_log/.test(gs.replace(/\/\/.*$/gm, '')), 'writes a new file, no reference to training_log in code');
});

test('review: planned/open rows are not exported as sets; a set without Sessions row warns; own RPE survives without RIR', () => {
  const planned = [S({ Set_ID: 'a', Set_No: 1, Weight_Raw: '60', Reps: 8, RIR: 2 }), S({ Set_ID: 'p', Set_No: 2, Status: 'planned', Weight_Raw: '', Reps: '', RIR: '' })];
  assert.strictEqual(dataRows(base(planned))[0].Sets, '1');
  const orphan = base([S({ Set_ID: 'a', Session_ID: 'SES-GONE', Set_No: 1, Weight_Raw: '60', Reps: 8, RIR: 2 })]);
  assert.ok(orphan.warnings.some((/** @type {string} */ w) => /Sessions/.test(w)), orphan.warnings.join('|'));
  assert.strictEqual(dataRows(base([S({ Set_ID: 'a', Set_No: 1, Weight_Raw: '60', Reps: 8, RIR: '', RPE: '8' })]))[0].RPE, '8');
});

test('review: a substitution in one slot and unplanned sets without IDs never merge into one row under the first name', () => {
  const sub = dataRows(base([S({ Set_ID: 'a', Set_No: 1, Weight_Raw: '60', Reps: 8, RIR: 2 }), S({ Set_ID: 'b', Set_No: 2, Exercise_ID: 'EX_other', Exercise_Typed: 'Cable Fly', Weight_Raw: '20', Reps: 12, RIR: 2 })]));
  assert.strictEqual(sub.length, 2, 'two exercises, two rows');
  const blank = dataRows(base([S({ Set_ID: 'a', Set_No: 1, Slot_ID: '', Exercise_ID: '', Exercise_Typed: 'Foo Curl', Status: 'unplanned', Weight_Raw: '10', Reps: 8, RIR: 2 }), S({ Set_ID: 'b', Set_No: 1, Slot_ID: '', Exercise_ID: '', Exercise_Typed: 'Bar Press', Status: 'unplanned', Weight_Raw: '20', Reps: 8, RIR: 2 })]));
  assert.strictEqual(blank.length, 2, 'two typed names, two rows');
});

if (failed) { console.log(failed + ' legacy export test(s) FAILED'); process.exit(1); }
console.log('legacy export tests OK');
