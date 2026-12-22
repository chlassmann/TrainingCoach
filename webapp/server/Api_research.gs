// MIG-42 Apps Script adapter of the evidence review (research_run, D21). I/O ONLY: all logic is ResearchCore
// (research_core.js -> dist/ResearchCore.gs). Shares the Apps Script global scope with Api.gs / Api_jobs.gs / Api_llm.gs. AG-08 log intake mit WP6 entfernt.
// All helpers start with ApiResearch_. Only api_* functions with a Api_guardCall_() are client-callable; everything with arguments ends in `_`.
// Config keys read: llm_budget_eur, llm_warn_pct (via ApiLlm_config_), research_mailto (optional Crossref/PubMed contact; NEVER defaulted: personal data).
// Writes: EvidenceLog (append, once per Evidence_ID), Cycle Last_Evidence_Review (final step only), Principles + ChangeLog + Proposals (accept path, one lock).
var API_RESEARCH_WINDOW_ROWS = 500;
var API_RESEARCH_EVIDENCE_ROWS = 3000;
var API_RESEARCH_BACKGROUND_LOCK_WAIT_MS = typeof API_JOBS_BACKGROUND_LOCK_WAIT_MS === 'number' ? API_JOBS_BACKGROUND_LOCK_WAIT_MS : 8000;
var API_RESEARCH_FETCH_ALL_MAX = 25; // Crossref lookups per fetchAll batch

/** Cycle value by key — STRICT: a missing sheet/key throws CONFIG_MISSING (initial Cycle rows come from migration/out/Cycle.csv; no more ''-when-missing fallback, so an empty Cycle tab fails the research job loudly instead of guessing a window). */
function ApiResearch_readCycle_(ss, key) {
  var sh = ss.getSheetByName('Cycle');
  var t = sh ? Api_readTail_(sh, 200) : { header: [], rows: [] };
  var ki = t.header.indexOf('Key'), vi = t.header.indexOf('Value');
  if (ki < 0 || vi < 0) {
    var e0 = new Error('CONFIG_MISSING: Cycle-Tab fehlt oder hat keine Key/Value-Spalten – bitte migration/out/Cycle.csv importieren.');
    e0.code = 'CONFIG_MISSING'; throw e0;
  }
  for (var i = t.rows.length - 1; i >= 0; i--) if (String(t.rows[i][ki]) === key) return ApiJobs_cell_(t.rows[i][vi]).slice(0, 10);
  var e = new Error('CONFIG_MISSING: Cycle-Key "' + String(key) + '" fehlt – bitte migration/out/Cycle.csv importieren.');
  e.code = 'CONFIG_MISSING'; throw e;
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
  }, API_RESEARCH_BACKGROUND_LOCK_WAIT_MS);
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

/** WP5: User-Agent mit Kontakt (OWNER_EMAIL) — Crossref & Co. erwarten eine identifizierbare Client-Kennung. */
function ApiResearch_uaHeaders_() {
  var owner = '';
  try { owner = PropertiesService.getScriptProperties().getProperty('OWNER_EMAIL') || ''; } catch (e) { owner = ''; }
  return { 'User-Agent': 'TrainingCoach-Research/1.0' + (owner ? ' (mailto:' + owner + ')' : '') };
}

/** One GET; status 0 = network failure (the core treats every non-200 as transient / failed step). */
function ApiResearch_fetchText_(url) {
  try {
    var r = UrlFetchApp.fetch(url, { method: 'get', muteHttpExceptions: true, followRedirects: true, timeout: 30000, headers: ApiResearch_uaHeaders_() }); // 30 s: a hanging endpoint must not eat the whole job deadline
    return { status: r.getResponseCode(), body: r.getContentText() };
  } catch (e) { return { status: 0, body: '' }; }
}

/** Parallel GETs in batches; result array has the same order as urls. */
function ApiResearch_fetchAll_(urls) {
  var out = [];
  for (var i = 0; i < urls.length; i += API_RESEARCH_FETCH_ALL_MAX) {
    var batch = urls.slice(i, i + API_RESEARCH_FETCH_ALL_MAX).map(function (u) { return { url: u, method: 'get', muteHttpExceptions: true, followRedirects: true, timeout: 30000, headers: ApiResearch_uaHeaders_() }; });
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
  }, API_RESEARCH_BACKGROUND_LOCK_WAIT_MS);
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
    sleep: function (ms) { Utilities.sleep(ms); }, // WP5: In-Step-Retry-Delays des Cores (deadline-gedeckelt dort)
    appendEvidence: function (rows) { ApiResearch_appendEvidence_(ss, rows); },
    listJobs: function () { return ApiJobs_readJobs_(ss); },
    writeCycle: function (key, value) { ApiResearch_writeCycle_(ss, key, value); },
    today: ApiJobs_todayIso_,
    mailto: (function () { try { return ApiResearch_config_(ss, 'research_mailto') || undefined; } catch (e) { return undefined; } })() // never let a Config problem fail unrelated jobs
  };
}
