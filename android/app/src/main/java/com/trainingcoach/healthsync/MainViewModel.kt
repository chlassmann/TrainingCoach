package com.trainingcoach.healthsync

import android.app.Application
import androidx.health.connect.client.HealthConnectClient
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.trainingcoach.healthsync.SyncPrefs.lastStatus
import com.trainingcoach.healthsync.SyncPrefs.lastSyncIso
import com.trainingcoach.healthsync.SyncPrefs.measuresJson
import com.trainingcoach.healthsync.SyncPrefs.saveConfig
import com.trainingcoach.healthsync.SyncPrefs.saveMeasures
import com.trainingcoach.healthsync.SyncPrefs.secret
import com.trainingcoach.healthsync.SyncPrefs.serverUrl
import com.trainingcoach.healthsync.SyncPrefs.setStatus
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import java.time.Instant

data class MainUiState(
    val serverUrl: String = "",
    val secret: String = "",
    val measuresJson: String = "",
    val lastSyncIso: String = "",
    val status: String = "Noch kein Sync.",
    val isLoaded: Boolean = false,
    val previewDays: List<DayData> = emptyList(),
    val isPreviewLoading: Boolean = false,
)

private data class ConfigState(
    val url: String,
    val secret: String,
    val measures: String,
    val lastSync: String,
    val status: String
)

class MainViewModel(application: Application) : AndroidViewModel(application) {
    private val ctx = application.applicationContext

    private val _permissionsGranted = MutableStateFlow<Boolean?>(null)
    val permissionsGranted: StateFlow<Boolean?> = _permissionsGranted.asStateFlow()

    private val _previewDays = MutableStateFlow<List<DayData>>(emptyList())
    private val _isPreviewLoading = MutableStateFlow(false)

    private val configFlow = combine(
        ctx.serverUrl,
        ctx.secret,
        ctx.measuresJson,
        ctx.lastSyncIso,
        ctx.lastStatus
    ) { url, secret, measures, lastSync, status ->
        ConfigState(url, secret, measures, lastSync, status)
    }

    val uiState: StateFlow<MainUiState> = combine(
        configFlow,
        _previewDays,
        _isPreviewLoading
    ) { config, previewDays, isPreviewLoading ->
        MainUiState(
            serverUrl = config.url,
            secret = config.secret,
            measuresJson = config.measures,
            lastSyncIso = config.lastSync,
            status = config.status,
            isLoaded = true,
            previewDays = previewDays,
            isPreviewLoading = isPreviewLoading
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
                if (isGranted) {
                    loadPreview()
                }
            } catch (e: Exception) {
                _permissionsGranted.value = false
            }
        }
    }

    fun onPermissionsResult(grantedPermissions: Set<String>) {
        val isGranted = SyncWorker.REQUIRED_PERMISSIONS.all { it in grantedPermissions }
        _permissionsGranted.value = isGranted
        if (isGranted) {
            loadPreview()
        }
    }

    fun loadPreview() {
        viewModelScope.launch {
            _isPreviewLoading.value = true
            try {
                val now = Instant.now()
                val lastSync = ctx.lastSyncIso.first().ifBlank { null }?.let {
                    runCatching { Instant.parse(it) }.getOrNull()
                }
                val since = listOfNotNull(lastSync, now.minusSeconds(14L * 24 * 3600)).min()
                val days = HealthRepository(ctx).readDays(since, now)
                _previewDays.value = days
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
            ctx.setStatus("Konfiguration gespeichert.")
        }
    }

    /** Manual circumferences (cm), empty strings are dropped; saved as JSON and sent with today's day on the next sync. */
    fun saveMeasures(waist: String, chest: String, arm: String, thigh: String) {
        viewModelScope.launch {
            val m = listOf("waist" to waist, "chest" to chest, "arm" to arm, "thigh" to thigh)
                .mapNotNull { (k, v) -> v.trim().toDoubleOrNull()?.let { k to it } }
                .toMap()
            ctx.saveMeasures(m)
            ctx.setStatus(if (m.isEmpty()) "Maße geleert." else "Maße gespeichert (werden heute gesendet).")
            loadPreview()
        }
    }
}
