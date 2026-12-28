// @ts-check
'use strict';

const assert = require('assert');
const C = require('../server/learning_core.js');

const NOW = '2026-03-01T12:00:00.000Z';
/** @param {number} week @returns {string} */
const friday = (week) => new Date(Date.UTC(2026, 0, 2 + week * 7)).toISOString().slice(0, 10);

/** @param {number[]} weights best weight per consecutive week (reps 5, RIR 2) @param {Record<string, any>=} over @returns {any} */
function input(weights, over) {
  const sessions = weights.map((_, i) => ({ Session_ID: 'S' + i, Gym_ID: 'G1', Status: 'finished', Date: friday(i), Week_Start: friday(i) }));
  const sets = weights.map((w, i) => ({ Set_ID: 'T' + i, Session_ID: 'S' + i, Week_Start: friday(i), Status: 'done', Role: 'work', Exercise_ID: 'EX_BENCH', Weight_Kg: w, Reps: 5, RIR: 2 }));
  return Object.assign({ mode: 'shadow', nowIso: NOW, jobId: 'J1', params: { 'e1rm.max_reps_rir': 10 },
    tables: { Sessions: sessions, Sets: sets, Exercises: [{ Exercise_ID: 'EX_BENCH', Is_Anchor: 'TRUE' }, { Exercise_ID: 'EX_CURL', Is_Anchor: 'FALSE' }], Proposals: [] } }, over || {});
}

// flat e1RM for 3 weeks after a rise -> one pending note proposal, applies nothing on accept
const flat = C.review(input([60, 65, 70, 70, 70, 70]));
assert.strictEqual(flat.proposals.length, 1);
const row = flat.proposals[0];
assert.strictEqual(row.Kind, 'review_finding');
assert.strictEqual(row.Status, 'pending');
const payload = JSON.parse(row.Payload_Json);
assert.strictEqual(payload.suggested_change.kind, 'calibration_note');
assert.strictEqual(payload.evidence.exerciseId, 'EX_BENCH');
assert.strictEqual(payload.evidence.weeks.length, 3);

// still rising, only 2 flat weeks, or not enough history -> nothing
assert.strictEqual(C.plateau(input([60, 65, 70, 75, 80, 85])).length, 0);
assert.strictEqual(C.plateau(input([60, 65, 70, 75, 75, 75])).length, 0, 'new best inside the window is no plateau');
assert.strictEqual(C.plateau(input([70, 70, 70])).length, 0, 'needs a baseline week before the window');
assert.strictEqual(C.plateau(input([70, 70, 70, 70])).length, 1);

// a gap week breaks the run
const gapped = input([60, 70, 70, 70, 70]);
gapped.tables.Sets[2].Week_Start = friday(3) ; gapped.tables.Sets[3].Week_Start = friday(4); gapped.tables.Sets[4].Week_Start = friday(5);
assert.strictEqual(C.plateau(gapped).length, 0);

// non-anchor exercises are ignored
const curl = input([70, 70, 70, 70]);
curl.tables.Sets.forEach((/** @type {any} */ r) => { r.Exercise_ID = 'EX_CURL'; });
assert.strictEqual(C.plateau(curl).length, 0);

// a decided/pending proposal with the same id suppresses a repeat; learning off yields nothing
const again = input([70, 70, 70, 70]);
again.tables.Proposals = [{ Proposal_ID: C.plateau(again)[0].Proposal_ID, Status: 'declined' }];
assert.strictEqual(C.review(again).proposals.length, 0);
assert.strictEqual(C.review(input([70, 70, 70, 70], { mode: 'off' })).proposals.length, 0);

// params: plateau.weeks widens the window
assert.strictEqual(C.plateau(input([70, 70, 70, 70], { params: { 'e1rm.max_reps_rir': 10, 'plateau.weeks': 4 } })).length, 0);
// id stays stable while the plateau continues (week 5 flat too) and unfinished sessions are ignored
const longer = input([60, 65, 70, 70, 70, 70, 70]);
assert.strictEqual(C.plateau(input([60, 65, 70, 70, 70, 70]))[0].Proposal_ID, C.plateau(longer)[0].Proposal_ID);
const draft = input([70, 70, 70, 70]);
draft.tables.Sessions[3].Status = 'draft';
assert.strictEqual(C.plateau(draft).length, 0);
console.log('learning_plateau_test ok');
