// @ts-check
'use strict';
/**
 * E-9 shared devices core (E-9-shared-devices.md, D137/D138/D142). PURE: no Sheet, no clock (nowIso is passed in), no lock;
 * Api_devices.gs does the I/O. Ships as DevicesCore.gs via build.mjs (server/<x>_core.js -> <X>Core.gs).
 *
 * Device entity = EquipmentCatalog row (TAB-32, D137); link = GymEquipment row (TAB-33) with Equipment_ID set.
 * Load_Share=shared is only ever set by the explicit confirmation tap (api_setLoadShare, D142) — never inferred from
 * manufacturer, model, Equipment_Type or presence, and never for generic items (rows without Equipment_ID).
 */
var DevicesCore = (function () {

  var PRESENT_VALUES = ['yes', 'no', 'unknown'];
  var LOAD_SHARE_VALUES = ['own', 'shared'];

  /** @param {any} v @returns {number} */
  function revOf(v) { var n = Number(v); return isFinite(n) ? n : 0; }

  /** Same rule as ApiCore.idOk: no leading - (formula char in CSV/Excel exports, P21). @param {any} v */
  function idOk(v) { return typeof v === 'string' && /^[A-Za-z0-9_:.][A-Za-z0-9_:.-]{0,63}$/.test(v); }

  /** Equipment_ID rule: same chars as idOk (P21), but a higher cap — catalog IDs are imported and never change (D137), and gym80 "Pure Kraft (Plate Loaded)" slugs reach 89 chars, beyond the 64-char idOk (which serves prefixed Job_ID/Op_ID). @param {any} v */
  function eqIdOk(v) { return typeof v === 'string' && /^[A-Za-z0-9_:.][A-Za-z0-9_:.-]{0,127}$/.test(v); }

  /** @param {string} s */
  function slug(s) { return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, ''); }

  /** Deterministic link key for a device in a gym (same scheme as the importer's GI_<gym>_<name>). @param {string} gymId @param {string} equipmentId */
  function gymItemId(gymId, equipmentId) {
    return 'GI_' + slug(String(gymId).replace(/^GYM_/i, '')) + '_' + slug(equipmentId);
  }

  /** @param {string} code @param {string} msg @returns {{ok:false, err:{code:string,msg:string}}} */
  function bad(code, msg) { return /** @type {{ok:false, err:{code:string,msg:string}}} */ ({ ok: false, err: { code: code, msg: msg } }); }

  /**
   * Find the link row for (Gym_ID, Equipment_ID). @param {any[]} links GymEquipment rows (objects) @param {string} gymId @param {string} equipmentId */
  function findLink(links, gymId, equipmentId) {
    /** @type {any|null} */ var found = null;
    (links || []).forEach(function (l) {
      if (String(l.Gym_ID) === gymId && String(l.Equipment_ID) === equipmentId) found = l;
    });
    return found;
  }

  /**
   * Validate one link (api_linkDevices calls it per device; gymId, equipmentId, present). Idempotent by (Gym_ID, Equipment_ID): an existing link with the
   * same Present is a duplicate (no write); a different Present rewrites the row in place (Rev+1, Load_Share preserved).
   * @param {string} gymId @param {string} equipmentId @param {string} present @param {{knownGyms:string[], knownEquipment:Record<string,any>, links:any[], nowIso:string}} ctx
   * @returns {{ok:true, duplicate:boolean, action?:string, existing?:any, row?:any}|{ok:false, err:{code:string,msg:string}}}
   */
  function validateLink(gymId, equipmentId, present, ctx) {
    gymId = String(gymId || ''); equipmentId = String(equipmentId || ''); present = String(present || '');
    if (!idOk(gymId)) return bad('VALIDATION', 'Gym_ID fehlt oder ist ungültig.');
    if (!eqIdOk(equipmentId)) return bad('VALIDATION', 'Equipment_ID fehlt oder ist ungültig.');
    if ((ctx.knownGyms || []).indexOf(gymId) < 0) return bad('VALIDATION', 'Unbekanntes Gym: ' + gymId);
    if (!ctx.knownEquipment || !Object.prototype.hasOwnProperty.call(ctx.knownEquipment, equipmentId) || !ctx.knownEquipment[equipmentId]) return bad('VALIDATION', 'Unbekanntes Gerät (nicht im EquipmentCatalog): ' + equipmentId);
    if (PRESENT_VALUES.indexOf(present) < 0) return bad('VALIDATION', 'Present-Wert ist ungültig.');
    var existing = findLink(ctx.links, gymId, equipmentId);
    if (existing) {
      if (String(existing.Present) === present) return { ok: true, duplicate: true, existing: existing };
      /** @type {Record<string, any>} */ var upd = {}; Object.keys(existing).forEach(function (k) { upd[k] = existing[k]; });
      upd.Present = present; upd.Updated_At = ctx.nowIso; upd.Rev = revOf(existing.Rev) + 1;
      return { ok: true, duplicate: false, action: 'update', existing: existing, row: upd };
    }
    return {
      ok: true, duplicate: false, action: 'create',
      row: {
        Gym_Item_ID: gymItemId(gymId, equipmentId), Gym_ID: gymId, Equipment_ID: equipmentId, Generic_Name: '',
        Present: present, Notes: '', Source: 'user', Updated_At: ctx.nowIso,
        Load_Share: 'own', // D142: a new link starts `own`; `shared` only via the confirmation tap (api_setLoadShare)
        Rev: 1
      }
    };
  }

  /**
   * Validate api_setLoadShare(gymId, equipmentId, share). Rejects `shared` for generic items (no Equipment_ID) — never infers.
   * The link row must exist. Same share again = duplicate (no write); switching back to `own` is allowed (D142).
   * @param {string} gymId @param {string} equipmentId @param {string} share @param {{knownGyms:string[], links:any[], nowIso:string}} ctx
   * @returns {{ok:true, duplicate:boolean, action?:string, existing?:any, row?:any}|{ok:false, err:{code:string,msg:string}}}
   */
  function validateLoadShare(gymId, equipmentId, share, ctx) {
    gymId = String(gymId || ''); equipmentId = String(equipmentId || ''); share = String(share || '');
    if (!idOk(gymId)) return bad('VALIDATION', 'Gym_ID fehlt oder ist ungültig.');
    if (!eqIdOk(equipmentId)) return bad('VALIDATION', 'Equipment_ID fehlt — Geräte ohne Equipment_ID (Generic_Name) können keine Lasten teilen.');
    if (LOAD_SHARE_VALUES.indexOf(share) < 0) return bad('VALIDATION', 'Load_Share muss own|shared sein.');
    var existing = findLink(ctx.links, gymId, equipmentId);
    if (!existing) return bad('VALIDATION', 'Kein Link für dieses Gerät in diesem Gym — zuerst Gerät verknüpfen (api_linkDevices).');
    if (String(existing.Equipment_ID || '') !== equipmentId) return bad('VALIDATION', 'Link-Zeile hat kein Equipment_ID — Generika werden nie geteilt.');
    if (String(existing.Load_Share || 'own') === share) return { ok: true, duplicate: true, existing: existing };
    /** @type {Record<string, any>} */ var upd = {}; Object.keys(existing).forEach(function (k) { upd[k] = existing[k]; });
    upd.Load_Share = share; upd.Updated_At = ctx.nowIso; upd.Rev = revOf(existing.Rev) + 1;
    return { ok: true, duplicate: false, action: 'update', existing: existing, row: upd };
  }

  /** Deterministic Change_ID for crash replay (idempotent per gym+device+value; toggling back gets its own id).
   * @param {string} kind @param {string} gymId @param {string} equipmentId @param {string} value @returns {string} */
  function changeId(kind, gymId, equipmentId, value) {
    return ('CHG_' + kind + '_' + gymId + '_' + equipmentId + '_' + value).replace(/[^A-Za-z0-9_.:-]/g, '');
  }

  // ---------- Wave 2 read helpers (pure; the gym/device pages and the runner hint read through these views) ----------

  /** @param {any} v @returns {boolean} same truthy rule as Api.gs Api_isTrue_ */
  function truthy(v) { return v === true || String(v == null ? '' : v).toUpperCase() === 'TRUE'; }

  /**
   * Client view of one GymEquipment row (E-9 Wave 2 gym pages + runner deviceCtx). Present/Load_Share fall back to the
   * safe defaults (unknown/own) when a legacy row predates the columns. @param {any} row @returns {any} */
  function linkView(row) {
    var present = PRESENT_VALUES.indexOf(String(row.Present || '')) >= 0 ? String(row.Present) : 'unknown';
    var share = LOAD_SHARE_VALUES.indexOf(String(row.Load_Share || '')) >= 0 ? String(row.Load_Share) : 'own';
    return {
      gymItemId: String(row.Gym_Item_ID || ''), gymId: String(row.Gym_ID || ''), equipmentId: String(row.Equipment_ID || ''),
      genericName: String(row.Generic_Name || ''), present: present, loadShare: share,
      notes: String(row.Notes || ''), rev: revOf(row.Rev), updatedAt: String(row.Updated_At || '')
    };
  }

  /**
   * Client view of one EquipmentCatalog row (device picker). @param {any} row @returns {any} */
  function catalogView(row) {
    return {
      equipmentId: String(row.Equipment_ID || ''), manufacturer: String(row.Manufacturer || ''), productLine: String(row.Product_Line || ''),
      model: String(row.Model || ''), equipmentType: String(row.Equipment_Type || ''), loading: String(row.Loading || ''),
      primaryMuscles: String(row.Primary_Muscles || ''), movement: String(row.Movement || ''),
      musclesVerified: truthy(row.Muscles_Verified), active: truthy(row.Active)
    };
  }

  /** Distinct manufacturers of ACTIVE catalogue rows, sorted (the picker's chips come from the data, never hardcoded). @param {any[]} catalogRows @returns {string[]} */
  function manufacturersOf(catalogRows) {
    /** @type {Record<string, boolean>} */ var seen = {};
    (catalogRows || []).forEach(function (r) {
      if (!truthy(r.Active)) return;
      var m = String(r.Manufacturer || '').trim();
      if (m) seen[m] = true;
    });
    return Object.keys(seen).sort(function (a, b) { return a.toLowerCase() < b.toLowerCase() ? -1 : 1; });
  }

  /**
   * Filter ACTIVE catalogue rows by manufacturer ('' = all, case-insensitive) and free text q: every lowercase token of q
   * must hit model + movement + primaryMuscles (name, movement, muscle). @param {any[]} catalogRows @param {string} q @param {string} manufacturer
   * @returns {any[]} catalog views */
  function catalogFilter(catalogRows, q, manufacturer) {
    var man = String(manufacturer || '').trim().toLowerCase();
    var toks = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
    return (catalogRows || []).filter(function (r) {
      if (!truthy(r.Active)) return false;
      if (man && String(r.Manufacturer || '').trim().toLowerCase() !== man) return false;
      var hay = (String(r.Model || '') + ' ' + String(r.Movement || '') + ' ' + String(r.Primary_Muscles || '')).toLowerCase();
      return toks.every(function (t) { return hay.indexOf(t) >= 0; });
    }).map(catalogView);
  }

  /**
   * Exercise_ID -> Equipment_ID: the device actually used, taken from the NEWEST set row (Date, then Set_No) per exercise that
   * carries an Equipment_ID. Skipped rows never win; no guessing for exercises without a device row. @param {any[]} setRows rows with Exercise_ID/Equipment_ID/Date/Set_No/Status
   * @returns {Record<string, string>} */
  function exerciseDevicesFromSets(setRows) {
    /** @type {Record<string, {eq:string, date:string, no:number}>} */ var best = {};
    (setRows || []).forEach(function (r) {
      var eq = String(r.Equipment_ID || '');
      var ex = String(r.Exercise_ID || '');
      if (!eq || !ex || String(r.Status || '') === 'skipped') return;
      var d = String(r.Date || ''), no = Number(r.Set_No) || 0;
      var cur = best[ex];
      if (!cur || d > cur.date || (d === cur.date && no >= cur.no)) best[ex] = { eq: eq, date: d, no: no };
    });
    /** @type {Record<string, string>} */ var out = {};
    Object.keys(best).forEach(function (ex) { out[ex] = best[ex].eq; });
    return out;
  }

  /**
   * Exercise_ID -> Equipment_ID derived from the LINKS (no Sets history needed, so the very first set on a device already
   * carries it): for each exercise with an Equipment_Type, the devices linked Present=yes at the gym whose catalogue row has
   * the same Equipment_Type; exactly one candidate wins, ambiguous or none -> '' (never guessed). Links to unknown catalogue
   * rows are ignored. @param {Record<string, {Equipment_Type?:string, Gym_Bound?:boolean}>} exMap @param {any[]} links linkView rows @param {any[]} catalog catalogView rows @param {string} gymId
   * @returns {Record<string, string>} */
  function exerciseDevicesAtGym(exMap, links, catalog, gymId) {
    /** @type {Record<string, string>} */ var typeOfEq = {};
    (catalog || []).forEach(function (c) { if (c && c.equipmentId) typeOfEq[String(c.equipmentId)] = String(c.equipmentType || ''); });
    /** @type {Record<string, string[]>} */ var byType = {}; // Equipment_Type -> candidate Equipment_IDs at this gym, present=yes, known in catalogue
    (links || []).forEach(function (l) {
      if (!l || String(l.gymId || '') !== String(gymId)) return;
      if (String(l.present || '') !== 'yes') return;
      var eq = String(l.equipmentId || '');
      var t = typeOfEq[eq];
      if (!eq || t === undefined || t === '') return;
      (byType[t] = byType[t] || []).push(eq);
    });
    /** @type {Record<string, string>} */ var out = {};
    Object.keys(exMap || {}).forEach(function (ex) {
      var t = String((exMap[ex] && exMap[ex].Equipment_Type) || '');
      if (!t) return;
      var cands = byType[t] || [];
      if (cands.length === 1) out[ex] = cands[0]; // ambiguous (two cable stations) or none: no entry, no guessing
    });
    return out;
  }

  /**
   * Reverse map equipmentId -> key exercise (anchor exercises win, else the first seen). Used for the "most recent load per
   * gym" sanity check on the share confirmation. @param {Record<string, string>} exerciseDevices @param {Record<string, any>} anchorMap Exercise_ID -> row (or Is_Anchor value)
   * @returns {Record<string, string>} */
  function deviceExercises(exerciseDevices, anchorMap) {
    /** @type {Record<string, {ex:string, anchor:boolean}>} */ var pick = {};
    Object.keys(exerciseDevices || {}).forEach(function (ex) {
      var eq = exerciseDevices[ex];
      var a = anchorMap ? anchorMap[ex] : null;
      var anchor = !!(a && truthy(a.Is_Anchor !== undefined ? a.Is_Anchor : a));
      var cur = pick[eq];
      if (!cur || (anchor && !cur.anchor)) pick[eq] = { ex: ex, anchor: anchor };
    });
    /** @type {Record<string, string>} */ var out = {};
    Object.keys(pick).forEach(function (eq) { out[eq] = pick[eq].ex; });
    return out;
  }

  /**
   * Distinct gyms with this device linked (Present=yes rows with the Equipment_ID) — the >= 2 rule of the share
   * confirmation (spec step 4). @param {any[]} links link views (or raw rows) @param {string} equipmentId @returns {string[]} */
  function linkedGyms(links, equipmentId) {
    /** @type {Record<string, boolean>} */ var gyms = {};
    (links || []).forEach(function (l) {
      var eq = String(l.equipmentId !== undefined ? l.equipmentId : l.Equipment_ID);
      var g = String(l.gymId !== undefined ? l.gymId : l.Gym_ID);
      var p = String(l.present !== undefined ? l.present : l.Present);
      if (eq === equipmentId && p === 'yes' && g) gyms[g] = true;
    });
    return Object.keys(gyms);
  }

  /**
   * Shared-link info for one (gymId, equipmentId) over link views (or raw rows): the current gym's link plus the other gyms
   * whose link is confirmed `shared` (D138/D142). @param {any[]} links @param {string} gymId @param {string} equipmentId
   * @returns {{mine:any|null, otherSharedGyms:string[], sharedHere:boolean}} */
  function sharedLinkInfo(links, gymId, equipmentId) {
    /** @type {any|null} */ var mine = null;
    /** @type {string[]} */ var others = [];
    (links || []).forEach(function (l) {
      var eq = String(l.equipmentId !== undefined ? l.equipmentId : l.Equipment_ID);
      if (eq !== equipmentId) return;
      var g = String(l.gymId !== undefined ? l.gymId : l.Gym_ID);
      var share = String(l.loadShare !== undefined ? l.loadShare : l.Load_Share);
      if (g === gymId) mine = l;
      else if (share === 'shared' && others.indexOf(g) < 0) others.push(g);
    });
    return { mine: mine, otherSharedGyms: others, sharedHere: !!(mine && String(mine.loadShare !== undefined ? mine.loadShare : mine.Load_Share) === 'shared') };
  }

  return {
    PRESENT_VALUES: PRESENT_VALUES, LOAD_SHARE_VALUES: LOAD_SHARE_VALUES,
    revOf: revOf, idOk: idOk, eqIdOk: eqIdOk, slug: slug, gymItemId: gymItemId, findLink: findLink,
    validateLink: validateLink, validateLoadShare: validateLoadShare, changeId: changeId,
    truthy: truthy, linkView: linkView, catalogView: catalogView, manufacturersOf: manufacturersOf, catalogFilter: catalogFilter,
    exerciseDevicesFromSets: exerciseDevicesFromSets, exerciseDevicesAtGym: exerciseDevicesAtGym, deviceExercises: deviceExercises, linkedGyms: linkedGyms, sharedLinkInfo: sharedLinkInfo
  };
})();

if (typeof module !== 'undefined') module.exports = DevicesCore;
