// D86 form catalogue read op. Pure logic: FormCore (form_core.js -> dist/FormCore.gs), which reuses PlanCore. Reuses Api.gs helpers (one shared Apps Script global scope).
// Client function: api_formCatalog. Helpers start with ApiForms_. Response data: {gyms, sessionTypes, exercises, templates, typeAliases, weekdaySplit, devices} (see form_core.js).
var API_FORMS_TTL_S = 600; // 10 min script cache: the catalogue changes only with a seed/sheet edit; a stale list is harmless (the free-text fallback stays)
var API_FORMS_CACHE_KEY = 'formCatalog:v4'; // v4: weekdaySplit is sheet-sourced (Cycle.split_json), not a PlanCore constant (v3 payloads carry the old hard-coded split)

/** @param {{buildId:string, schemaV:number}=} clientVersion */
function api_formCatalog(clientVersion) {
  return Api_guardCall_(function () {
    if (clientVersion && Number(clientVersion.schemaV) < MIN_CLIENT_SCHEMA_V) return { err: { code: 'CLIENT_STALE' } };
    // an old PlanCore.gs next to a new FormCore.gs / Api_forms.gs: refuse instead of failing on a missing function (same idea as ApiLlm_run_ BUNDLE_STALE)
    if (typeof PlanCore !== 'object' || !PlanCore || typeof PlanCore.catalogue !== 'function' || typeof PlanCore.pickTemplate !== 'function' || typeof PlanCore.stKey !== 'function' || !PlanCore.ALIAS || typeof PlanCore.weekdaySplitFromCycle !== 'function') {
      return { err: { code: 'BUNDLE_STALE', msg: 'PlanCore.gs im Apps-Script-Projekt ist älter als FormCore.gs: alle dist/*.gs zusammen hochladen' } };
    }
    try {
      var hit = CacheService.getScriptCache().get(API_FORMS_CACHE_KEY);
      if (hit) return { data: JSON.parse(hit) };
    } catch (e) { /* cache is an optimisation only */ }
    var ss = Api_ss_();
    var tz = ss.getSpreadsheetTimeZone();
    var split = Api_cycleSplit_(ss); // weekly split comes ONLY from Cycle.split_json in the sheet - no code fallback
    if (!split || !Object.keys(split).length) return { err: { code: 'CONFIG_MISSING', msg: 'Cycle.split_json fehlt oder ist leer - bitte im Sheet pflegen (kein Code-Fallback).' } };
    var pin = ApiPlan_readPlanInputs_(ss, function (d) { return Utilities.formatDate(d, tz, 'yyyy-MM-dd'); }, ['templates', 'exercises', 'exerciseMuscle', 'gymEquipment', 'gyms', 'equipmentCatalog']); // the catalogue needs no HorizonTargets
    var data = FormCore.formCatalog(Object.assign({}, pin, { weekdaySplit: split }));
    try { var s = JSON.stringify(data); if (s.length < 90000) CacheService.getScriptCache().put(API_FORMS_CACHE_KEY, s, API_FORMS_TTL_S); } catch (e) { /* too big or no cache: fine */ }
    return { data: data };
  }, 'formCatalog');
}
