// @ts-check
'use strict';
/*
 * D201/D202 guard (reads the workflow only, no network): CI must check the deployment id before it pushes and must
 * update the existing web-app deployment instead of creating another one. Usage: node tests/clasp_deploy_test.js
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const workflow = fs.readFileSync(path.join(__dirname, '../../.github/workflows/clasp-push.yml'), 'utf8');
/** @param {string} name @returns {string} exactly that step, up to the next top-level step */
function stepAt(name) {
  const from = workflow.indexOf('      - name: ' + name);
  assert.ok(from >= 0, 'workflow step "' + name + '" exists');
  const next = workflow.indexOf('\n      - name: ', from + 1);
  return workflow.slice(from, next < 0 ? undefined : next);
}

const preflight = stepAt('Variablen prüfen (Deployment-ID, Script-ID)');
const branchGuard = stepAt('Branch-Guard für manuellen Start');
const push = stepAt('clasp push');
const deploy = stepAt('clasp deploy (bestehende Bereitstellung aktualisieren)');

assert.ok(workflow.indexOf(branchGuard) < workflow.indexOf(preflight), 'manual branch guard must precede deployment preflight');
assert.ok(/GITHUB_EVENT_NAME" = "workflow_dispatch"[\s\S]*GITHUB_REF" != "refs\/heads\/main"[\s\S]*exit 1/.test(branchGuard), 'manual deployments from other branches must fail');
const actions = workflow.match(/^\s*uses:\s*actions\/[^\s#]+/gm) || [];
assert.ok(actions.length > 0, 'workflow uses GitHub Actions');
actions.forEach((action) => assert.match(action, /@[a-f0-9]{40}$/, 'Actions must be pinned to immutable commit SHAs'));

assert.ok(workflow.indexOf(preflight) < workflow.indexOf(push), 'the deployment id is checked BEFORE clasp push, so a run without it pushes nothing');
assert.ok(preflight.includes('DEPLOYMENT_ID: ${{ vars.CLASP_DEPLOYMENT_ID }}'), 'the pre-push check reads the repository variable CLASP_DEPLOYMENT_ID');
assert.ok(/if \[ -z "\$DEPLOYMENT_ID" \]; then[\s\S]*?echo "::error::[\s\S]*?exit 1[\s\S]*?fi/.test(preflight), 'a missing deployment id must fail the job before the push');
assert.ok(workflow.indexOf(preflight) < workflow.indexOf('clasp push --force') && workflow.indexOf(preflight) < workflow.indexOf('clasp deploy '), 'no clasp push or deploy may run before the preflight check');
assert.ok(preflight.includes('SCRIPT_ID: ${{ vars.CLASP_SCRIPT_ID }}'), 'the preflight also reads the repository variable CLASP_SCRIPT_ID (no literal fallback)');
assert.ok(/if \[ -z "\$SCRIPT_ID" \]; then[\s\S]*?echo "::error::[^\n]*CLASP_SCRIPT_ID[\s\S]*?exit 1[\s\S]*?fi/.test(preflight), 'a missing script id must fail the job before anything touches the project');
assert.ok(!/vars\.CLASP_SCRIPT_ID\s*\|\|/.test(workflow), 'no literal fallback may remain behind the script-id variable');
assert.ok(push.indexOf('clasp push --force') >= 0, 'precondition: the push step still pushes');

assert.ok(deploy.includes('DEPLOYMENT_ID: ${{ vars.CLASP_DEPLOYMENT_ID }}'), 'the existing deployment id must come from the repository variable CLASP_DEPLOYMENT_ID');
assert.ok(/if \[ -z "\$DEPLOYMENT_ID" \]; then[\s\S]*?exit 1[\s\S]*?fi/.test(deploy), 'a missing deployment id must fail the deploy step too');
assert.ok(!/(^|\n)\s+if:/.test(deploy), 'the deploy step must not be gated by an if: condition, or it would silently never run');
assert.ok(deploy.includes('clasp deploy --project "$GITHUB_WORKSPACE/clasp-ci.json" --deploymentId "$DEPLOYMENT_ID"'), 'clasp must update the existing deployment instead of creating a new one');

const deployLines = deploy.split(/\r?\n/).filter((line) => line.trim() && !line.trim().startsWith('#'));
const lastLine = deployLines[deployLines.length - 1].trim();
assert.ok(/^clasp deploy .*--deploymentId "\$DEPLOYMENT_ID"/.test(lastLine), 'the deploy command is the last thing the step does (nothing may swallow its exit code): ' + lastLine);

const deployCommands = workflow.split(/\r?\n/).filter((line) => /^\s*clasp deploy\s/.test(line));
assert.strictEqual(deployCommands.length, 1, 'exactly one deploy command is expected');
assert.ok(deployCommands.every((line) => line.includes('--deploymentId "$DEPLOYMENT_ID"')), 'no deploy command may omit the existing deployment id');

console.log('clasp_deploy_test: ok');
