// @ts-check
'use strict';
/**
 * MIG-22: runs volumeWeek over the frozen real training log and compares with the Python oracle
 * (golden/volume_real_log.json, generated from tools/training_tools.py volume()).
 * The adapter (log row -> volumeWeek input) lives here; semantics mirror tools/training_tools.py
 * read_log/load_map/match_exercise/hard_sets. Usage: node webapp/tests/check_volume_real_log.js
 */
const fs = require('fs');
const path = require('path');
const { volumeWeek } = require('../rules/volumeWeek.js');

const G = path.join(__dirname, 'golden');
const TOL = 1e-6;

/** Minimal RFC-4180 CSV parser (quotes, doubled quotes, embedded newlines). @param {string} text @returns {string[][]} */
function parseCsv(text) {
  const out = []; let row = []; let cell = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = ''; out.push(row); row = [];
    } else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); out.push(row); }
  return out;
}

const read = (/** @type {string} */ f) => fs.readFileSync(path.join(G, f), 'utf8').replace(/^\uFEFF/, '');
const log = parseCsv(read('inputs/training_log.csv'));
const header = /** @type {string[]} */ (log.shift());
const col = (/** @type {string} */ name) => header.indexOf(name);
const mapRows = parseCsv(read('inputs/exercise_map.csv'));
const mh = /** @type {string[]} */ (mapRows.shift());
const splitG = (/** @type {string} */ v) => (v || '').split(';').map((s) => s.trim()).filter(Boolean);
const keywords = mapRows.filter((r) => r.length > 1).map((r) => ({
  kw: r[mh.indexOf('keyword')].toLowerCase(), direct: splitG(r[mh.indexOf('direct')]), indirect: splitG(r[mh.indexOf('indirect')]),
}));
const matchExercise = (/** @type {string} */ name) => keywords.find((k) => name.toLowerCase().includes(k.kw));

const norm = (/** @type {string} */ s) => s.trim().replace(/\s+/g, ' ').toLowerCase();
const isoDate = (/** @type {string} */ de) => { const [d, m, y] = de.trim().split('.'); return `${y}-${m}-${d}`; };

// ---- adapter: log rows -> volumeWeek input ----
/** @type {Record<string, string>} */
const aliasMap = {};
/** @type {Record<string, any>} */
const exerciseMap = {}; const rows = [];
let n = 0;
for (const r of log) {
  const name = r[col('Exercise')];
  const date = isoDate(r[col('Datum')]);
  const m = matchExercise(name);
  if (m) {
    const id = 'EX:' + norm(name);
    aliasMap[norm(name)] = id;
    exerciseMap[id] = { direct: m.direct, indirect: m.indirect };
  }
  const setsStr = r[col('Sets')].trim();
  const sets = /^\d+(-\d+)?$/.test(setsStr) ? parseInt(setsStr.split('-')[0], 10) : 0; // lower bound, invalid -> 0
  const im = /^\s*RIR(.*)$/i.exec(r[col('Intensity')] || '');
  const parts = im ? im[1].split(';').slice(0, sets) : [];
  if (sets === 0) { // keep the row so an unmapped name is still listed
    rows.push({ Set_ID: 'R' + n++, Granularity: 'legacy_exercise', Date: date, Exercise_Typed: name, Sets_Count: 0, Role: 'work', Status: 'done', RIR: null });
    continue;
  }
  for (let i = 0; i < sets; i++) {
    const v = i < parts.length ? /\d+/.exec(parts[i]) : null; // range '4-6' -> lower bound; none -> hard
    rows.push({ Set_ID: 'R' + n++, Granularity: 'set', Date: date, Exercise_Typed: name, Set_No: i + 1, Role: 'work', Status: 'done', RIR: v ? parseInt(v[0], 10) : null });
  }
}

const oracle = JSON.parse(read('volume_real_log.json'));
const hw = JSON.parse(read('hand_written/volumeWeek.json'));
const params = { ...hw.cases[0].input.params, ...oracle.params }; // seed values; oracle values win

let ok = 0; const bad = [];
for (const w of oracle.weeks) {
  const out = volumeWeek({ rows, aliasMap, exerciseMap, weekStart: w.week_start }, params);
  const fails = [];
  for (const g of new Set([...Object.keys(w.volume), ...Object.keys(out.byGroup)])) {
    const a = out.byGroup[g] || 0, b = w.volume[g] || 0;
    if (Math.abs(a - b) > TOL) fails.push(`${g}: got ${a}, oracle ${b}`);
  }
  const key = (/** @type {any[]} */ t) => t.join('|');
  const got = out.flags.filter((f) => f.type === 'group_over_session_cap' && params.core_groups.includes(f.group))
    .map((f) => [f.date, f.group, f.value]);
  const want = w.cap_violations.map((/** @type {any[]} */ [d, g, v]) => [d, g, v]);
  const gk = got.map(key).sort(), wk = want.map(key).sort();
  if (gk.join(';') !== wk.join(';')) fails.push(`cap violations: got ${JSON.stringify(got)}, oracle ${JSON.stringify(want)}`);
  if (JSON.stringify(out.unmapped) !== JSON.stringify([...w.unmapped].sort())) fails.push(`unmapped: got ${JSON.stringify(out.unmapped)}, oracle ${JSON.stringify(w.unmapped)}`);
  if (fails.length) bad.push(`${w.week_start}: ${fails.join('; ')}`); else ok++;
}
console.log(bad.join('\n'));
console.log(`${ok}/${oracle.weeks.length} weeks match the oracle`);
process.exitCode = bad.length ? 1 : 0;
