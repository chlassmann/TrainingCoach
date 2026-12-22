// @ts-check
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const workflow = fs.readFileSync(path.join(__dirname, '../../.github/workflows/clasp-push.yml'), 'utf8');
const deployStep = workflow.slice(workflow.indexOf('      - name: clasp deploy'));

assert.ok(deployStep.includes('DEPLOYMENT_ID: ${{ vars.CLASP_DEPLOYMENT_ID }}'), 'the existing deployment id must come from the repository variable CLASP_DEPLOYMENT_ID');
assert.ok(/if \[ -z "\$DEPLOYMENT_ID" \]; then[\s\S]*?exit 1[\s\S]*?fi/.test(deployStep), 'a missing deployment id must fail the job');
assert.ok(deployStep.includes('clasp deploy --project "$GITHUB_WORKSPACE/clasp-ci.json" --deploymentId "$DEPLOYMENT_ID"'), 'clasp must update the existing deployment instead of creating a new one');
const deployCommands = workflow.split(/\r?\n/).filter((line) => /^\s*clasp deploy\s/.test(line));
assert.strictEqual(deployCommands.length, 1, 'exactly one deploy command is expected');
assert.ok(deployCommands.every((line) => line.includes('--deploymentId "$DEPLOYMENT_ID"')), 'no deploy command may omit the existing deployment id');

console.log('clasp_deploy_test: ok');
