// Regression tests for rule code embedded in the mock-ups. No dependencies: node mockups/tests/rules.test.cjs
// The functions are extracted from the real HTML via marker comments (// @@name-begin ... // @@name-end),
// so the test exercises the shipped code, not a copy.
const fs = require('fs'), path = require('path'), assert = require('assert');
const dir = path.resolve(__dirname, '..');
function extract(file, name) {
  const s = fs.readFileSync(path.join(dir, file), 'utf8');
  const a = s.indexOf('// @@' + name + '-begin'), b = s.indexOf('// @@' + name + '-end');
  assert(a >= 0 && b > a, 'marker ' + name + ' missing in ' + file);
  return s.slice(a, b);
}
let pass = 0, fail = 0;
const t = (n, f) => { try { f(); pass++; } catch (e) { fail++; console.log('FAIL ' + n + ': ' + e.message); } };

// --- Safety keyword filter (scr-app.html) ---
const SAFE = new Function(extract('scr-app.html', 'SAFE') + '; return SAFE;')();
for (const v of ['Schulterschmerzen', 'Knieschmerzen', 'Rückenschmerzen', 'Herzrasen', 'Schwellung im Knie', 'Knie blockiert',
  'Druck auf die Brust', 'Druck auf der Brust', 'Schulter zwickt', 'pain', 'Ich habe Fieber', 'mir ist schwindelig', 'tut weh', 'zieht im Rücken',
  'Brustschmerzen', 'Übelkeit', 'Kribbeln im Arm', 'ich bin krank', 'Atemnot', 'Beinahe Ohnmacht', 'knee hurts', 'feel sick', 'my hand is numb', 'sore elbow'])
  t('triggers: ' + v, () => assert(SAFE.test(v), 'should trigger'));
for (const v of ['Brustpresse belegt?', 'Bank ist belegt', 'Welche Übung statt Kniebeuge?', 'Wie viele Sätze Seitheben?', 'Presse frei', 'Absorb'])
  t('no trigger: ' + v, () => assert(!SAFE.test(v), 'should not trigger'));

// --- parseWeight (scr-session-runner.html) ---
const parseWeight = new Function(extract('scr-session-runner.html', 'parseWeight') + '; return parseWeight;')();
const cases = [['57,5 kg', 'ok', 57.5], ['62,5', 'ok', 62.5], ['-20', 'negative', -20], ['-', 'empty', null], ['–', 'empty', null],
  ['-0', 'empty', null], ['', 'empty', null], ['2x20', 'multi', null], ['Stufe 7', 'text', null], ['KG', 'text', null], ['600', 'text', null], ['-150', 'text', null]];
for (const [i, k, v] of cases) t('parseWeight "' + i + '"', () => { const r = parseWeight(i); assert.strictEqual(r.k, k); assert.strictEqual(r.v, v); });

// --- finish-sheet trigger (scr-session-runner.html) ---
const finishDue = new Function(extract('scr-session-runner.html', 'checkFinish') + '; return finishDue;')();
const mk = (n, done) => ({ sets: Array.from({ length: n }, (_, i) => ({ done: i < done })) });
t('finish: earlier open, last set active -> no', () => assert(!finishDue([mk(3, 1), mk(2, 1)])));
t('finish: earlier done, last set active -> yes', () => assert(finishDue([mk(3, 3), mk(2, 1)])));
t('finish: earlier done, last not yet at last set -> no', () => assert(!finishDue([mk(3, 3), mk(3, 0)])));
t('finish: 1-set last exercise, earlier done -> yes', () => assert(finishDue([mk(3, 3), mk(1, 0)])));
t('finish: last completed or skipped -> yes', () => assert(finishDue([mk(3, 3), mk(2, 2)])));

console.log((fail ? 'FAILED' : 'OK') + ': ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
