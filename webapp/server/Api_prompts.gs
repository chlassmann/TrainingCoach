// P4-3 (user decision 2026-12-22: "Prompts seeden"): the Prompts tab was empty while LlmUsage rows cite Prompt_ID/Prompt_Version —
// the audit trail pointed at nothing. PromptCore (prompt_core_core.js -> PromptCore.gs, shipped by build.mjs) is the registry
// of the inline prompt constants; this adapter applies its plan to the Prompts tab (key Prompt_ID+Version):
//   - missing (id, version) -> one appended row (Active TRUE, Created_At, Rev 1)
//   - drifted System_Text/User_Template/Output_Schema_Json -> row rewritten, Rev + 1 (a code change to a prompt becomes visible)
//   - identical -> untouched
// Everything runs inside ApiJobs_withLock_ (scan + apply is one locked step, like every sheet write); the read is a bounded
// tail window (Prompts is a small S tab). A ChangeLog row summarizes the run. google.script.run never reaches this file: the
// entry is the admin menu item "Prompts: aus Code befüllen" (Admin_menu.gs -> menuSeedPrompts).
var API_PROMPTS_WINDOW_ROWS = 400;

/**
 * Menu backend for menuSeedPrompts (Admin_menu.gs). Reads the Prompts tail, applies PromptCore.planSeed under the
 * script lock (appends via ApiJobs_appendRows_ = safeText per cell, updates via Api_writeRowValues_ on the same guarded
 * values) and writes one ChangeLog summary row. Idempotent: an unchanged catalog writes nothing but the toast.
 * @returns {string} German result message
 */
function menuSeedPrompts_() {
  var ss = Api_ss_(), sh = ss.getSheetByName('Prompts'); /* review follow-up: Api_sheet_ throws, the null check must be reachable */
  if (!sh) return 'Prompts-Tab fehlt - bitte zuerst mit dem Schema-Kit anlegen, dann erneut ausfuehren.';
  var out = ApiJobs_withLock_(function () {
    var t = Api_readTail_(sh, API_PROMPTS_WINDOW_ROWS);
    if (!t.header.length) return { noTab: true };
    var start = Math.max(2, sh.getLastRow() - t.rows.length + 1); // t.rows is the tail window: map the index back to the sheet row
    /** @type {Record<string, number>} */ var rowOf = {}; // 'Prompt_ID|Version' -> sheet row (first hit wins; Prompts is an S tab, upserted in place)
    var existing = t.rows.map(function (r, i) {
      /** @type {Record<string, any>} */ var o = {};
      t.header.forEach(function (h, c) { o[h] = r[c]; });
      var key = String(o.Prompt_ID) + '|' + String(o.Version);
      if (!(key in rowOf)) rowOf[key] = start + i;
      return o;
    });
    var plan = PromptCore.planSeed(existing, new Date().toISOString());
    if (plan.appends.length) ApiJobs_appendRows_(ss, 'Prompts', plan.appends);
    plan.updates.forEach(function (u) {
      var row = rowOf[String(u.row.Prompt_ID) + '|' + String(u.row.Version)];
      if (row === undefined) return; // cannot happen (the match came from existing), guarded anyway
      var values = t.header.map(function (h) { return ApiCore.safeText(ApiJobs_cell_(u.row[h]), 50000); });
      Api_writeRowValues_(sh, 'Prompts', t.header, row, values);
    });
    return { plan: plan };
  });
  if (out.busy) return 'Ein anderer Lauf hält gerade den Script-Lock — bitte in wenigen Sekunden wiederholen.';
  if (out.noTab) return 'Prompts-Tab fehlt — bitte zuerst mit dem Schema-Kit anlegen, dann erneut ausführen.';
  var n = out.plan.appends.length, u = out.plan.updates.length;
  if (n) Api_bumpVersion_(ss);
  var cl = ss.getSheetByName('ChangeLog');
  if (cl && (n || u)) { // one summary audit row, like every other state change
    var h = Api_header_(cl), row = {
      Change_ID: 'CHG_' + Utilities.getUuid(), Ts: new Date().toISOString(), Entity: 'prompt', Entity_ID: 'seed', Action: 'update', /* review follow-up: 'prompt' is in the TAB-18 enum, 'prompts' is not */
      Before_Json: '', After_Json: JSON.stringify({ appended: n, updated: u, unchanged: out.plan.unchanged }),
      Source: 'user', Proposal_ID: '', Reason: 'P4-3: Prompts aus Inline-Konstanten befüllt/aktualisiert'
    };
    Api_append_(cl, [h.map(function (c) { return row[c] === undefined ? '' : row[c]; })], 'ChangeLog', h);
  }
  if (!n && !u) return 'Prompts bereits aktuell: ' + out.plan.unchanged + ' Eintrag/Einträge stimmen mit dem Code überein.';
  return n + ' Prompt(s) ergänzt, ' + u + ' aktualisiert, ' + out.plan.unchanged + ' unverändert.';
}
