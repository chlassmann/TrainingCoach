// MIG-44 screenshot import, Apps Script adapter (FN-18 api_uploadScreenshot, job screenshot_extract = agent AG-09). I/O ONLY: all logic is ShotCore (shot_core.js -> dist/ShotCore.gs),
// the job itself runs in AgentsCore.executeJob -> ShotCore.execute with the Drive I/O of ApiShot_env_ below. Reuses Api.gs helpers and Api_jobs.gs (ApiJobs_enqueue_, ApiJobs_readJobs_).
// All globals prefixed api_/ApiShot_ (one shared Apps Script global scope). Client args arrive with clientVersion appended last.
//
// DATA CONTRACT (MIG-46 retention reads exactly this; see docs/webapp/handoff/MIG-44-user-checks.md):
//   * Drive folder: Script Property SCREENS_FOLDER_ID (folder Trainingscoach/screens, created and the property set on first use by ApiShot_folder_).
//   * Files in it: <opId>_<n>.jpg (n = 1..3, the uploaded images) and <jobId>_result.json (AG-09 result), jobId = opId. Retention keys off the Drive file dates and the
//     references below, NOT off old Jobs rows (Jobs is read through a 300-row tail window).
//   * Jobs row: Type screenshot_extract, Op_ID = Job_ID = opId, Params_Json {fileIds[], weekStart, kind}, Created_At = upload time, Result_Ref = Drive id of <jobId>_result.json.
//   * BodyMetrics.Source_File_ID (source 'screenshot', confirmed by the user): 'drive:<id>[,<id>[,<id>]]' = the image file ids of that job (prefix so a leading "-" or "_" of a Drive id is never mangled).
// Needs the OAuth scope .../auth/drive (appsscript.json): re-authorise once after the upload (run shotSetupLog in the editor).

var API_SHOT_FOLDER_PROP = 'SCREENS_FOLDER_ID';
var API_SHOT_ROOT_NAME = 'Trainingscoach';
var API_SHOT_FOLDER_NAME = 'screens';

/**
 * FN-18. Stores 1-3 downscaled JPEGs in Drive screens/ and enqueues the job screenshot_extract; the job runs later (the client fires api_processJobs, the 5-min trigger is the safety net)
 * so the upload returns in seconds. Nothing is written to BodyMetrics here. Idempotent: a retried opId returns the existing job and stores nothing again.
 * @param {string} opId job id (8-64 chars) @param {{files:Array<{name:string,mime:string,dataB64:string,w:number,h:number}>, context:{weekStart:string, kind:string}}} payload @param {{buildId:string, schemaV:number}=} clientVersion
 * Response data: {jobId, created}.
 */
function api_uploadScreenshot(opId, payload, clientVersion) {
  return Api_guardCall_(function () {
    if (clientVersion && Number(clientVersion.schemaV) < MIN_CLIENT_SCHEMA_V) return { err: { code: 'CLIENT_STALE' } };
    if (!ShotCore.validJobId(opId)) return { err: { code: 'VALIDATION', msg: 'Job-ID ungültig.' } };
    var v = ShotCore.validateSubmit(payload);
    if (!v.ok) return { err: { code: 'VALIDATION', msg: v.msg } };
    var ss = Api_ss_();
    var dup = ApiJobs_readJobs_(ss).filter(function (j) { return String(j.Op_ID) === 'OP_' + opId; });
    if (dup.length) return { data: { jobId: String(dup[0].Job_ID), created: false } }; // before any Drive write
    if (!ApiShot_routeOk_(ss)) return { err: { code: 'NOT_AVAILABLE', msg: ShotCore.NOT_AVAILABLE_MSG } }; // nothing is stored that could never be processed
    var folder = ApiShot_folder_();
    var ids = payload.files.map(function (f, i) { return ApiShot_saveFile_(folder, opId + '_' + (i + 1) + '.jpg', f.dataB64); });
    var res = ApiJobs_enqueue_('screenshot_extract', { fileIds: ids, weekStart: payload.context.weekStart, kind: payload.context.kind }, opId);
    if (!res.ok) return res.code === 'LOCK_BUSY' ? { err: { code: 'LOCK_BUSY' }, retryable: true } : { err: { code: res.code || 'INTERNAL', msg: res.msg } };
    return { data: { jobId: res.jobId, created: res.created } };
  }, 'uploadScreenshot');
}

/** True when an active AG-09 route has its credentials (Gemini key or LiteLLM proxy). */
function ApiShot_routeOk_(ss) {
  var props = PropertiesService.getScriptProperties();
  var routing = Rules.tableObjects(Api_readTail_(Api_sheet_(ss, 'ModelRouting'), API_LLM_ROUTING_ROWS));
  routing = LlmCore.routesFor(routing, ShotCore.TASK); // same filter as the gateway: active and priced rows only (a broken price cell would fail the job with BAD_PRICE)
  return ShotCore.routeAvailable(routing, { gemini: !!String(props.getProperty('GEMINI_KEY') || '').trim(), proxy: !!props.getProperty('LITELLM_BASE_URL') && !!props.getProperty('LITELLM_KEY') });
}

/** The screens/ folder: Script Property SCREENS_FOLDER_ID, else find/create My Drive/Trainingscoach/screens once and remember its id (MIG-46 reads the same property). */
function ApiShot_folder_() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty(API_SHOT_FOLDER_PROP);
  if (id) return DriveApp.getFolderById(id);
  var sub = function (parent, name) { var it = parent.getFoldersByName(name); return it.hasNext() ? it.next() : parent.createFolder(name); };
  var folder = sub(sub(DriveApp.getRootFolder(), API_SHOT_ROOT_NAME), API_SHOT_FOLDER_NAME);
  props.setProperty(API_SHOT_FOLDER_PROP, folder.getId());
  return folder;
}

/** Saves one JPEG (name = <opId>_<n>.jpg); an existing file of that name is reused (a retried call after a lost response never duplicates). Returns the Drive id. */
function ApiShot_saveFile_(folder, name, dataB64) {
  var it = folder.getFilesByName(name);
  if (it.hasNext()) return it.next().getId();
  return folder.createFile(Utilities.newBlob(Utilities.base64Decode(dataB64), 'image/jpeg', name)).getId();
}

/** env.shot of the job runner (AgentsCore.executeJob -> ShotCore.execute): Drive reads/writes only, no lock held (the gateway takes its own short locks). */
function ApiShot_env_() {
  return {
    today: Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd'), // upload day: ShotCore infers the year of "07 NOV." and rejects later dates (D120)
    loadImages: function (ids) { return ids.map(function (id) { return Utilities.base64Encode(DriveApp.getFileById(id).getBlob().getBytes()); }); },
    findResult: function (jobId) {
      var it = ApiShot_folder_().getFilesByName(jobId + '_result.json');
      return it.hasNext() ? it.next().getId() : null;
    },
    storeResult: function (jobId, obj) { return ApiShot_folder_().createFile(jobId + '_result.json', JSON.stringify(obj), 'application/json').getId(); }
  };
}

/** api_getJob: adds `result` (the AG-09 JSON from Drive) to the view of a finished screenshot_extract job. A missing/unreadable file turns the view into an error (German), never into a fake result. */
function ApiShot_attachResult_(view, row) {
  if (String(row.Type) !== 'screenshot_extract' || String(row.Status) !== 'done') return view;
  try {
    var ref = String(row.Result_Ref || '');
    if (!ShotCore.validFileId(ref)) throw new Error('bad ref');
    var f = DriveApp.getFileById(ref);
    if (f.getName() !== String(row.Job_ID) + '_result.json') throw new Error('wrong file');
    view.result = JSON.parse(f.getBlob().getDataAsString());
  } catch (e) {
    view.status = 'failed';
    view.error = 'Das Ergebnis der Bilderkennung ist nicht lesbar.';
  }
  return view;
}

/** Editor entry (run once after uploading the bundle): authorises Drive, resolves/creates screens/, logs the folder id and whether an AG-09 route is usable. No images, no model call. */
function shotSetupLog() {
  var folder = ApiShot_folder_();
  console.log(JSON.stringify({ folderId: folder.getId(), folderName: folder.getName(), property: API_SHOT_FOLDER_PROP, routeOk: ApiShot_routeOk_(Api_ss_()) }));
}
