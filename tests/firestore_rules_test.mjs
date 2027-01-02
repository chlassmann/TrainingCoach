import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const rules = fs.readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8');

test('chunk deletes are idempotent without relaxing owner checks on existing documents', () => {
  const chunkRules = rules.slice(rules.indexOf('match /chunks/{chunkId}'));
  const deleteRule = chunkRules.match(/allow delete: if([\s\S]*?);/)?.[1] || '';
  assert.match(deleteRule, /resource == null \|\|/);
  assert.match(deleteRule, /existing\(\)\.ownerId == request\.auth\.uid/);
  assert.match(deleteRule, /existing\(\)\.tableId == tableId/);
  assert.match(deleteRule, /isOwner\(userId\)/);
});
