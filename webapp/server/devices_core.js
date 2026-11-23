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
   * Validate api_linkDevice(gymId, equipmentId, present). Idempotent by (Gym_ID, Equipment_ID): an existing link with the
   * same Present is a duplicate (no write); a different Present rewrites the row in place (Rev+1, Load_Share preserved).
   * @param {string} gymId @param {string} equipmentId @param {string} present @param {{knownGyms:string[], knownEquipment:Record<string,any>, links:any[], nowIso:string}} ctx
   * @returns {{ok:true, duplicate:boolean, action?:string, existing?:any, row?:any}|{ok:false, err:{code:string,msg:string}}}
   */
  function validateLink(gymId, equipmentId, present, ctx) {
    gymId = String(gymId || ''); equipmentId = String(equipmentId || ''); present = String(present || '');
    if (!idOk(gymId)) return bad('VALIDATION', 'Gym_ID fehlt oder ist ungültig.');
    if (!idOk(equipmentId)) return bad('VALIDATION', 'Equipment_ID fehlt oder ist ungültig.');
    if ((ctx.knownGyms || []).indexOf(gymId) < 0) return bad('VALIDATION', 'Unbekanntes Gym: ' + gymId);
    if (!ctx.knownEquipment || !ctx.knownEquipment[equipmentId]) return bad('VALIDATION', 'Unbekanntes Gerät (nicht im EquipmentCatalog): ' + equipmentId);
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
    if (!idOk(equipmentId)) return bad('VALIDATION', 'Equipment_ID fehlt — Geräte ohne Equipment_ID (Generic_Name) können keine Lasten teilen.');
    if (LOAD_SHARE_VALUES.indexOf(share) < 0) return bad('VALIDATION', 'Load_Share muss own|shared sein.');
    var existing = findLink(ctx.links, gymId, equipmentId);
    if (!existing) return bad('VALIDATION', 'Kein Link für dieses Gerät in diesem Gym — zuerst Gerät verknüpfen (api_linkDevice).');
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

  return {
    PRESENT_VALUES: PRESENT_VALUES, LOAD_SHARE_VALUES: LOAD_SHARE_VALUES,
    revOf: revOf, idOk: idOk, slug: slug, gymItemId: gymItemId, findLink: findLink,
    validateLink: validateLink, validateLoadShare: validateLoadShare, changeId: changeId
  };
})();

if (typeof module !== 'undefined') module.exports = DevicesCore;
