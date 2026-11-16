// MIG-42 Apps Script adapter of the evidence review (research_run, D21) and the AG-08 log intake. I/O ONLY: all logic is ResearchCore / LogparseCore
// (research_core.js / logparse_core.js -> dist/ResearchCore.gs / LogparseCore.gs). Shares the Apps Script global scope with Api.gs / Api_jobs.gs / Api_llm.gs.
// All helpers start with ApiResearch_. Only api_* functions with a guard() are client-callable; everything with arguments ends in `_`.
// Config keys read: llm_budget_eur, llm_warn_pct (via ApiLlm_config_), research_mailto (optional Crossref/PubMed contact; NEVER defaulted: personal data).
// Writes: EvidenceLog (append, once per Evidence_ID), Cycle Last_Evidence_Review (final step only), Principles + ChangeLog + Proposals (accept path, one lock).
var API_RESEARCH_WINDOW_ROWS = 500;
var API_RESEARCH_EVIDENCE_ROWS = 3000;
var API_RESEARCH_FETCH_ALL_MAX = 25; // Crossref lookups per fetchAll batch

/** Cycle value by key ('' when missing). */
function ApiResearch_readCycle_(ss, key) {
  var sh = ss.getSheetByName('Cycle');
  if (!sh) return '';
  var t = Api_readTail_(sh, 200);
  var ki = t.header.indexOf('Key'), vi = t.header.indexOf('Value');
  if (ki < 0 || vi < 0) return '';
  for (var i = t.rows.length - 1; i >= 0; i--) if (String(t.rows[i][ki]) === key) return ApiJobs_cell_(t.rows[i][vi]).slice(0, 10);
  return '';
}

/** Sets Cycle Value/Updated_At/Rev of an EXISTING key (never creates a key: a missing Last_Evidence_Review stays a BAD_INPUT). Plain-text cells. */
function ApiResearch_writeCycle_(ss, key, value) {
  var out = ApiJobs_withLock_(function () {
    var sh = Api_sheet_(ss, 'Cycle');
    var t = ApiJobs_readTable_(sh, 200);
    for (var i = t.rows.length - 1; i >= 0; i--) {
      if (String(t.rows[i].Key) !== key) continue;
      var rowNo = t.firstRow + i;
      var cV = t.header.indexOf('Value') + 1, cU = t.header.indexOf('Updated_At') + 1, cR = t.header.indexOf('Rev') + 1;
      var r1 = sh.getRange(rowNo, cV); r1.setNumberFormat('@'); r1.setValue(ApiCore.safeText(value, 100));
      if (cU > 0) { var r2 = sh.getRange(rowNo, cU); r2.setNumberFormat('@'); r2.setValue(new Date().toISOString()); }
      if (cR > 0) sh.getRange(rowNo, cR).setValue((Number(t.rows[i].Rev) || 0) + 1);
      return { ok: true };
    }
    return { ok: false };
  });
  if (out.busy) throw new Error('Cycle lock busy'); // transient: the final step is retried
  if (!out.ok) throw new Error('Cycle key missing: ' + key);
}

function ApiResearch_config_(ss, key) {
  var t = Api_readTail_(Api_sheet_(ss, 'Config'), 200);
  var ki = t.header.indexOf('Key'), vi = t.header.indexOf('Value');
  for (var i = 0; i < t.rows.length; i++) if (ki >= 0 && vi >= 0 && String(t.rows[i][ki]) === key) return String(t.rows[i][vi] || '').trim();
  return '';
}

function ApiResearch_evidenceRows_(ss) {
  var sh = ss.getSheetByName('EvidenceLog');
  return sh ? ApiJobs_readTable_(sh, API_RESEARCH_EVIDENCE_ROWS).rows : [];
}

/** One GET; status 0 = network failure (the core treats every non-200 as transient / failed step). */
function ApiResearch_fetchText_(url) {
  try {
    var r = UrlFetchApp.fetch(url, { method: 'get', muteHttpExceptions: true, followRedirects: true });
    return { status: r.getResponseCode(), body: r.getContentText() };
  } catch (e) { return { status: 0, body: '' }; }
}

/** Parallel GETs in batches; result array has the same order as urls. */
function ApiResearch_fetchAll_(urls) {
  var out = [];
  for (var i = 0; i < urls.length; i += API_RESEARCH_FETCH_ALL_MAX) {
    var batch = urls.slice(i, i + API_RESEARCH_FETCH_ALL_MAX).map(function (u) { return { url: u, method: 'get', muteHttpExceptions: true, followRedirects: true }; });
    try {
      UrlFetchApp.fetchAll(batch).forEach(function (r) { out.push({ status: r.getResponseCode(), body: r.getContentText() }); });
    } catch (e) { batch.forEach(function () { out.push({ status: 0, body: '' }); }); }
  }
  return out;
}

/** EvidenceLog append, once per Evidence_ID (retry-safe), text-safe; one locked step. */
function ApiResearch_appendEvidence_(ss, rows) {
  if (!rows.length) return;
  var out = ApiJobs_withLock_(function () {
    var sh = Api_sheet_(ss, 'EvidenceLog');
    var header = Api_header_(sh);
    var have = {};
    var evTable = ApiJobs_readTable_(sh, API_RESEARCH_EVIDENCE_ROWS);
    var byId = {};
    evTable.rows.forEach(function (r, i) { have[String(r.Evidence_ID)] = true; byId[String(r.Evidence_ID)] = i; });
    var fresh = [];
    rows.forEach(function (r) {
      var id = ResearchCore.evidenceId(String(r.Review_Month), String(r.Query_ID), String(r.Source_Ref)); // hash of the full ref: long DOIs no longer collide
      if (have[id]) {
        // rows of an aborted earlier attempt of THIS job (own proposal id or none) are rewritten, so no Proposal_ID points to a proposal that was never written
        var ix = byId[id], old = ix === undefined ? null : evTable.rows[ix];
        if (old && String(old.Proposal_ID) !== String(r.Proposal_ID) && (!String(old.Proposal_ID) || String(old.Proposal_ID) === String(r._ownProposalId))) {
          var oo = Object.assign({}, r, { Evidence_ID: id });
          var rng = sh.getRange(evTable.firstRow + ix, 1, 1, header.length); rng.setNumberFormat('@');
          rng.setValues([header.map(function (h) { var v = oo[h]; return v === undefined || v === null ? '' : (typeof v === 'number' ? v : ApiCore.safeText(String(v), 500)); })]);
        }
        return;
      }
      have[id] = true;
      var o = Object.assign({}, r, { Evidence_ID: id });
      fresh.push(header.map(function (h) { var v = o[h]; return v === undefined || v === null ? '' : (typeof v === 'number' ? v : ApiCore.safeText(String(v), 500)); }));
    });
    if (fresh.length) Api_append_(sh, fresh, 'EvidenceLog', header);
    return { ok: true };
  });
  if (out.busy) throw new Error('EvidenceLog lock busy'); // transient: the question step is retried
}

/** env.research of AgentsCore.executeJob (see ResearchCore.executeJob). */
function ApiResearch_env_(ss) {
  var month = ApiJobs_todayIso_().slice(0, 7);
  return {
    readCycle: function (key) { return ApiResearch_readCycle_(ss, key); },
    readQueries: function () {
      var sh = ss.getSheetByName('ResearchQueries');
      return sh ? ApiJobs_readTable_(sh, API_RESEARCH_WINDOW_ROWS).rows : [];
    },
    readPrinciple: function (id) {
      var sh = ss.getSheetByName('Principles');
      if (!sh) return null;
      var rows = ApiJobs_readTable_(sh, API_RESEARCH_WINDOW_ROWS).rows.filter(function (r) { return String(r.Principle_ID) === String(id) && String(r.Status) === 'current'; });
      return rows.length ? rows[rows.length - 1] : null;
    },
    knownRefs: function () { // papers of EARLIER months are not screened again; the current month stays visible so a retried step does not lose its own results
      var m = {};
      ApiResearch_evidenceRows_(ss).forEach(function (r) { if (String(r.Review_Month) < month && r.Source_Ref) m[String(r.Source_Ref)] = true; });
      return m;
    },
    watchCount: function (principleId) {
      var n = 0;
      ApiResearch_evidenceRows_(ss).forEach(function (r) { if (String(r.Principle_ID) === principleId && String(r.Status) === 'watch' && String(r.Review_Month) < month) n = Math.max(n, Number(r.Watch_Count) || 0); });
      return n;
    },
    fetchText: ApiResearch_fetchText_,
    fetchCrossrefAll: ApiResearch_fetchAll_,
    appendEvidence: function (rows) { ApiResearch_appendEvidence_(ss, rows); },
    listJobs: function () { return ApiJobs_readJobs_(ss); },
    writeCycle: function (key, value) { ApiResearch_writeCycle_(ss, key, value); },
    today: ApiJobs_todayIso_,
    mailto: (function () { try { return ApiResearch_config_(ss, 'research_mailto') || undefined; } catch (e) { return undefined; } })() // never let a Config problem fail unrelated jobs
  };
}

/** env.logparse of AgentsCore.executeJob. */
function ApiResearch_logparseEnv_() {
  return { parseWeight: Rules.parseWeight };
}

// ---------- client API ----------

/**
 * Starts the monthly evidence review (never automatic, RES-01). params {force?:boolean, confirmBudget?:boolean}. Idempotent by run id (RES-<date>).
 * Errors: TOO_SOON (less than 14 days), CONFIRM_BUDGET (second tap), BUDGET, BAD_INPUT. The worker ticks (api_processJobs / time trigger) run the chained jobs.
 */
function api_startResearch(params) {
  return guard(function () {
    var ss = Api_ss_();
    var cfg = ApiLlm_config_(ss);
    var spend = LlmCore.monthSpend(ApiLlm_usageRows_(ss), ApiLlm_monthKey_(ss, new Date()), ApiLlm_monthOf_(ss));
    var chk = ResearchCore.sanitizeStart(params, { today: ApiJobs_todayIso_(), lastReview: ApiResearch_readCycle_(ss, 'Last_Evidence_Review'), budgetState: LlmCore.budgetState(spend, cfg.budgetEur, cfg.warnPct).state, nowMs: Date.now() });
    if (!chk.ok) return { err: { code: chk.code, msg: chk.msg } };
    var res = ApiJobs_enqueue_('research_run', chk.params, chk.runId);
    if (!res.ok) return res.code === 'LOCK_BUSY' ? { err: { code: 'LOCK_BUSY' }, retryable: true } : { err: { code: res.code || 'INTERNAL', msg: res.msg } };
    return { data: { jobId: res.jobId, runId: chk.runId, created: res.created, status: res.status } };
  }, 'startResearch');
}

/** Accept tap for a principle proposal (RES-13). Refusals are German messages (NOT_PENDING, HUMAN_REVIEW, BLOCKED, STALE, ...). All writes in ONE script-lock section. */
function api_acceptPrincipleProposal(proposalId) {
  return guard(function () {
    var id = String(proposalId || '');
    if (!/^[A-Za-z0-9_.:-]{1,80}$/.test(id)) return { err: { code: 'VALIDATION', msg: 'Vorschlags-ID ungültig.' } };
    var ss = Api_ss_();
    var out = ApiJobs_withLock_(function () {
      var prop = ApiJobs_getProposal_(ss, id);
      var psh = Api_sheet_(ss, 'Principles');
      var pt = ApiJobs_readTable_(psh, API_RESEARCH_WINDOW_ROWS);
      var now = new Date().toISOString();
      var logged = '';
      if (prop) { // repair of an aborted accept: the ChangeLog row of THIS proposal may already exist (never a second one)
        var csh = Api_sheet_(ss, 'ChangeLog');
        ApiJobs_readTable_(csh, API_RESEARCH_WINDOW_ROWS).rows.forEach(function (c) { if (String(c.Proposal_ID) === id && String(c.Action) === 'accept' && String(c.Entity) === 'principle') logged = String(c.Change_ID); });
      }
      var res = ResearchCore.acceptPrinciple(prop, pt.rows, { nowIso: now, today: ApiJobs_todayIso_(), loggedChangeId: logged, changeId: 'CH_' + Date.now().toString(36) + '_' + Math.floor(Math.random() * 1e6).toString(36) }, ApiCore.safeText);
      if (!res.ok) return { err: { code: res.code, msg: res.msg } };
      // order: new version first, then supersede the old one, ChangeLog, proposal status last. A crash in between leaves two `current` rows; the next tap on the SAME proposal
      // finishes the job (ResearchCore.acceptPrinciple `repaired`: no third version) instead of writing again.
      var header = pt.header;
      if (res.newPrinciple) Api_append_(psh, [header.map(function (h) { var v = res.newPrinciple[h]; return v === undefined ? '' : v; })], 'Principles', header);
      if (res.supersede) {
        for (var i = pt.rows.length - 1; i >= 0; i--) {
          if (String(pt.rows[i].Principle_ID) !== res.supersede.Principle_ID || Number(pt.rows[i].Version) !== res.supersede.Version) continue;
          var rowNo = pt.firstRow + i;
          var cS = header.indexOf('Status') + 1, cR = header.indexOf('Rev') + 1;
          var r1 = psh.getRange(rowNo, cS); r1.setNumberFormat('@'); r1.setValue('superseded');
          if (cR > 0) psh.getRange(rowNo, cR).setValue((Number(pt.rows[i].Rev) || 0) + 1);
          break;
        }
      }
      if (res.change) ApiJobs_appendRow_(ss, 'ChangeLog', res.change);
      var next = {};
      Object.keys(prop).forEach(function (k) { next[k] = prop[k]; });
      Object.keys(res.proposalPatch).forEach(function (k) { next[k] = res.proposalPatch[k]; });
      next.Rev = (Number(prop.Rev) || 0) + 1;
      ApiJobs_writeRow_(ss, 'Proposals', 'Proposal_ID', next, API_JOBS_PROPOSAL_WINDOW_ROWS);
      return { data: { status: res.proposalPatch.Status, needsRelease: res.needsRelease, changeId: res.change ? res.change.Change_ID : res.proposalPatch.Applied_Change_ID } };
    });
    if (out.busy) return { err: { code: 'LOCK_BUSY' }, retryable: true };
    return out;
  }, 'acceptPrincipleProposal');
}

/** AG-08 paste fallback: queues a log_parse job (candidates only, nothing is written to the log). opId = client key (8-64 chars). */
function api_startLogParse(text, opId) {
  return guard(function () {
    var t = String(text === undefined || text === null ? '' : text);
    if (!t.trim()) return { err: { code: 'VALIDATION', msg: 'Kein Text eingefügt.' } };
    if (t.length > LogparseCore.MAX_TEXT) return { err: { code: 'VALIDATION', msg: 'Der Text ist zu lang (höchstens ' + LogparseCore.MAX_TEXT + ' Zeichen): bitte in Teilen einfügen.' } };
    var key = String(opId || '');
    if (!/^[A-Za-z0-9_.:-]{8,64}$/.test(key)) return { err: { code: 'VALIDATION', msg: 'opId fehlt oder ist ungültig.' } };
    var res = ApiJobs_enqueue_('log_parse', { text: t }, key);
    if (!res.ok) return res.code === 'LOCK_BUSY' ? { err: { code: 'LOCK_BUSY' }, retryable: true } : { err: { code: res.code || 'INTERNAL', msg: res.msg } };
    return { data: { jobId: res.jobId, created: res.created, status: res.status } };
  }, 'startLogParse');
}
