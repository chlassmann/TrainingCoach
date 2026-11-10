// MIG-34 screenshot import, server stub (FN-18 / FN-11 for job screenshot_extract, AG-09). MOCK ONLY, and only with script property SHOT_MOCK=1
// (otherwise error NOT_AVAILABLE): returns a deterministic result
// from ShotCore.mockResult. No image is stored and no model is called (real vision call = P4 MIG-40; no API key in the repo, ever).
// All globals prefixed api_/ApiShot_ (one shared Apps Script global scope). Client args arrive with clientVersion appended last.

/** @param {string} opId job id @param {{files:Array<{name:string,mime:string,dataB64:string,w:number,h:number}>, context:{weekStart:string, kind:string}}} payload @param {{buildId:string, schemaV:number}=} clientVersion */
function api_shotSubmit(opId, payload, clientVersion) {
  return guard(function () {
    if (clientVersion && Number(clientVersion.schemaV) < MIN_CLIENT_SCHEMA_V) return { err: { code: 'CLIENT_STALE' } };
    if (!ShotCore.validJobId(opId)) return { err: { code: 'VALIDATION', msg: 'Job-ID ungültig.' } };
    var v = ShotCore.validateSubmit(payload);
    if (!v.ok) return { err: { code: 'VALIDATION', msg: v.msg } };
    if (!ApiShot_mockOn_()) return ShotCore.notAvailable(); // no real vision call yet (MIG-40): never serve fabricated numbers as a result
    ApiShot_remember_(opId, payload.context.weekStart);
    return { data: { jobId: opId } };
  }, 'shotSubmit');
}

/** @param {string} jobId @param {{buildId:string, schemaV:number}=} clientVersion Response data: {status:'done', result: AG-09 JSON} (the mock is always done). */
function api_shotResult(jobId, clientVersion) {
  return guard(function () {
    if (clientVersion && Number(clientVersion.schemaV) < MIN_CLIENT_SCHEMA_V) return { err: { code: 'CLIENT_STALE' } };
    if (!ShotCore.validJobId(jobId)) return { err: { code: 'VALIDATION', msg: 'Job-ID ungültig.' } };
    if (!ApiShot_mockOn_()) return ShotCore.notAvailable();
    return { data: { status: 'done', result: ShotCore.mockResult(ApiShot_recall_(jobId)) } };
  }, 'shotResult');
}

/** @returns {boolean} true only with script property SHOT_MOCK = '1' (test data; the client shows a "Testdaten" notice) */
function ApiShot_mockOn_() {
  return ShotCore.mockEnabled(PropertiesService.getScriptProperties().getProperty('SHOT_MOCK'));
}

/** Week context of a job for 10 minutes (script cache), so the mock can date its values. @param {string} jobId @param {string} weekStart */
function ApiShot_remember_(jobId, weekStart) {
  CacheService.getScriptCache().put('shot:' + jobId, weekStart, 600);
}
/** @param {string} jobId @returns {string|null} */
function ApiShot_recall_(jobId) {
  return CacheService.getScriptCache().get('shot:' + jobId);
}
