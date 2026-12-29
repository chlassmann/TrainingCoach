'use strict';
const js = require('@eslint/js');
const globals = require('globals');

module.exports = [
  { ignores: ['node_modules/**', 'dist/**', 'spikes/**', 'schema/kit/**'] },
  js.configs.recommended,
  {
    files: ['**/*.js'],
    languageOptions: { ecmaVersion: 2022, sourceType: 'commonjs', globals: globals.node },
    rules: { 'no-unused-vars': ['error', { argsIgnorePattern: '^_' }], eqeqeq: ['error', 'always', { null: 'ignore' }],
      // Pitfall: window.confirm/alert/prompt are blocked in the HtmlService sandbox iframe; use in-app UI (ui.alert on a Sheet UI object is not matched)
      'no-alert': 'error' },
  },
  {
    // Apps Script server files: GAS globals, functions are called by the runtime / other .gs files.
    files: ['schema/createSchema.js', 'schema/kit_runner.js', 'schema/migrateLive.js'],
    languageOptions: { globals: { LIVE_MIGRATION_JSON: 'readonly', SpreadsheetApp: 'readonly', PropertiesService: 'readonly', Logger: 'readonly', SCHEMA_JSON: 'readonly', ensureSchema: 'readonly', ensureGrid_: 'readonly', spotCheck_: 'readonly', DriveApp: 'readonly', LockService: 'readonly' } },
    rules: { 'no-unused-vars': 'off' },
  },
  { files: ['**/*.mjs'], languageOptions: { ecmaVersion: 2022, sourceType: 'module', globals: globals.node } },
];
