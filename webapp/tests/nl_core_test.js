// @ts-check
'use strict';

/** E-2.2 NL input core (server/nl_core.js): acceptance tests with a fake gateway. Usage: node tests/nl_core_test.js */

const assert = require('assert');

const NlCore = require('../server/nl_core.js');
const ProposalCore = require('../server/proposal_core.js');

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n  ' + (e && /** @type {Error} */ (e).message)); }
}

const KW = { stems_substring: ['schmerz'], stems_boundary: ['weh'], phrases: ['starke schmerzen'] };

/** Fake gateway: answers per input text, records every call (safety-first must never call it). @param {Record<string,any>} answers */
function fakeGateway(answers) {
  /** @type {string[]} */
  const calls = [];
  const gw = (/** @type {string} */ text) => { calls.push(text); return answers[text]; };
  return { gw, calls };
}

const OLD_RULES = [
  { Rule_ID: 'PR_001', Priority: 'hard', Rule_Type: 'pairing', Scope_Type: 'superset', Scope_Value: 'Beinpresse/Kniebeuge', Rule_Json: { neverWith: ['Beinpresse', 'Kniebeuge'] }, Text_DE: 'Beinpresse und Kniebeuge nie im selben Supersatz', Active: true },
  { Rule_ID: 'PR_003', Priority: 'soft', Rule_Type: 'require', Scope_Type: 'exercise', Scope_Value: 'Seitheben', Rule_Json: { requires: 'Kurzhantel' }, Text_DE: 'Kurzhantel im Supersatz', Active: true },
];

const ANSWERS = {
  'Seitheben künftig immer mit Kabel': {
    class: 'rule_preference', confidence: 0.95, diff: ['Neue Regel: Seitheben nur mit Kabel'],
    after: 'Seitheben nur mit Kabel',
    rule: { Rule_ID: 'PR_010', Priority: 'soft', Rule_Type: 'require', Scope_Type: 'exercise', Scope_Value: 'Seitheben', Rule_Json: { requires: 'Kabel' }, Text_DE: 'Seitheben künftig immer mit Kabel' },
  },
  'Kombiniere Bizeps mit Waden': {
    class: 'combination', confidence: 0.9, diff: ['Heute: Bizeps-Curl + Wadenheben als Supersatz'],
    after: 'Bizeps-Curl + Wadenheben als Supersatz',
  },
  'Regel: Beinpresse nie vor Kniebeuge': {
    class: 'rule_preference', confidence: 0.92, diff: ['Neue Regel: Beinpresse nie vor Kniebeuge'],
    after: 'Beinpresse nie vor Kniebeuge',
    rule: { Rule_ID: 'PR_011', Priority: 'soft', Rule_Type: 'order', Scope_Type: 'exercise', Scope_Value: 'Beinpresse', Rule_Json: { neverBefore: 'Kniebeuge' }, Text_DE: 'Beinpresse nie vor Kniebeuge' },
  },
};

test('NL_SCHEMA: class enum exactly rule_preference|session_edit|combination|question', () => {
  assert.deepStrictEqual(NlCore.NL_SCHEMA.schema.properties.class.enum, ['rule_preference', 'session_edit', 'combination', 'question']);
  assert.deepStrictEqual(NlCore.NL_SCHEMA.schema.required, ['class', 'confidence', 'diff']);
});

test('Beispielsatz 1 "Seitheben künftig immer mit Kabel" -> rule_preference + deutscher Diff + Supersedes PR_003', () => {
  const g = fakeGateway(ANSWERS);
  const r = NlCore.handleInput({ text: 'Seitheben künftig immer mit Kabel', keywords: KW, oldRules: OLD_RULES }, { gateway: g.gw });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.classification.class, 'rule_preference');
  assert.deepStrictEqual(r.diff, ['Neue Regel: Seitheben nur mit Kabel, ersetzt PR_003 [Kurzhantel im Supersatz]']);
  assert.strictEqual(r.rule.Rule_Type, 'require');
  assert.strictEqual(r.rule.Scope_Type, 'exercise');
  assert.deepStrictEqual(r.supersede.supersedes, ['PR_003']);
  const append = r.supersede.writes.find((/** @type {any} */ w) => w.op === 'append');
  const upd = r.supersede.writes.find((/** @type {any} */ w) => w.op === 'update');
  assert.strictEqual(append.row.Supersedes, 'PR_003');
  assert.strictEqual(append.row.Source, 'proposal');
  assert.strictEqual(upd.key, 'PR_003');
  assert.strictEqual(upd.values.Active, false); // alte Zeile bleibt als History stehen (kein Delete)
  assert.strictEqual(g.calls.length, 1);
});

test('Beispielsatz 2 "Kombiniere Bizeps mit Waden" -> combination (Pairing/Supersatz) mit Diff-Text', () => {
  const g = fakeGateway(ANSWERS);
  const r = NlCore.handleInput({ text: 'Kombiniere Bizeps mit Waden', keywords: KW, oldRules: OLD_RULES }, { gateway: g.gw });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.classification.class, 'combination');
  assert.deepStrictEqual(r.diff, ['Heute: Bizeps-Curl + Wadenheben als Supersatz']);
});

test('Beispielsatz 3 "Regel: Beinpresse nie vor Kniebeuge" -> rule_preference (order), Rule_Json valide', () => {
  const g = fakeGateway(ANSWERS);
  const r = NlCore.handleInput({ text: 'Regel: Beinpresse nie vor Kniebeuge', keywords: KW, oldRules: OLD_RULES }, { gateway: g.gw });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.classification.class, 'rule_preference');
  assert.deepStrictEqual(r.diff, ['Neue Regel: Beinpresse nie vor Kniebeuge']);
  assert.strictEqual(r.rule.Rule_Type, 'order');
  assert.deepStrictEqual(r.rule.Rule_Json, { neverBefore: 'Kniebeuge' });
});

test('Garbage/leerer/überlanger Input wird abgelehnt, ohne das Gateway zu rufen', () => {
  const g = fakeGateway(ANSWERS);
  for (const t of ['', '   ', '!!!', 'x'.repeat(501)]) {
    const r = NlCore.handleInput({ text: t, keywords: KW }, { gateway: g.gw });
    assert.strictEqual(r.ok, false, JSON.stringify(t.slice(0, 10)));
  }
  assert.strictEqual(g.calls.length, 0);
});

test('Schmerz-Wörter erreichen NIEMALS das Gateway (Safety-First, code-only, Prinzip 7)', () => {
  const g = fakeGateway(ANSWERS);
  for (const t of ['Schmerzen im Knie beim Beugen', 'starke Schmerzen in der Schulter', 'Knie tut weh']) {
    const r = NlCore.handleInput({ text: t, keywords: KW, oldRules: OLD_RULES }, { gateway: g.gw });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.safety, true);
    assert.strictEqual(r.llmAllowed, false);
  }
  assert.strictEqual(g.calls.length, 0);
  assert.strictEqual(NlCore.painKeywordHit('Schmerzen im Knie', KW).hit, true);
  assert.strictEqual(NlCore.painKeywordHit('Beinpresse heute', KW).hit, false);
});

test('Formel-Text =HYPERLINK(...) wird neutralisiert (safeText-Regel)', () => {
  const evil = '=HYPERLINK("http://evil.example","klick")';
  assert.strictEqual(NlCore.safeText(evil), "'" + evil);
  const v = NlCore.validateClassification({ class: 'question', confidence: 0.5, diff: [evil], question: evil });
  assert.strictEqual(v.ok, true);
  assert.ok(v.value.diff[0].startsWith("'"));
  assert.ok(v.value.question.startsWith("'"));
  const g = fakeGateway({ [evil]: { class: 'question', confidence: 0.5, diff: [evil], question: 'Alles klar?' } });
  const r = NlCore.handleInput({ text: evil, keywords: KW }, { gateway: g.gw });
  assert.strictEqual(r.ok, true);
  assert.ok(r.safeInput.startsWith("'"));
});

test('Supersede: neue Regel setzt Supersedes auf alte Rule_ID, alte Zeile bleibt History', () => {
  const sp = NlCore.supersedePlan(OLD_RULES, { Rule_ID: 'PR_010', Rule_Type: 'require', Scope_Type: 'exercise', Scope_Value: 'Seitheben' });
  assert.deepStrictEqual(sp.supersedes, ['PR_003']);
  assert.strictEqual(sp.writes.length, 2);
  assert.strictEqual(sp.writes[0].op, 'append');
  assert.strictEqual(sp.writes[0].row.Supersedes, 'PR_003');
  assert.strictEqual(sp.writes[1].op, 'update');
  assert.strictEqual(sp.writes[1].values.Active, false);
  // keine anderen Regeln anfassen
  const sp2 = NlCore.supersedePlan(OLD_RULES, { Rule_ID: 'PR_012', Rule_Type: 'cap', Scope_Type: 'week_count', Scope_Value: '4' });
  assert.deepStrictEqual(sp2.supersedes, []);
});

test('Validator lehnt eine Regel ab, die eine hard-Pairing-Regel verletzt', () => {
  const bad = { Rule_ID: 'PR_020', Priority: 'soft', Rule_Type: 'pairing', Scope_Type: 'superset', Scope_Value: 'Beinpresse/Kniebeuge', Rule_Json: { pair: ['Kniebeuge', 'Beinpresse'] }, Text_DE: 'Kniebeuge und Beinpresse kombinieren' };
  const v = NlCore.validateRuleJson(bad, { oldRules: OLD_RULES });
  assert.strictEqual(v.ok, false);
  assert.strictEqual(v.err.code, 'RULE_CONFLICT');
  const conflicts = /** @type {any} */ (v).conflicts;
  assert.strictEqual(conflicts.length, 1);
  assert.strictEqual(conflicts[0].ruleId, 'PR_001');
  const g = fakeGateway({ 'Kombiniere Beinpresse mit Kniebeuge': { class: 'rule_preference', confidence: 0.9, diff: ['x'], after: 'Beinpresse + Kniebeuge', rule: bad } });
  const r = NlCore.handleInput({ text: 'Kombiniere Beinpresse mit Kniebeuge', keywords: KW, oldRules: OLD_RULES }, { gateway: g.gw });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.err.code, 'RULE_CONFLICT');
});

test('Unparseable/invalide Rule_Json -> note-Regel mit Flag "wirkt nicht automatisch"', () => {
  for (const bad of ['das ist keine regel {{{', { Rule_Type: 'banana', Scope_Type: 'exercise' }, { Rule_Type: 'require', Scope_Type: 'mond' }]) {
    const v = NlCore.validateRuleJson(bad, { oldRules: OLD_RULES });
    assert.strictEqual(v.ok, true, JSON.stringify(bad));
    assert.strictEqual(v.downgraded, true);
    assert.strictEqual(v.flag, 'wirkt nicht automatisch');
    assert.strictEqual(v.rule.Rule_Type, 'note');
  }
  const okRule = NlCore.validateRuleJson({ Rule_Type: 'require', Scope_Type: 'exercise', Scope_Value: 'Seitheben', Rule_Json: '{"requires":"Kabel"}' });
  assert.strictEqual(okRule.ok, true);
  assert.strictEqual(okRule.downgraded, undefined);
  assert.deepStrictEqual(okRule.rule.Rule_Json, { requires: 'Kabel' });
});

test('rest_min_hours-Regel: valid (muscle + rest_h 1..168, oder global = alle Muskelgruppen), invalid wird zu note downgraded', () => {
  const okRule = NlCore.validateRuleJson({ Rule_Type: 'rest_min_hours', Priority: 'hard', Scope_Type: 'muscle', Scope_Value: 'Back', Rule_Json: '{"rest_h": 38}' });
  assert.strictEqual(okRule.ok, true);
  assert.strictEqual(okRule.downgraded, undefined, 'a valid rest rule is not downgraded');
  assert.deepStrictEqual(okRule.rule.Rule_Json, { rest_h: 38 });
  const globalRule = NlCore.validateRuleJson({ Rule_Type: 'rest_min_hours', Priority: 'hard', Scope_Type: 'global', Scope_Value: '', Rule_Json: '{"rest_h": 48}' });
  assert.strictEqual(globalRule.ok, true);
  assert.strictEqual(globalRule.downgraded, undefined, 'global = every muscle group is a valid rest rule');
  assert.deepStrictEqual(globalRule.rule.Rule_Json, { rest_h: 48 });
  for (const bad of [
    { Rule_Type: 'rest_min_hours', Scope_Type: 'muscle', Scope_Value: 'Back', Rule_Json: '{"rest_h": 500}' }, // > 168 h
    { Rule_Type: 'rest_min_hours', Scope_Type: 'muscle', Scope_Value: 'Back' }, // no Rule_Json
    { Rule_Type: 'rest_min_hours', Scope_Type: 'muscle', Scope_Value: '', Rule_Json: '{"rest_h": 38}' }, // muscle scope without the group
    { Rule_Type: 'rest_min_hours', Scope_Type: 'exercise', Scope_Value: 'EX_curl', Rule_Json: '{"rest_h": 38}' }, // only muscle or global
  ]) {
    const v = NlCore.validateRuleJson(bad);
    assert.strictEqual(v.ok, true);
    assert.strictEqual(v.downgraded, true, JSON.stringify(bad));
    assert.strictEqual(v.rule.Rule_Type, 'note', JSON.stringify(bad));
  }
});
test('validateClassification: Schema-Check gegen das Gateway-Output', () => {
  assert.strictEqual(NlCore.validateClassification('{"class":"session_edit","confidence":0.8,"diff":["Heute: Oberkörper"]}').ok, true);
  assert.strictEqual(NlCore.validateClassification({ class: 'question', confidence: 0.5, diff: ['x'] }).ok, true); // question ohne question-Feld: diff[0] wird die Rueckfrage (live AG-10)
  const q = /** @type {any} */ (NlCore.validateClassification({ class: 'question', confidence: 0.5, diff: ['Meintest du heute?'] }));
  assert.strictEqual(q.value.question, 'Meintest du heute?', 'Rueckfrage-Fallback auf diff[0]');
  assert.strictEqual(NlCore.validateClassification({ class: 'question', confidence: 0.5, diff: ['x'], question: 'Meintest du heute oder morgen?' }).ok, true);
  assert.strictEqual(NlCore.validateClassification({ class: 'banana', confidence: 0.5, diff: ['x'] }).ok, false);
  assert.strictEqual(NlCore.validateClassification({ class: 'session_edit', confidence: 2, diff: ['x'] }).ok, false);
  assert.strictEqual(NlCore.validateClassification({ class: 'session_edit', confidence: 0.5, diff: [] }).ok, false);
  assert.strictEqual(NlCore.validateClassification('kein json').ok, false);
});

test('Regression (user report): rule_preference with out-of-enum Scope_Type / empty Text_DE is stored VALIDATED, so decideProposal accept works', () => {
  // gateway answer like the live AG-10 for "Erste dauerhaft Bizepsmaschine ... fuer gym 100": Scope_Type 'gym' is not in the TAB-03 enum, Text_DE empty
  const raw = { class: 'rule_preference', confidence: 0.9, diff: ['Neue Regel: Erste dauerhaft Bizepsmaschine mit gym80 Bizepsmaschine f\u00fcr gym 100'], after: 'Erste dauerhaft Bizepsmaschine mit gym80 Bizepsmaschine f\u00fcr gym 100',
    rule: { Priority: 'soft', Scope_Type: 'gym', Scope_Value: 'GYM_gym100', Rule_Type: 'require', Rule_Json: { requires: 'gym80 Bizepsmaschine' }, Text_DE: '' } };
  const g = fakeGateway({ 'bizepsmaschine gym': raw });
  const r = NlCore.handleInput({ text: 'bizepsmaschine gym', keywords: KW, oldRules: OLD_RULES }, { gateway: g.gw });
  assert.strictEqual(r.ok, true);
  assert.ok(r.rule, 'validated rule present');
  assert.ok(NlCore.SCOPE_TYPES.indexOf(r.rule.Scope_Type) >= 0, 'stored Scope_Type is in the enum (downgraded to note/global)');
  assert.ok(r.rule.Text_DE, 'stored Text_DE falls back to the German diff line, never empty');
  // Api_nl.gs stores res.rule (not the raw gateway object) -> ProposalCore.decide accept must succeed
  const row = { Proposal_ID: 'PR_NL_op1', Kind: 'preference', Status: 'pending', Rev: 1, Payload_Json: JSON.stringify({ rule: r.rule }), Validation_Json: '{"passed":true}' };
  const ctx = { changeLog: [], preferences: OLD_RULES.map((x) => Object.assign({ Active: 'TRUE', Source: 'user', Supersedes: '', Rule_Json: JSON.stringify(x.Rule_Json) }, x)), newId: (/** @type {string} */ pfx) => pfx + '_1' };
  const d = /** @type {any} */ (ProposalCore.decide(row, { decision: 'accept', baseRev: 1, nowIso: '2026-12-11T22:08:00.000Z' }, ctx));
  assert.ok(d.ok, 'accept works on the stored rule: ' + JSON.stringify(d.err || {}));
  assert.strictEqual(d.writes.length, 1);
});

if (failed) { console.log(failed + ' test(s) failed'); process.exit(1); }
console.log('all nl_core tests passed');
