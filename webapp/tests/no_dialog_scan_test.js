// @ts-check
'use strict';
/**
 * Pitfall "window.confirm/alert/prompt im Sandbox-iframe blockiert" (35). ESLint's no-alert only lints *.js; the HtmlService page (client/Index.html)
 * has inline <script>, so it is scanned here. server/Admin_menu.gs is excluded on purpose: the spreadsheet menu uses SpreadsheetApp.getUi()
 * dialogs (not an iframe). Usage: node tests/no_dialog_scan_test.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const DIALOG_RE = /(?:^|[^.\w$])(?:window\.|globalThis\.)?(?:alert|confirm|prompt)\s*\(/m;
/** @param {string} src @returns {boolean} */
const hasDialog = (src) => DIALOG_RE.test(src);

assert.ok(hasDialog("<script>alert('x');</script>"), 'planted alert must be detected');
assert.ok(hasDialog('if (window.confirm("ok?")) {}'), 'planted window.confirm must be detected');
assert.ok(hasDialog('var a = globalThis.prompt("x")'), 'planted globalThis.prompt must be detected');
assert.ok(!hasDialog('ui.alert(title, text)'), 'method calls on other objects are not browser dialogs');
assert.ok(!hasDialog("role: 'alert'"), 'role="alert" is not a call');

const dir = path.join(__dirname, '..', 'client');
const htmlFiles = fs.readdirSync(dir).filter((f) => f.endsWith('.html'));
assert.ok(htmlFiles.includes('Index.html'), 'Index.html not found - scan would be vacuous');
const bad = htmlFiles.filter((f) => hasDialog(fs.readFileSync(path.join(dir, f), 'utf8')));
assert.deepStrictEqual(bad, [], 'browser dialog calls in client HTML (blocked in the sandbox iframe): ' + bad.join(', '));
console.log('no_dialog_scan_test: ok');
