// E-9 shared devices (D137/D138/D142): link a catalogue device to a gym (api_linkDevice) and confirm/switch the load
// sharing per link (api_setLoadShare). I/O ONLY: all rules are DevicesCore (devices_core.js -> dist/DevicesCore.gs).
// Reuses Api.gs (guard, Api_ss_, Api_sheet_, Api_readTail_, Api_log_, Api_bumpVersion_) and Api_jobs.gs
// (ApiJobs_withLock_, ApiJobs_readTable_, ApiJobs_appendRow_, ApiJobs_cell_).
// All helpers start with ApiDev_ (one shared Apps Script global scope).
//
// LOCKING: validate + ChangeLog + GymEquipment write are ONE script-lock section. ChangeLog is written FIRST with the
// deterministic Change_ID (CHG_link_/CHG_share_ + gym + device + value), so a crash after it replays from the stored
// After_Json (idempotent per gym+device+value; toggling own<->shared gets its own Change_ID, same pattern as api_saveConfig).
// Load_Share=shared is only ever set by api_setLoadShare after the user's confirmation tap — never inferred (D142).
var API_DEV_LINK_ROWS = 500;   // GymEquipment full read window (small tab: one row per gym item)
var API_DEV_CHANGELOG_ROWS = 400;

/** @param {string[]} header @param {any[]} row @returns {any} */
function ApiDev_obj_(header, row) {
  var o = {};
  header.forEach(function (h, i) { o[h] = row[i]; });
  return o;
}

/**
 * Rewrite one existing GymEquipment row in place (keyed by Gym_Item_ID; every cell through ApiCore.safeText, text format)
 * or append via ApiJobs_appendRow_ (safeText inside). Caller holds the lock. @returns {boolean} true when an existing row was rewritten
 */
function ApiDev_upsert_(ss, t, rowObj) {
  var sh = Api_sheet_(ss, 'GymEquipment');
  for (var i = t.rows.length - 1; i >= 0; i--) {
    if (String(t.rows[i].Gym_Item_ID) !== String(rowObj.Gym_Item_ID)) continue; // t.rows are objects keyed by header name
    var rng = sh.getRange(t.firstRow + i, 1, 1, t.header.length);
    rng.setNumberFormat('@');
    rng.setValues([t.header.map(function (h) { return ApiCore.safeText(ApiJobs_cell_(rowObj[h]), 50000); })]); // formula guard for every rewritten cell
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
  return guard(function () {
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
 * FN: set the load sharing of one link (E-9 step 4: the "Dasselbe Modell, Lasten teilen?" confirmation; Ja = shared,
 * switch back to own anytime — D142). Rejects `shared` for generic items (no Equipment_ID); never infers.
 * Idempotent per (Gym_ID, Equipment_ID, share).
 * @param {string} gymId @param {string} equipmentId @param {string} share own|shared
 */
function api_setLoadShare(gymId, equipmentId, share) {
  return guard(function () {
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
