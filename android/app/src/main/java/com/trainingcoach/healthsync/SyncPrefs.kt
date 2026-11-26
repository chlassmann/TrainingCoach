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

private val Context.dataStore: DataStore<Preferences> by preferencesDataStore(name = "sync_prefs")

/**
 * Persisted state: server URL + secret (entered once in the UI), last successful sync, and the pending op queue
 * (ops are appended before sending and removed only after the server acked them, so an offline sync is not lost).
 */
object SyncPrefs {
    private val KEY_URL = stringPreferencesKey("server_url")
    private val KEY_SECRET = stringPreferencesKey("secret")
    private val KEY_LAST_SYNC = stringPreferencesKey("last_sync_iso")
    private val KEY_PENDING = stringPreferencesKey("pending_ops_json")
    private val KEY_STATUS = stringPreferencesKey("last_status")

    val Context.serverUrl: Flow<String> get() = dataStore.data.map { it[KEY_URL] ?: "" }
    val Context.secret: Flow<String> get() = dataStore.data.map { it[KEY_SECRET] ?: "" }
    val Context.lastSyncIso: Flow<String> get() = dataStore.data.map { it[KEY_LAST_SYNC] ?: "" }
    val Context.lastStatus: Flow<String> get() = dataStore.data.map { it[KEY_STATUS] ?: "Noch kein Sync." }

    suspend fun Context.saveConfig(url: String, secret: String) {
        dataStore.edit { it[KEY_URL] = url.trim().trimEnd('/'); it[KEY_SECRET] = secret.trim() }
    }

    suspend fun Context.setStatus(s: String) { dataStore.edit { it[KEY_STATUS] = s } }

    suspend fun Context.setLastSync(iso: String) { dataStore.edit { it[KEY_LAST_SYNC] = iso } }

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
