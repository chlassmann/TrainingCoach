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
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

data class MainUiState(
    val serverUrl: String = "",
    val secret: String = "",
    val measuresJson: String = "",
    val lastSyncIso: String = "",
    val status: String = "Noch kein Sync.",
    val isLoaded: Boolean = false,
)

class MainViewModel(application: Application) : AndroidViewModel(application) {
    private val ctx = application.applicationContext

    private val _permissionsGranted = MutableStateFlow<Boolean?>(null)
    val permissionsGranted: StateFlow<Boolean?> = _permissionsGranted.asStateFlow()

    val uiState: StateFlow<MainUiState> = combine(
        ctx.serverUrl,
        ctx.secret,
        ctx.measuresJson,
        ctx.lastSyncIso,
        ctx.lastStatus
    ) { url, secret, measures, lastSync, status ->
        MainUiState(
            serverUrl = url,
            secret = secret,
            measuresJson = measures,
            lastSyncIso = lastSync,
            status = status,
            isLoaded = true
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
                _permissionsGranted.value = SyncWorker.REQUIRED_PERMISSIONS.all { it in granted }
            } catch (e: Exception) {
                _permissionsGranted.value = false
            }
        }
    }

    fun onPermissionsResult(grantedPermissions: Set<String>) {
        _permissionsGranted.value = SyncWorker.REQUIRED_PERMISSIONS.all { it in grantedPermissions }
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
        }
    }
}
