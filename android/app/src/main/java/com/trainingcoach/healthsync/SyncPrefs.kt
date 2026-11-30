package com.trainingcoach.healthsync

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import org.json.JSONArray
import org.json.JSONObject
import java.time.LocalDate

private val Context.dataStore: DataStore<Preferences> by preferencesDataStore(name = "sync_prefs")

/**
 * Persisted state: server URL + secret (Settings screen), sync automatism (time + enabled) and transfer period,
 * last successful sync, the pending op queue (ops leave it only after the server acked them, so an offline sync
 * is not lost), the manual circumferences (only transferred after an explicit OK in the main screen) and the
 * per-day manual edits (overrides) that win over the Health Connect values in preview and sync.
 */
object SyncPrefs {
    private val KEY_URL = stringPreferencesKey("server_url")
    private val KEY_SECRET = stringPreferencesKey("secret")
    private val KEY_LAST_SYNC = stringPreferencesKey("last_sync_iso")
    private val KEY_PENDING = stringPreferencesKey("pending_ops_json")
    private val KEY_STATUS = stringPreferencesKey("last_status")
    private val KEY_MEASURES = stringPreferencesKey("measures_json")
    private val KEY_SYNC_TIME = stringPreferencesKey("sync_time")
    private val KEY_AUTO_SYNC = stringPreferencesKey("auto_sync_enabled")
    private val KEY_PERIOD_DAYS = stringPreferencesKey("period_days")
    private val KEY_HISTORY_DAYS = stringPreferencesKey("history_days")
    private val KEY_OVERRIDES = stringPreferencesKey("overrides_json")
    private val KEY_REMINDER_ENABLED = stringPreferencesKey("reminder_enabled")
    private val KEY_REMINDER_DAY = stringPreferencesKey("reminder_day")
    private val KEY_REMINDER_TIME = stringPreferencesKey("reminder_time")

    const val DEFAULT_SYNC_TIME = "07:30"
    const val DEFAULT_PERIOD_DAYS = 1 // gestern + heute
    const val HISTORY_UNLIMITED = 0 // table shows the full stored history
    const val DEFAULT_REMINDER_TIME = "09:00"
    const val DEFAULT_REMINDER_DAY = 7 // Sunday

    /** Fields a table cell can edit (OpsMapper.applyOverrides consumes the same keys). */
    val EDITABLE_FIELDS = listOf(
        "weight", "bodyFat", "kcal", "protein", "carbs", "fat", "steps",
        "sleep", "sleepDeep", "sleepRem", "sleepLight", "sleepAwake", "sleepQuality"
    )

    val Context.serverUrl: Flow<String> get() = dataStore.data.map { it[KEY_URL] ?: "" }
    val Context.secret: Flow<String> get() = dataStore.data.map { it[KEY_SECRET] ?: "" }
    val Context.lastSyncIso: Flow<String> get() = dataStore.data.map { it[KEY_LAST_SYNC] ?: "" }
    val Context.lastStatus: Flow<String> get() = dataStore.data.map { it[KEY_STATUS] ?: "Noch kein Sync." }
    val Context.measuresJson: Flow<String> get() = dataStore.data.map { it[KEY_MEASURES] ?: "" }
    val Context.syncTime: Flow<String> get() = dataStore.data.map { it[KEY_SYNC_TIME] ?: DEFAULT_SYNC_TIME }
    val Context.autoSyncEnabled: Flow<Boolean> get() = dataStore.data.map { (it[KEY_AUTO_SYNC] ?: "true") == "true" }
    val Context.periodDays: Flow<Int> get() = dataStore.data.map { it[KEY_PERIOD_DAYS]?.toIntOrNull() ?: DEFAULT_PERIOD_DAYS }
    val Context.historyDays: Flow<Int> get() = dataStore.data.map { it[KEY_HISTORY_DAYS]?.toIntOrNull() ?: HISTORY_UNLIMITED }
    val Context.reminderEnabled: Flow<Boolean> get() = dataStore.data.map { (it[KEY_REMINDER_ENABLED] ?: "true") == "true" }
    val Context.reminderDay: Flow<Int> get() = dataStore.data.map { it[KEY_REMINDER_DAY]?.toIntOrNull() ?: DEFAULT_REMINDER_DAY }
    val Context.reminderTime: Flow<String> get() = dataStore.data.map { it[KEY_REMINDER_TIME] ?: DEFAULT_REMINDER_TIME }

    /** Manually entered circumferences (cm) as JSON {"waist":..,"chest":..,"arm":..,"thigh":..}; empty = none. */
    suspend fun Context.saveMeasures(measures: Map<String, Double>) {
        dataStore.edit { it[KEY_MEASURES] = JSONObject(measures).toString() }
    }

    /** @return the stored manual circumferences, or null when none/empty */
    suspend fun Context.measures(): Map<String, Double>? {
        val raw = dataStore.data.first()[KEY_MEASURES] ?: ""
        if (raw.isBlank()) return null
        return try {
            val o = JSONObject(raw)
            listOf("waist", "chest", "arm", "thigh").mapNotNull { k ->
                if (o.has(k) && !o.isNull(k)) k to o.getDouble(k) else null
            }.toMap().ifEmpty { null }
        } catch (e: Exception) { null }
    }

    suspend fun Context.saveConfig(url: String, secret: String) {
        dataStore.edit { it[KEY_URL] = url.trim().trimEnd('/'); it[KEY_SECRET] = secret.trim() }
    }

    /** Sync automatism + transfer period + preview history (Settings screen); rescheduling is the caller's job. */
    suspend fun Context.saveSyncConfig(syncTime: String, autoSyncEnabled: Boolean, periodDays: Int, historyDays: Int) {
        dataStore.edit {
            it[KEY_SYNC_TIME] = syncTime.trim()
            it[KEY_AUTO_SYNC] = if (autoSyncEnabled) "true" else "false"
            it[KEY_PERIOD_DAYS] = periodDays.coerceAtLeast(0).toString()
            it[KEY_HISTORY_DAYS] = historyDays.coerceAtLeast(0).toString()
        }
    }

    /** Weekly body measures reminder configuration. */
    suspend fun Context.saveReminderConfig(enabled: Boolean, dayOfWeek: Int, time: String) {
        dataStore.edit {
            it[KEY_REMINDER_ENABLED] = if (enabled) "true" else "false"
            it[KEY_REMINDER_DAY] = dayOfWeek.coerceIn(1, 7).toString()
            it[KEY_REMINDER_TIME] = time.trim()
        }
    }

    suspend fun Context.setStatus(s: String) { dataStore.edit { it[KEY_STATUS] = s } }

    suspend fun Context.setLastSync(iso: String) { dataStore.edit { it[KEY_LAST_SYNC] = iso } }

    /** Manual per-day edits as JSON {"yyyy-MM-dd": {"field": value}}; they win over Health Connect values. */
    suspend fun Context.overrides(): Map<LocalDate, Map<String, Double>> {
        val raw = dataStore.data.first()[KEY_OVERRIDES] ?: ""
        if (raw.isBlank()) return emptyMap()
        return try {
            val o = JSONObject(raw)
            o.keys().asSequence().mapNotNull { dateStr ->
                val day = o.optJSONObject(dateStr) ?: return@mapNotNull null
                val fields = EDITABLE_FIELDS.mapNotNull { f ->
                    if (day.has(f) && !day.isNull(f)) f to day.getDouble(f) else null
                }.toMap()
                LocalDate.parse(dateStr) to fields
            }.toMap()
        } catch (e: Exception) { emptyMap() }
    }

    /** Sets or clears (value = null) one manual edit; empty days are dropped. */
    suspend fun Context.setOverride(date: LocalDate, field: String, value: Double?) {
        dataStore.edit { p ->
            val o = try { JSONObject(p[KEY_OVERRIDES] ?: "{}") } catch (e: Exception) { JSONObject() }
            val dayKey = date.toString()
            if (value == null) {
                val day = o.optJSONObject(dayKey)
                if (day != null) {
                    day.remove(field)
                    if (day.length() == 0) o.remove(dayKey) else o.put(dayKey, day)
                }
            } else {
                val day = o.optJSONObject(dayKey) ?: JSONObject()
                day.put(field, value)
                o.put(dayKey, day)
            }
            p[KEY_OVERRIDES] = o.toString()
        }
    }

    /** Clears all manual per-day table edits. */
    suspend fun Context.clearOverrides() {
        dataStore.edit { it.remove(KEY_OVERRIDES) }
    }

    /** Pending ops as raw JSON strings, oldest first. */
    suspend fun Context.pendingOps(): List<String> {
        val raw = dataStore.data.first()[KEY_PENDING] ?: "[]"
        return try {
            JSONArray(raw).let { a -> List(a.length()) { a.getString(it) } }
        } catch (e: Exception) { emptyList() }
    }

    suspend fun Context.addPendingOps(opsJson: List<String>) {
        if (opsJson.isEmpty()) return
        dataStore.edit { p ->
            val a = JSONArray(p[KEY_PENDING] ?: "[]")
            opsJson.forEach { a.put(it) }
            p[KEY_PENDING] = a.toString()
        }
    }

    /** Removes the first [count] pending ops (they were acked by the server). */
    suspend fun Context.removePendingOps(count: Int) {
        if (count <= 0) return
        dataStore.edit { p ->
            val a = JSONArray(p[KEY_PENDING] ?: "[]")
            val out = JSONArray()
            for (i in count until a.length()) out.put(a.getString(i))
            p[KEY_PENDING] = out.toString()
        }
    }
}
