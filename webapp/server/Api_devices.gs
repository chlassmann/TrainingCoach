// E-9 shared devices (D137/D138/D142): link a catalogue device to a gym (api_linkDevice) and confirm/switch the load
// sharing per link (api_setLoadShare). I/O ONLY: all rules are DevicesCore (devices_core.js -> dist/DevicesCore.gs).
// Reuses Api.gs (Api_guardCall_, Api_ss_, Api_sheet_, Api_readTail_, Api_log_, Api_bumpVersion_) and Api_jobs.gs
// (ApiJobs_withLock_, ApiJobs_readTable_, ApiJobs_appendRow_, ApiJobs_cell_).
// All helpers start with ApiDev_ (one shared Apps Script global scope).
//
// LOCKING: validate + ChangeLog + GymEquipment write are ONE script-lock section. ChangeLog is written FIRST with the
// deterministic Change_ID (CHG_link_/CHG_share_ + gym + device + value), so a crash after it replays from the stored
// After_Json (idempotent per gym+device+value; toggling own<->shared gets its own Change_ID, same pattern as api_saveConfig).
// Load_Share=shared is only ever set by api_setLoadShare after the user's confirmation tap — never inferred (D142).
var API_DEV_LINK_ROWS = 500;   // GymEquipment full read window (small tab: one row per gym item)
var API_DEV_CHANGELOG_ROWS = 400;

/**
 * Rewrite one existing GymEquipment row in place (keyed by Gym_Item_ID; every cell through ApiCore.safeText, text format)
 * or append via ApiJobs_appendRow_ (safeText inside). Caller holds the lock. @returns {boolean} true when an existing row was rewritten
 */
function ApiDev_upsert_(ss, t, rowObj) {
  var sh = Api_sheet_(ss, 'GymEquipment');
  for (var i = t.rows.length - 1; i >= 0; i--) {
    if (String(t.rows[i].Gym_Item_ID) !== String(rowObj.Gym_Item_ID)) continue; // t.rows are objects keyed by header name
    var values = t.header.map(function (h) { return ApiCore.safeText(ApiJobs_cell_(rowObj[h]), 50000); });
    var changed = false;
    for (var c = 0; c < t.header.length; c++) if (!Api_cellEqual_(t.rows[i][t.header[c]], values[c])) { changed = true; break; }
    if (changed) Api_writeRowValues_(sh, 'GymEquipment', t.header, t.firstRow + i, values);
    t.rows[i] = rowObj;
    return true;
  }
  ApiJobs_appendRow_(ss, 'GymEquipment', rowObj);
  return false;
}

/** Shared locked write path for both endpoints: replay-check -> validate -> ChangeLog (before the data write) -> upsert. @param {string} chgKind 'link'|'share' */
function ApiDev_write_(ss, chgKind, chgId, entityId, reason, validate) {
  var t = ApiJobs_readTable_(Api_sheet_(ss, 'GymEquipment'), API_DEV_LINK_ROWS);
  var nowIso = new Date().toISOString();
  var cl = Api_readTail_(Api_sheet_(ss, 'ChangeLog'), API_DEV_CHANGELOG_ROWS);
  var ci = cl.header.indexOf('Change_ID'), ai = cl.header.indexOf('After_Json');
  /** @type {any[]|null} */ var prior = null;
  cl.rows.forEach(function (r) { if (String(r[ci]) === chgId) prior = r; });
  if (prior) {
    // crash replay: re-apply exactly the stored after-state (absolute values, fixed Rev), never append a second ChangeLog row
    var afterObj;
    try { afterObj = JSON.parse(String(prior[ai])); } catch { afterObj = null; }
    if (!afterObj) return { err: { code: 'INTERNAL', msg: 'ChangeLog-Zeile ist nicht lesbar.' }, retryable: true };
    ApiDev_upsert_(ss, t, afterObj);
    return { data: { duplicate: true, action: 'update', row: afterObj } };
  }
  var v = validate(t, nowIso);
  if (!v.ok) return { err: v.err };
  if (v.duplicate) return { data: { duplicate: true, action: v.existing ? 'update' : 'create', row: v.existing } };
  var beforeObj = v.existing ? v.existing : null;
  ApiJobs_appendRow_(ss, 'ChangeLog', { // before the GymEquipment write: a crash after this line replays from the stored After_Json
    Change_ID: chgId, Ts: nowIso, Entity: 'gym', Entity_ID: entityId, Action: v.action || 'update',
    Before_Json: beforeObj ? JSON.stringify(beforeObj) : '', After_Json: JSON.stringify(v.row),
    Source: 'user', Proposal_ID: '', Reason: reason
  });
  ApiDev_upsert_(ss, t, v.row);
  return { data: { duplicate: false, action: v.action, row: v.row } };
}

/** Known gym ids (TAB-04) and catalogue ids (TAB-32). @param {any} ss */
function ApiDev_ctx_(ss) {
  var gyms = ApiJobs_readTable_(Api_sheet_(ss, 'Gyms'), 200);
  var cat = ApiJobs_readTable_(Api_sheet_(ss, 'EquipmentCatalog'), 2000);
  /** @type {Record<string, any>} */ var knownEquipment = {};
  cat.rows.forEach(function (r) { knownEquipment[String(r.Equipment_ID)] = r; });
  return { knownGyms: gyms.rows.map(function (r) { return String(r.Gym_ID); }), knownEquipment: knownEquipment };
}

/**
 * FN: link one catalogue device to one gym (E-9 step 2/3: "Gerät hinzufügen" + ticked gyms). Idempotent by
 * (Gym_ID, Equipment_ID): same Present again = duplicate, different Present = in-place update (Rev+1, Load_Share kept).
 * New links start Load_Share=own; `shared` is only set by api_setLoadShare after the confirmation tap (D142).
 * @param {string} gymId @param {string} equipmentId @param {string} present yes|no|unknown
 */
function api_linkDevice(gymId, equipmentId, present) {
  return Api_guardCall_(function () {
    gymId = String(gymId || ''); equipmentId = String(equipmentId || ''); present = String(present || '');
    var chgId = DevicesCore.changeId('link', gymId, equipmentId, present);
    var out = ApiJobs_withLock_(function () {
      var ss = Api_ss_();
      var ctx = ApiDev_ctx_(ss);
      var links = ApiJobs_readTable_(Api_sheet_(ss, 'GymEquipment'), API_DEV_LINK_ROWS).rows;
      ctx.links = links;
      return ApiDev_write_(ss, 'link', chgId, gymId + '/' + equipmentId, 'Gerät verknüpft: ' + gymId + ' / ' + equipmentId, function (t, nowIso) {
        ctx.nowIso = nowIso;
        return DevicesCore.validateLink(gymId, equipmentId, present, ctx);
      });
    });
    if (out.busy) return { err: { code: 'LOCK_BUSY' }, retryable: true };
    if (out.err) return { err: out.err };
    Api_bumpVersion_();
    var row = out.data.row;
    Api_log_('INFO', 'linkDevice', gymId + '/' + equipmentId + ' present=' + row.Present + ' loadShare=' + row.Load_Share, { gymId: gymId, equipmentId: equipmentId });
    return { data: { gymItemId: String(row.Gym_Item_ID), action: out.data.action || 'update', duplicate: out.data.duplicate, present: String(row.Present), loadShare: String(row.Load_Share || 'own'), rev: DevicesCore.revOf(row.Rev) } };
  }, 'linkDevice');
}

/**
 * FN: batch variant of api_linkDevice — link SEVERAL catalogue devices to one gym in ONE lock section
 * (picker multi-select + one "Verknüpfen" tap; the client sends the whole selection as one call).
 * Per-device outcome in `results`; idempotent per (Gym_ID, Equipment_ID, Present) via the same deterministic
 * Change_IDs as api_linkDevice, so a crash replays each device from its stored After_Json.
 * @param {string} gymId @param {string[]} equipmentIds
 */
function api_linkDevices(gymId, equipmentIds) {
  return Api_guardCall_(function () {
    gymId = String(gymId || '');
    var ids = Array.isArray(equipmentIds) ? equipmentIds.map(function (e) { return String(e || ''); }) : [];
    if (!DevicesCore.idOk(gymId)) return { err: { code: 'VALIDATION', msg: 'Gym_ID fehlt oder ist ungültig.' } };
    if (!ids.length) return { err: { code: 'VALIDATION', msg: 'Keine Geräte ausgewählt.' } };
    if (ids.length > 50) return { err: { code: 'VALIDATION', msg: 'Zu viele Geräte auf einmal (max 50).' } };
    for (var i = 0; i < ids.length; i++) {
      if (!DevicesCore.eqIdOk(ids[i])) return { err: { code: 'VALIDATION', msg: 'Equipment_ID ungültig: ' + ids[i].slice(0, 40) } };
    }
    var out = ApiJobs_withLock_(function () {
      var ss = Api_ss_();
      var ctx = ApiDev_ctx_(ss);
      ctx.links = ApiJobs_readTable_(Api_sheet_(ss, 'GymEquipment'), API_DEV_LINK_ROWS).rows;
      var results = ids.map(function (eq) {
        var chgId = DevicesCore.changeId('link', gymId, eq, 'yes');
        var r = ApiDev_write_(ss, 'link', chgId, gymId + '/' + eq, 'Geräte verknüpft (Batch): ' + gymId + ' / ' + eq, function (t, nowIso) {
          ctx.nowIso = nowIso;
          return DevicesCore.validateLink(gymId, eq, 'yes', ctx);
        });
        if (r.err) return { equipmentId: eq, ok: false, err: r.err };
        return {
          equipmentId: eq, ok: true, duplicate: !!r.data.duplicate, action: r.data.action || 'update',
          gymItemId: String(r.data.row.Gym_Item_ID), present: String(r.data.row.Present),
          loadShare: String(r.data.row.Load_Share || 'own'), rev: DevicesCore.revOf(r.data.row.Rev)
        };
      });
      return { data: { gymId: gymId, requested: ids.length, saved: results.filter(function (r) { return r.ok && !r.duplicate; }).length, results: results } };
    });
    if (out.busy) return { err: { code: 'LOCK_BUSY' }, retryable: true };
    if (out.err) return { err: out.err };
    Api_bumpVersion_();
    Api_log_('INFO', 'linkDevices', gymId + ' -> ' + ids.length + ' Geräte (batch)', { gymId: gymId, count: ids.length });
    return out;
  }, 'linkDevices');
}

/**
 * FN: set the load sharing of one link (E-9 step 4: the "Dasselbe Modell, Lasten teilen?" confirmation; Ja = shared,
 * switch back to own anytime — D142). Rejects `shared` for generic items (no Equipment_ID); never infers.
 * Idempotent per (Gym_ID, Equipment_ID, share).
 * @param {string} gymId @param {string} equipmentId @param {string} share own|shared
 */
function api_setLoadShare(gymId, equipmentId, share) {
  return Api_guardCall_(function () {
    gymId = String(gymId || ''); equipmentId = String(equipmentId || ''); share = String(share || '');
    var chgId = DevicesCore.changeId('share', gymId, equipmentId, share);
    var out = ApiJobs_withLock_(function () {
      var ss = Api_ss_();
      var ctx = ApiDev_ctx_(ss);
      var links = ApiJobs_readTable_(Api_sheet_(ss, 'GymEquipment'), API_DEV_LINK_ROWS).rows;
      ctx.links = links;
      return ApiDev_write_(ss, 'share', chgId, gymId + '/' + equipmentId, share === 'shared' ? 'Lasten teilen bestätigt (D142)' : 'Lasten teilen zurück auf own', function (t, nowIso) {
        ctx.nowIso = nowIso;
        return DevicesCore.validateLoadShare(gymId, equipmentId, share, ctx);
      });
    });
    if (out.busy) return { err: { code: 'LOCK_BUSY' }, retryable: true };
    if (out.err) return { err: out.err };
    Api_bumpVersion_();
    var row = out.data.row;
    Api_log_('INFO', 'setLoadShare', gymId + '/' + equipmentId + ' -> ' + row.Load_Share, { gymId: gymId, equipmentId: equipmentId });
    return { data: { gymItemId: String(row.Gym_Item_ID), duplicate: out.data.duplicate, loadShare: String(row.Load_Share), rev: DevicesCore.revOf(row.Rev) } };
  }, 'setLoadShare');
}

// ---------- Wave 2 read path (E-9 UI: gym device pages, picker, runner hint) ----------
// Pure reads: no lock, no writes (write_paths_test stays untouched); every value passes through DevicesCore views.
// api_listGymDevices(gymId?)  -> { gyms, links }            (gym list + per-gym link rows incl. Load_Share)
// api_catalogSearch(q?, man?) -> { manufacturers, devices } (seeded EquipmentCatalog, Active only, never hardcoded client-side)
// api_deviceContext(gymId)    -> { gymId, gyms, links, catalog, manufacturers, exerciseDevices, deviceExercises,
//                                  deviceLast, deviceGymLoads } (runner hint + share-confirmation sanity loads)

var API_DEV_CATALOG_ROWS = 2000;
var API_DEV_GYMS_ROWS = 50;
var API_DEV_EXERCISES_ROWS = 1000;
var API_DEV_SETS_ROWS = 800;      // same window as the bootstrap Sets read (Api.gs API_SETS_WINDOW_ROWS)
var API_DEV_SESSIONS_ROWS = 200;

/** Gym view rows for the client. @param {any} ss */
function ApiDev_gymViews_(ss) {
  return ApiJobs_readTable_(Api_sheet_(ss, 'Gyms'), API_DEV_GYMS_ROWS).rows.map(function (g) {
    return { gymId: String(g.Gym_ID || ''), name: String(g.Name || ''), active: Api_isTrue_(g.Active) };
  });
}

/**
 * FN (read): the gyms and the GymEquipment link rows as client views. gymId '' = all gyms (the "Auch in anderen Gyms
 * vorhanden?" checklist needs the other gyms' rows too). @param {string} gymId
 */
function api_listGymDevices(gymId) {
  return Api_guardCall_(function () {
    gymId = String(gymId || '').trim();
    if (gymId && !DevicesCore.idOk(gymId)) return { err: { code: 'VALIDATION', msg: 'Gym_ID ist ungültig.' } };
    var ss = Api_ss_();
    var gyms = ApiDev_gymViews_(ss);
    if (gymId && !gyms.some(function (g) { return g.gymId === gymId; })) return { err: { code: 'VALIDATION', msg: 'Unbekanntes Gym: ' + gymId } };
    var links = ApiJobs_readTable_(Api_sheet_(ss, 'GymEquipment'), API_DEV_LINK_ROWS).rows.map(DevicesCore.linkView);
    if (gymId) links = links.filter(function (l) { return l.gymId === gymId; });
    return { data: { gyms: gyms, links: links } };
  }, 'listGymDevices');
}

/**
 * FN (read): the seeded EquipmentCatalog for the device picker — Active rows only, as views. q is matched token-wise over
 * model + movement + primaryMuscles; manufacturer is a case-insensitive exact chip ('' = all). Both are read filters only
 * (never written), but still length-capped / formula-leading-char-refused like any free text. @param {string} q @param {string} manufacturer
 */
function api_catalogSearch(q, manufacturer) {
  return Api_guardCall_(function () {
    q = String(q || '').trim().slice(0, 100);
    manufacturer = String(manufacturer || '').trim().slice(0, 40);
    if (q && /^[=+\-@]/.test(q)) return { err: { code: 'VALIDATION', msg: 'Suchbegriff beginnt mit einem ungültigen Zeichen.' } };
    if (manufacturer && !/^[A-Za-z0-9 ._-]+$/.test(manufacturer)) return { err: { code: 'VALIDATION', msg: 'Hersteller ist ungültig.' } };
    var ss = Api_ss_();
    var cat = ApiJobs_readTable_(Api_sheet_(ss, 'EquipmentCatalog'), API_DEV_CATALOG_ROWS).rows;
    return { data: { manufacturers: DevicesCore.manufacturersOf(cat), devices: DevicesCore.catalogFilter(cat, q, manufacturer) } };
  }, 'catalogSearch');
}

/** One Sets-window row shaped for Rules.lastLoad (same mapping as the Api.gs bootstrap). @param {any} r @param {Record<string,string>} gymOf @param {(d:any)=>string} fmt */
function ApiDev_setRow_(r, gymOf, fmt) {
  return {
    Set_ID: String(r.Set_ID || ''), Granularity: String(r.Granularity || ''), Date: Rules.isoDateCell(r.Date, fmt),
    Gym: gymOf[String(r.Session_ID || '')] || '', Exercise_ID: String(r.Exercise_ID || ''), Set_No: Number(r.Set_No) || 0,
    Equipment_ID: String(r.Equipment_ID || ''), New_Device: Api_isTrue_(r.New_Device),
    Supersedes_ID: r.Supersedes_ID === '' || r.Supersedes_ID == null ? undefined : String(r.Supersedes_ID),
    Status: String(r.Status || ''), Role: String(r.Role || ''), Weight_Raw: String(r.Weight_Raw || ''),
    Weight_Kg: r.Weight_Kg === '' || r.Weight_Kg == null ? null : Number(r.Weight_Kg), Reps: r.Reps, RIR: r.RIR === '' || r.RIR == null ? null : Number(r.RIR),
    Deviation: Api_isTrue_(r.Deviation), Feedback_Source: String(r.Feedback_Source || 'unknown'), Substitution_Reason: String(r.Substitution_Reason || 'unknown')
  };
}

/** Client view of one lastLoad output row (runner hint + confirmation sanity loads). @param {any} r */
function ApiDev_lastRow_(r) {
  return {
    setId: String(r.Set_ID || ''), date: String(r.Date || ''), gym: String(r.Gym || ''), exerciseId: String(r.Exercise_ID || ''),
    equipmentId: String(r.Equipment_ID || ''), weightKg: r.Weight_Kg == null ? null : Number(r.Weight_Kg), weightRaw: String(r.Weight_Raw || ''),
    reps: r.Reps, rir: r.RIR == null ? null : Number(r.RIR), role: String(r.Role || ''), newDevice: !!r.New_Device, calibration: r.calibration === true
  };
}

/**
 * FN (read): everything the runner hint and the share confirmation need for one session gym. deviceLast runs Rules.lastLoad
 * with the device key (Exercise_ID, Equipment_ID over the shared links, D138) per exercise that has a device in the Sets
 * history; deviceGymLoads gives the most recent load per linked gym of each multi-linked device for the key exercise
 * (spec step 4 sanity check). @param {string} gymId
 */
function api_deviceContext(gymId) {
  return Api_guardCall_(function () {
    gymId = String(gymId || '').trim();
    if (!DevicesCore.idOk(gymId)) return { err: { code: 'VALIDATION', msg: 'Gym_ID fehlt oder ist ungültig.' } };
    var ss = Api_ss_();
    var tz = ss.getSpreadsheetTimeZone();
    var fmt = function (d) { return Utilities.formatDate(d, tz, 'yyyy-MM-dd'); };
    var gyms = ApiDev_gymViews_(ss);
    if (!gyms.some(function (g) { return g.gymId === gymId; })) return { err: { code: 'VALIDATION', msg: 'Unbekanntes Gym: ' + gymId } };
    var linksRaw = ApiJobs_readTable_(Api_sheet_(ss, 'GymEquipment'), API_DEV_LINK_ROWS).rows;
    var links = linksRaw.map(DevicesCore.linkView);
    var cat = ApiJobs_readTable_(Api_sheet_(ss, 'EquipmentCatalog'), API_DEV_CATALOG_ROWS).rows;
    var catalog = cat.filter(function (r) { return DevicesCore.truthy(r.Active); }).map(DevicesCore.catalogView);
    var exRows = ApiJobs_readTable_(Api_sheet_(ss, 'Exercises'), API_DEV_EXERCISES_ROWS).rows;
    /** @type {Record<string, any>} */ var exMap = {};
    /** @type {Record<string, any>} */ var anchors = {};
    exRows.forEach(function (e) {
      exMap[String(e.Exercise_ID)] = { Equipment_Type: String(e.Equipment_Type || ''), Gym_Bound: Api_isTrue_(e.Gym_Bound) };
      anchors[String(e.Exercise_ID)] = { Is_Anchor: e.Is_Anchor };
    });
    var gymOf = {};
    ApiJobs_readTable_(Api_sheet_(ss, 'Sessions'), API_DEV_SESSIONS_ROWS).rows.forEach(function (s) { gymOf[String(s.Session_ID)] = String(s.Gym_ID || ''); });
    var rows = ApiScale_apply_(ss, ApiJobs_readTable_(Api_sheet_(ss, 'Sets'), API_DEV_SETS_ROWS).rows.map(function (r) { return ApiDev_setRow_(r, gymOf, fmt); })); // P8 max-load
    var exerciseDevices = DevicesCore.exerciseDevicesFromSets(rows);
    var deviceExercises = DevicesCore.deviceExercises(exerciseDevices, anchors);
    // deviceLast: lastLoad with the device key for every exercise that has a device in the history
    /** @type {Record<string, any>} */ var deviceLast = {};
    Object.keys(exerciseDevices).forEach(function (exId) {
      var eq = exerciseDevices[exId];
      var l = Rules.lastLoad({ rows: rows, exerciseKey: exId, gym: gymId, exerciseMap: exMap, equipmentId: eq, deviceLinks: linksRaw });
      if (!l.found) return;
      var info = DevicesCore.sharedLinkInfo(links, gymId, eq);
      /** @type {string[]} */ var sharedGyms = [];
      if (info.sharedHere) links.forEach(function (l) { if (l.equipmentId === eq && l.loadShare === 'shared' && sharedGyms.indexOf(l.gymId) < 0) sharedGyms.push(l.gymId); });
      deviceLast[exId] = {
        equipmentId: eq, found: true, crossGym: l.crossGym, sharedGyms: sharedGyms,
        rows: l.rows.map(ApiDev_lastRow_)
      };
    });
    // deviceGymLoads: per multi-linked device, the key exercise's GYM-ONLY last load per linked gym (spec step 4: the
    // confirmation shows the most recent load per gym BEFORE sharing merges them — so no device key here, just (Exercise, Gym))
    /** @type {Record<string, any>} */ var deviceGymLoads = {};
    /** @type {Record<string, string[]>} */ var byEq = {};
    links.forEach(function (l) { if (l.equipmentId) (byEq[l.equipmentId] = byEq[l.equipmentId] || []).push(l.gymId); });
    Object.keys(byEq).forEach(function (eq) {
      var gymsLinked = DevicesCore.linkedGyms(links, eq);
      if (gymsLinked.length < 2) return; // the confirmation only exists for devices linked in >= 2 gyms (spec step 4)
      var exId = deviceExercises[eq] || '';
      /** @type {Record<string, any>} */ var perGym = {};
      gymsLinked.forEach(function (g) {
        var l = Rules.lastLoad({ rows: rows, exerciseKey: exId, gym: g, exerciseMap: exMap });
        perGym[g] = { found: l.found, crossGym: l.crossGym, rows: l.rows.map(ApiDev_lastRow_) };
      });
      deviceGymLoads[eq] = { exerciseId: exId, perGym: perGym };
    });
    return { data: {
      gymId: gymId, gyms: gyms, links: links, catalog: catalog, manufacturers: DevicesCore.manufacturersOf(cat),
      exerciseDevices: exerciseDevices, exerciseDevicesAtGym: DevicesCore.exerciseDevicesAtGym(exMap, links, catalog, gymId),
      deviceExercises: deviceExercises, deviceLast: deviceLast, deviceGymLoads: deviceGymLoads
    } };
  }, 'deviceContext');
}
