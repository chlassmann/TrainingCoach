// Health Connect sync (Android app in android/): doPost accepts one bundled JSON {secret, ops:[...]} per call and runs the
// unmodified Api_batchWriteImpl_ from Api.gs (same validation, replay dedup, lock, envelope). Auth is a shared secret from the
// script property HEALTH_SYNC_SECRET — the owner-session check of guard() cannot work for a phone call (no Session user), so this
// endpoint checks the secret ONLY and fails closed when the property is missing. NOTE: Apps Script does not expose request headers
// in the doPost event, so the app sends the secret as body field `secret` (and as `?secret=` query fallback) plus an
// `Authorization: Bearer` header for intermediaries; the web app deployment must be "Anyone" for the phone to reach /exec
// (docs/webapp/deploy.md). All helpers start with ApiHealth_ (one shared Apps Script global scope).

var API_HEALTH_MAX_BODY_CHARS = 200000; // ~200 KB JSON: enough for ~2 weeks of daily body_week ops

/** Constant-time string compare (length-independent loop over the longer shape). @param {string} a @param {string} b */
function ApiHealth_secretEquals_(a, b) {
  a = String(a || ''); b = String(b || '');
  var n = Math.max(a.length, b.length), d = a.length === b.length ? 0 : 1;
  for (var i = 0; i < n; i++) d |= (a.charCodeAt(i % a.length) || 0) ^ (b.charCodeAt(i % b.length) || 0);
  return d === 0;
}

/**
 * Secret-guard wrapper for doPost: same envelope + logging as guard() in Api.gs, but the caller is authenticated by
 * HEALTH_SYNC_SECRET (body field `secret` or query param `secret`), never by Session. Never throws.
 * @param {() => ({data?:any, err?:{code:string,msg?:string}, retryable?:boolean})} fn @param {string} name @param {any} e doPost event (secret source)
 */
function ApiHealth_guard_(fn, name, e) {
  var t0 = Date.now();
  var env;
  try {
    var props = PropertiesService.getScriptProperties();
    var secret = props.getProperty('HEALTH_SYNC_SECRET');
    var given = ApiHealth_givenSecret_(e);
    if (!secret) { // fail closed: without a configured secret the endpoint is dead (same policy as OWNER_EMAIL in guard)
      env = Api_env_(false, null, { code: 'FORBIDDEN', msg: 'Kein Zugriff: Die Script-Property HEALTH_SYNC_SECRET ist nicht gesetzt.' }, false);
      Api_log_('WARN', name, 'HEALTH_SYNC_SECRET not set, call refused', {});
    } else if (!ApiHealth_secretEquals_(given, secret)) {
      env = Api_env_(false, null, { code: 'FORBIDDEN' }, false);
      Api_log_('WARN', name, 'forbidden call (bad secret)', {});
    } else {
      var r = fn() || {};
      env = r.err ? Api_env_(false, null, r.err, !!r.retryable) : Api_env_(true, r.data, null, false);
      if (r.err && r.err.code !== 'LOCK_BUSY') Api_log_('WARN', name, 'error ' + r.err.code, {});
    }
  } catch (e) {
    console.error(name + ': ' + String(e && e.stack ? e.stack : e));
    Api_log_('ERROR', name, String(e && e.stack ? e.stack : e), {});
    env = Api_env_(false, null, { code: 'INTERNAL' }, true);
  }
  var ms = Date.now() - t0;
  if (ms > 2000) Api_log_('INFO', name, 'slow call', { ms: ms });
  return env;
}

/** The secret the caller presented: JSON body field first, query param as fallback. @param {any} e the doPost event */
function ApiHealth_givenSecret_(e) {
  try {
    if (e && e.postData && e.postData.contents) {
      var b = JSON.parse(e.postData.contents);
      if (b && typeof b.secret === 'string') return b.secret;
    }
  } catch (err) { /* falls through to the query param */ }
  return e && e.parameter && typeof e.parameter.secret === 'string' ? e.parameter.secret : '';
}

/**
 * POST endpoint for the Android app. Body: {"secret":"<HEALTH_SYNC_SECRET>","ops":[{opId,type,payload},...]} (max ApiCore.MAX_OPS
 * per call; the app chunks). Returns the standard envelope as JSON: {ok,data:{results,dataVersion,serverBuildId},err,retryable,...}.
 * @param {any} e
 */
function doPost(e) {
  var env = ApiHealth_guard_(function () {
    var raw = e && e.postData && typeof e.postData.contents === 'string' ? e.postData.contents : '';
    if (!raw || raw.length > API_HEALTH_MAX_BODY_CHARS) return { err: { code: 'VALIDATION', msg: 'Body fehlt oder ist zu groß.' } };
    var body;
    try { body = JSON.parse(raw); } catch (err) { return { err: { code: 'VALIDATION', msg: 'Body ist kein JSON.' } }; }
    if (!body || typeof body !== 'object') return { err: { code: 'VALIDATION', msg: 'Body ist kein JSON-Objekt.' } };
    return Api_batchWriteImpl_(body.ops, body.clientVersion);
  }, 'healthSync', e);
  return ContentService.createTextOutput(JSON.stringify(env)).setMimeType(ContentService.MimeType.JSON);
}
