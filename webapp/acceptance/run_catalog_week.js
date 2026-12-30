'use strict';
/**
 * Runs red-phase contracts plus the existing planning regression/retrofit suites.
 * Exit 1 if any contract or regression fails; no expected-failure masking.
 * Usage: node acceptance/run_catalog_week.js
 */
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const commands = [
  ['acceptance/catalog_week_contract.js'],
  ['acceptance/catalog_week_integration.js'],
  ['tests/run_all.js', 'server_plan_test', 'outlook_core_test', 'api_outlook_test', 'week_freeze_test', 'week_freeze_adapter_test',
    'plan_input_hardening_test', 'agents_stage2_test', 'plan_revision_core_test', 'plan_revision_adapter_test',
    'proposal_core_test', 'api_proposals_test', 'client_outlook_test', 'client_picker_test', 'client_runner_test',
    'client_flow_test', 'client_screens_test', 'client_queue_test', 'learning_core_test', 'learning_adapter_test',
    'review_facts_test', 'write_paths_test', 'migrate_live_test', 'test_bundle_test', 'client_build_test',
    'test_schema', 'clasp_deploy_test', 'bounded_reads_test', 'exercise_add_test', 'exercise_skip_test']
];

let failures = 0;
for (const args of commands) {
  console.log('\n>>> node ' + args.join(' '));
  const result = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8' });
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.status !== 0) failures++;
}
if (failures) {
  console.error('\n' + failures + ' test group(s) failed');
  process.exitCode = 1;
} else console.log('\nAll catalogue-week contracts and regressions passed');
