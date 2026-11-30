package com.trainingcoach.healthsync

import android.app.Application
import androidx.health.connect.client.HealthConnectClient
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.trainingcoach.healthsync.SyncPrefs.clearOverrides
import com.trainingcoach.healthsync.SyncPrefs.historyDays
import com.trainingcoach.healthsync.SyncPrefs.lastStatus
import com.trainingcoach.healthsync.SyncPrefs.lastSyncIso
import com.trainingcoach.healthsync.SyncPrefs.measuresJson
import com.trainingcoach.healthsync.SyncPrefs.overrides
import com.trainingcoach.healthsync.SyncPrefs.periodDays
import com.trainingcoach.healthsync.SyncPrefs.reminderDay
import com.trainingcoach.healthsync.SyncPrefs.reminderEnabled
import com.trainingcoach.healthsync.SyncPrefs.reminderTime
import com.trainingcoach.healthsync.SyncPrefs.saveConfig
import com.trainingcoach.healthsync.SyncPrefs.saveMeasures
import com.trainingcoach.healthsync.SyncPrefs.saveReminderConfig
import com.trainingcoach.healthsync.SyncPrefs.saveSyncConfig
import com.trainingcoach.healthsync.SyncPrefs.secret
import com.trainingcoach.healthsync.SyncPrefs.serverUrl
import com.trainingcoach.healthsync.SyncPrefs.setStatus
import com.trainingcoach.healthsync.SyncPrefs.setOverride
import com.trainingcoach.healthsync.SyncPrefs.syncTime
import com.trainingcoach.healthsync.SyncPrefs.autoSyncEnabled
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

data class MainUiState(
    val serverUrl: String = "",
    val secret: String = "",
    val measuresJson: String = "",
    val lastSyncIso: String = "",
    val status: String = "Noch kein Sync.",
    val isLoaded: Boolean = false,
    val previewDays: List<DayData> = emptyList(),
    val isPreviewLoading: Boolean = false,
    val syncTime: String = SyncPrefs.DEFAULT_SYNC_TIME,
    val autoSyncEnabled: Boolean = true,
    val periodDays: Int = SyncPrefs.DEFAULT_PERIOD_DAYS,
    val historyDays: Int = SyncPrefs.HISTORY_UNLIMITED,
    val reminderEnabled: Boolean = true,
    val reminderDay: Int = SyncPrefs.DEFAULT_REMINDER_DAY,
    val reminderTime: String = SyncPrefs.DEFAULT_REMINDER_TIME,
)

private data class ConfigState(
    val url: String,
    val secret: String,
    val measures: String,
    val lastSync: String,
    val status: String,
    val syncTime: String,
    val autoSync: Boolean,
    val periodDays: Int,
    val historyDays: Int,
    val reminderEnabled: Boolean,
    val reminderDay: Int,
    val reminderTime: String,
)

class MainViewModel(application: Application) : AndroidViewModel(application) {
    private val ctx = application.applicationContext
    private val zone: ZoneId = ZoneId.systemDefault()

    private val _permissionsGranted = MutableStateFlow<Boolean?>(null)
    val permissionsGranted: StateFlow<Boolean?> = _permissionsGranted.asStateFlow()

    private val _previewDays = MutableStateFlow<List<DayData>>(emptyList())
    private val _isPreviewLoading = MutableStateFlow(false)

    private val configFlow = combine(
        ctx.serverUrl,
        ctx.secret,
        ctx.measuresJson,
        ctx.lastSyncIso,
        ctx.lastStatus,
        ctx.syncTime,
        ctx.autoSyncEnabled,
        ctx.periodDays,
        ctx.historyDays
    ) { values ->
        @Suppress("UNCHECKED_CAST")
        Tuple5(
            values[0] as String, values[1] as String, values[2] as String,
            values[3] as String, values[4] as String, values[5] as String,
            values[6] as Boolean, values[7] as Int, values[8] as Int
        )
    }

    private val reminderFlow = combine(
        ctx.reminderEnabled,
        ctx.reminderDay,
        ctx.reminderTime
    ) { enabled, day, time ->
        Triple(enabled, day, time)
    }

    val uiState: StateFlow<MainUiState> = combine(
        configFlow,
        reminderFlow,
        _previewDays,
        _isPreviewLoading
    ) { config, reminder, previewDays, isPreviewLoading ->
        MainUiState(
            serverUrl = config.v1,
            secret = config.v2,
            measuresJson = config.v3,
            lastSyncIso = config.v4,
            status = config.v5,
            isLoaded = true,
            previewDays = previewDays,
            isPreviewLoading = isPreviewLoading,
            syncTime = config.v6,
            autoSyncEnabled = config.v7,
            periodDays = config.v8,
            historyDays = config.v9,
            reminderEnabled = reminder.first,
            reminderDay = reminder.second,
            reminderTime = reminder.third
        )
    }.stateIn(
        scope = viewModelScope,
        started = SharingStarted.WhileSubscribed(5000),
        initialValue = MainUiState()
    )

    fun checkPermissions() {
        viewModelScope.launch {
            if (HealthConnectClient.getSdkStatus(ctx, "com.google.android.apps.healthdata") != HealthConnectClient.SDK_AVAILABLE) {
                _permissionsGranted.value = false
                return@launch
            }
            try {
                val client = HealthConnectClient.getOrCreate(ctx)
                val granted = client.permissionController.getGrantedPermissions()
                val isGranted = SyncWorker.REQUIRED_PERMISSIONS.all { it in granted }
                _permissionsGranted.value = isGranted
            } catch (e: Exception) {
                _permissionsGranted.value = false
            }
        }
    }

    fun onPermissionsResult(grantedPermissions: Set<String>) {
        val isGranted = SyncWorker.REQUIRED_PERMISSIONS.all { it in grantedPermissions }
        _permissionsGranted.value = isGranted
    }

    /**
     * Loads the table history from Health Connect (historyDays, 0 = unlimited) and merges the manual edits on top.
     * Button-driven: with an unlimited history the read can take a while, so it must not run on every app start.
     * Days without any Health Connect value are dropped (no empty table columns); today stays for the measures.
     */
    fun loadPreview() {
        viewModelScope.launch {
            _isPreviewLoading.value = true
            try {
                val hist = ctx.historyDays.first()
                // Health Connect standard history read limit is 30 days without PERMISSION_READ_HEALTH_DATA_HISTORY
                val daysBack = if (hist > 0) hist.coerceAtMost(30).toLong() else 14L
                val since = LocalDate.now(zone).minusDays(daysBack).atStartOfDay(zone).toInstant()
                val today = LocalDate.now(zone)
                val overrides = ctx.overrides()
                val days = HealthRepository(ctx).readDays(since, Instant.now())
                    .filter { it.hasData() || overrides.containsKey(it.date) || it.date == today }
                _previewDays.value = OpsMapper.applyOverrides(days, overrides)
            } catch (e: Exception) {
                _previewDays.value = emptyList()
            } finally {
                _isPreviewLoading.value = false
            }
        }
    }

    fun saveConfig(url: String, secret: String) {
        viewModelScope.launch {
            ctx.saveConfig(url, secret)
            TrainingCoachWidgetProvider.updateAllWidgets(ctx)
            ctx.setStatus("Konfiguration gespeichert.")
        }
    }

    /** Settings: automatism, transfer period, table history; re-arms the daily alarm with the new time. */
    fun saveSyncConfig(syncTime: String, autoSyncEnabled: Boolean, periodDays: Int, historyDays: Int) {
        viewModelScope.launch {
            ctx.saveSyncConfig(syncTime, autoSyncEnabled, periodDays, historyDays)
            SyncScheduler.scheduleSync(ctx)
            ctx.setStatus(
                if (autoSyncEnabled) "Auto-Sync täglich um $syncTime, Zeitraum: ${periodText(periodDays)}."
                else "Auto-Sync aus; Übertragung nur per „Jetzt syncen“ (Zeitraum: ${periodText(periodDays)})."
            )
        }
    }

    /** Settings: weekly body measures reminder. */
    fun saveReminderConfig(enabled: Boolean, dayOfWeek: Int, time: String) {
        viewModelScope.launch {
            ctx.saveReminderConfig(enabled, dayOfWeek, time)
            SyncScheduler.scheduleMeasuresReminder(ctx)
            val dayNames = arrayOf("Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag", "Sonntag")
            val dayText = dayNames.getOrElse(dayOfWeek - 1) { "Sonntag" }
            ctx.setStatus(
                if (enabled) "Erinnerung aktiv: Jeden $dayText um $time Uhr."
                else "Wöchentliche Maße-Erinnerung ausgeschaltet."
            )
        }
    }

    private fun periodText(periodDays: Int): String =
        if (periodDays == 1) "gestern + heute" else if (periodDays == 0) "unbegrenzt" else "letzte $periodDays Tag(e)"

    /** Manual circumferences (cm), committed only by the OK button of the main screen; empty strings are dropped. */
    fun saveMeasures(waist: String, chest: String, arm: String, thigh: String) {
        viewModelScope.launch {
            val m = listOf("waist" to waist, "chest" to chest, "arm" to arm, "thigh" to thigh)
                .mapNotNull { (k, v) -> v.trim().toDoubleOrNull()?.let { k to it } }
                .toMap()
            ctx.saveMeasures(m)
            ctx.setStatus(if (m.isEmpty()) "Maße geleert." else "Maße mit OK übernommen (werden heute gesendet).")
        }
    }

    /** One manual table edit: sets (value) or clears (null) the override and refreshes the preview without re-reading Health Connect. */
    fun setOverride(date: LocalDate, field: String, value: Double?) {
        viewModelScope.launch {
            ctx.setOverride(date, field, value)
            _previewDays.value = OpsMapper.applyOverrides(_previewDays.value, ctx.overrides())
        }
    }

    /** Resets all manual table overrides and reloads raw Health Connect values. */
    fun clearOverrides() {
        viewModelScope.launch {
            ctx.clearOverrides()
            loadPreview()
            ctx.setStatus("Alle manuellen Tabellen-Anpassungen zurückgesetzt.")
        }
    }
}

private data class Tuple5<A, B, C, D, E, F, G, H, I>(
    val v1: A, val v2: B, val v3: C, val v4: D, val v5: E, val v6: F, val v7: G, val v8: H, val v9: I
)
