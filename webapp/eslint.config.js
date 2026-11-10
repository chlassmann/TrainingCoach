'use strict';
const js = require('@eslint/js');
const globals = require('globals');

module.exports = [
  { ignores: ['node_modules/**', 'dist/**', 'spikes/**', 'schema/kit/**'] },
  js.configs.recommended,
  {
    files: ['**/*.js'],
    languageOptions: { ecmaVersion: 2022, sourceType: 'commonjs', globals: globals.node },
    rules: { 'no-unused-vars': ['error', { argsIgnorePattern: '^_' }], eqeqeq: ['error', 'always', { null: 'ignore' }] },
  },
  {
    // Apps Script server files: GAS globals, functions are called by the runtime / other .gs files.
    files: ['schema/createSchema.js', 'schema/kit_runner.js', 'schema/importCsv.js'],
    languageOptions: { globals: { SpreadsheetApp: 'readonly', PropertiesService: 'readonly', Logger: 'readonly', SCHEMA_JSON: 'readonly', ensureSchema: 'readonly', ensureGrid_: 'readonly', DriveApp: 'readonly', LockService: 'readonly' } },
    rules: { 'no-unused-vars': 'off' },
  },
  { files: ['**/*.mjs'], languageOptions: { ecmaVersion: 2022, sourceType: 'module', globals: globals.node } },
];
