// @ts-check
// Pitfall "generated files go stale": webapp/schema/kit/* must equal build_kit.js output (rerun `node webapp/schema/build_kit.js`).
const fs = require('fs'), path = require('path'), assert = require('assert');
const { build } = require('../schema/build_kit');
const kitDir = path.join(__dirname, '..', 'schema', 'kit');

const norm = (/** @type {string} */ s) => s.replace(/\r\n/g, '\n');
/** @param {Record<string,string>} files @param {string} dir @returns {string[]} names that differ */
function stale(files, dir) {
  return Object.keys(files).filter(n => !fs.existsSync(path.join(dir, n)) || norm(fs.readFileSync(path.join(dir, n), 'utf8')) !== norm(files[n]));
}

assert.deepStrictEqual(stale(build(), kitDir), [], 'kit/ veraltet: node webapp/schema/build_kit.js');
// the guard must fail on a planted change
const planted = build();
planted['Code.gs'] += '\n// planted';
assert.deepStrictEqual(stale(planted, kitDir), ['Code.gs'], 'guard must detect a changed Code.gs');
console.log('kit_fresh_test: ok');
