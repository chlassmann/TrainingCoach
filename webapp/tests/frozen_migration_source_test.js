'use strict';
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const source = fs.readFileSync(path.join(__dirname, '..', '..', 'migration', 'sources', 'principles_v1.md'), 'utf8').replace(/\r\n/g, '\n');
const hash = crypto.createHash('sha256').update(source, 'utf8').digest('hex');
assert.strictEqual(hash, '2cf0e046047e82187cc239f7fa220c08796ab9d9f94309a469982661ed713928');
console.log('frozen_migration_source_test: ok');
