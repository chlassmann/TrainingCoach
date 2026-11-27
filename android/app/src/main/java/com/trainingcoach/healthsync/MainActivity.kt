package com.trainingcoach.healthsync

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.viewModels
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
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.health.connect.client.PermissionController
import androidx.lifecycle.compose.collectAsStateWithLifecycle

class MainActivity : ComponentActivity() {

    private val viewModel: MainViewModel by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        SyncScheduler.scheduleDaily(applicationContext)
        setContent { SyncApp(viewModel) }
    }

    override fun onResume() {
        super.onResume()
        viewModel.checkPermissions()
    }

    @Composable
    private fun SyncApp(viewModel: MainViewModel) {
        val uiState by viewModel.uiState.collectAsStateWithLifecycle()
        val permissionsGranted by viewModel.permissionsGranted.collectAsStateWithLifecycle()

        var urlInput by remember(uiState.serverUrl) { mutableStateOf(uiState.serverUrl) }
        var secretInput by remember(uiState.secret) { mutableStateOf(uiState.secret) }
        var waistInput by remember(uiState.measuresJson) { mutableStateOf(parseMeasure(uiState.measuresJson, "waist")) }
        var chestInput by remember(uiState.measuresJson) { mutableStateOf(parseMeasure(uiState.measuresJson, "chest")) }
        var armInput by remember(uiState.measuresJson) { mutableStateOf(parseMeasure(uiState.measuresJson, "arm")) }
        var thighInput by remember(uiState.measuresJson) { mutableStateOf(parseMeasure(uiState.measuresJson, "thigh")) }

        LaunchedEffect(Unit) {
            viewModel.checkPermissions()
        }

        // Health-Connect-Permissions laufen über den PermissionController (eigene Berechtigungsseite in der
        // Health-Connect-App); das generische RequestMultiplePermissions kann diese Permissions nicht erteilen.
        val permissionLauncher = rememberLauncherForActivityResult(
            PermissionController.createRequestPermissionResultContract()
        ) { granted -> viewModel.onPermissionsResult(granted) }

        MaterialTheme {
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(16.dp)
                    .verticalScroll(rememberScrollState())
            ) {
                Text("Training Coach — Health Sync", style = MaterialTheme.typography.headlineSmall)
                Spacer(Modifier.height(12.dp))

                OutlinedTextField(
                    value = urlInput,
                    onValueChange = { urlInput = it },
                    enabled = uiState.isLoaded,
                    label = { Text("Server-URL (…/exec)") },
                    modifier = Modifier.fillMaxWidth()
                )
                OutlinedTextField(
                    value = secretInput,
                    onValueChange = { secretInput = it },
                    enabled = uiState.isLoaded,
                    label = { Text("HEALTH_SYNC_SECRET") },
                    modifier = Modifier.fillMaxWidth()
                )
                Button(
                    onClick = { viewModel.saveConfig(urlInput, secretInput) },
                    enabled = uiState.isLoaded
                ) {
                    Text("Speichern")
                }
                Spacer(Modifier.height(12.dp))
                Text("Körpermaße (cm, manuell — Health Connect liefert keine Umfänge):", style = MaterialTheme.typography.titleSmall)
                OutlinedTextField(value = waistInput, onValueChange = { waistInput = it }, enabled = uiState.isLoaded, label = { Text("Bauch / Taille") }, modifier = Modifier.fillMaxWidth())
                OutlinedTextField(value = chestInput, onValueChange = { chestInput = it }, enabled = uiState.isLoaded, label = { Text("Brust") }, modifier = Modifier.fillMaxWidth())
                OutlinedTextField(value = armInput, onValueChange = { armInput = it }, enabled = uiState.isLoaded, label = { Text("Oberarm") }, modifier = Modifier.fillMaxWidth())
                OutlinedTextField(value = thighInput, onValueChange = { thighInput = it }, enabled = uiState.isLoaded, label = { Text("Oberschenkel") }, modifier = Modifier.fillMaxWidth())
                Button(onClick = { viewModel.saveMeasures(waistInput, chestInput, armInput, thighInput) }, enabled = uiState.isLoaded) {
                    Text("Maße speichern")
                }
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

                Text("Letzter Sync: ${if (uiState.lastSyncIso.isBlank()) "—" else uiState.lastSyncIso}")
                Spacer(Modifier.height(4.dp))
                Text(uiState.status)
            }
        }
    }

    private fun parseMeasure(json: String, key: String): String = try {
        if (json.isBlank()) "" else org.json.JSONObject(json).optDouble(key).takeIf { !it.isNaN() }?.toString() ?: ""
    } catch (e: Exception) { "" }
}
