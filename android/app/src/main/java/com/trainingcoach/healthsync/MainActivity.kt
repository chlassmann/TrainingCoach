package com.trainingcoach.healthsync

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.PermissionController
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.trainingcoach.healthsync.SyncPrefs.lastStatus
import com.trainingcoach.healthsync.SyncPrefs.lastSyncIso
import com.trainingcoach.healthsync.SyncPrefs.saveConfig
import com.trainingcoach.healthsync.SyncPrefs.secret
import com.trainingcoach.healthsync.SyncPrefs.serverUrl
import com.trainingcoach.healthsync.SyncPrefs.setStatus
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        SyncScheduler.scheduleDaily(applicationContext)
        setContent { SyncApp() }
    }

    @Composable
    private fun SyncApp() {
        val scope = rememberCoroutineScope()
        var url by remember { mutableStateOf("") }
        var secret by remember { mutableStateOf("") }
        var loaded by remember { mutableStateOf(false) }
        var permissionsGranted by remember { mutableStateOf<Boolean?>(null) }
        val status by applicationContext.lastStatus.collectAsStateWithLifecycle("")
        val lastSync by applicationContext.lastSyncIso.collectAsStateWithLifecycle("")

        LaunchedEffect(Unit) {
            url = applicationContext.serverUrl.first()
            secret = applicationContext.secret.first()
            permissionsGranted = checkPermissions()
            loaded = true
        }

        // Health-Connect-Permissions laufen über den PermissionController (eigene Berechtigungsseite in der
        // Health-Connect-App); das generische RequestMultiplePermissions kann diese Permissions nicht erteilen.
        val permissionLauncher = rememberLauncherForActivityResult(
            PermissionController.createRequestPermissionResultContract()
        ) { granted -> permissionsGranted = SyncWorker.REQUIRED_PERMISSIONS.all { it in granted } }

        MaterialTheme {
            Column(
                modifier = Modifier.fillMaxSize().padding(16.dp).verticalScroll(rememberScrollState())
            ) {
                Text("Training Coach — Health Sync", style = MaterialTheme.typography.headlineSmall)
                Spacer(Modifier.height(12.dp))

                OutlinedTextField(
                    value = url, onValueChange = { url = it }, enabled = loaded,
                    label = { Text("Server-URL (…/exec)") }, modifier = Modifier.fillMaxWidth()
                )
                OutlinedTextField(
                    value = secret, onValueChange = { secret = it }, enabled = loaded,
                    label = { Text("HEALTH_SYNC_SECRET") }, modifier = Modifier.fillMaxWidth()
                )
                Button(onClick = {
                    scope.launch {
                        applicationContext.saveConfig(url, secret)
                        applicationContext.setStatus("Konfiguration gespeichert.")
                    }
                }) { Text("Speichern") }
                Spacer(Modifier.height(12.dp))

                Button(onClick = { permissionLauncher.launch(SyncWorker.REQUIRED_PERMISSIONS) }) {
                    Text("Health-Connect-Berechtigungen erteilen")
                }
                val permText = when (permissionsGranted) {
                    true -> "Berechtigungen: erteilt"
                    false -> "Berechtigungen: fehlen (bitte erteilen)"
                    null -> "Berechtigungen: prüfen…"
                }
                Text(permText)
                Spacer(Modifier.height(12.dp))

                Button(onClick = { SyncWorker.enqueueNow(applicationContext) }) {
                    Text("Jetzt syncen")
                }
                Spacer(Modifier.height(12.dp))

                Text("Letzter Sync: ${if (lastSync.isBlank()) "—" else lastSync}")
                Spacer(Modifier.height(4.dp))
                Text(status)
            }
        }
    }

    private suspend fun checkPermissions(): Boolean {
        if (HealthConnectClient.getSdkStatus(applicationContext, "com.google.android.apps.healthdata") != HealthConnectClient.SDK_AVAILABLE) return false
        val client = HealthConnectClient.getOrCreate(applicationContext)
        val granted = client.permissionController.getGrantedPermissions()
        return SyncWorker.REQUIRED_PERMISSIONS.all { it in granted }
    }
}
