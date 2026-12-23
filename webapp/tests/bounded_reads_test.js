// @ts-check
'use strict';

// P2-4: static guard for the "never a full-sheet read" doctrine (MIG-03). Every ApiJobs_readTable_ call must pass a bound
// that is not Math.max(<sheet>.getLastRow(), 1) (an unbounded full read), and getDataRange()/full-column reads are limited to
// the allowlisted admin/diagnostic/retention paths whose semantics genuinely need the whole tab.

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const SERVER = path.join(__dirname, '../server');

// Files where full-tab reads are deliberate and documented (admin/diagnostic/retention/import, not a per-request path).
const ALLOWED_FULL_READS = new Set([
  'Admin_menu.gs', // menu diagnostics
  'Api_schema_check.gs', // admin schema checker reads every tab by design
  'Api_retention.gs', // retention must scan the whole tab to find expired rows
  'Crosscheck.gs', // offline diagnostic
  'catalog_load.gs', // catalog import: upsert needs the whole existing catalog (rare, owner-triggered)
  'Api_outlook.gs' // ApiOut_table_: full tab on purpose — history rows matter for the tab-level baseRev (documented at the function)
]);

/** @param {string} file @returns {string} */
function read(file) {
  return fs.readFileSync(path.join(SERVER, file), 'utf8');
}

{
  const files = fs.readdirSync(SERVER).filter((f) => f.endsWith('.gs'));
  assert.ok(files.length > 10, 'found the server files');
  /** @type {string[]} */
  const violations = [];
  const unbounded = /ApiJobs_readTable_\(\s*(\w+)\s*,\s*Math\.max\(\s*\1\.getLastRow\(\)\s*,\s*1\s*\)(?!.*FULL-OK)/g;
  const dataRange = /getDataRange\(\)/g;
  for (const file of files) {
    const src = read(file);
    if (ALLOWED_FULL_READS.has(file)) continue;
    let m;
    while ((m = unbounded.exec(src))) {
      // FULL-OK: explicit inline opt-in with a reason (kept on the same line so the scan sees it)
      const lineEnd = src.indexOf('\n', m.index);
      const line = src.slice(src.lastIndexOf('\n', m.index) + 1, lineEnd < 0 ? undefined : lineEnd);
      if (line.includes('FULL-OK:')) continue;
      violations.push(file + ': unbounded ApiJobs_readTable_ at char ' + m.index);
    }
    while ((m = dataRange.exec(src))) violations.push(file + ': getDataRange() at char ' + m.index);
  }
  assert.deepStrictEqual(violations, [], 'unbounded sheet reads outside the allowlist:\n' + violations.join('\n'));
}

{
  // Api_learning reads every tab through the window map — the map must cover each tab it declares.
  const src = read('Api_learning.gs');
  const tabsMatch = /var API_LEARNING_TABS = \[([^\]]+)\]/.exec(src);
  assert.ok(tabsMatch, 'API_LEARNING_TABS found');
  const tabs = tabsMatch[1].split(',').map((s) => s.trim().replace(/^'|'$/g, ''));
  assert.ok(tabs.length >= 18, 'learning tabs present');
  for (const tab of tabs) assert.ok(src.indexOf(tab + ': ') >= 0 || tab === 'ChangeLog', 'API_LEARNING_TAB_LIMITS covers ' + tab);
  assert.ok(!tabs.includes('ChangeLog'), 'ChangeLog is not pre-read (flush re-reads it bounded)');
}

console.log('bounded_reads_test: ok');
