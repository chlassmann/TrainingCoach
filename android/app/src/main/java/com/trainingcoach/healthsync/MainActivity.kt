package com.trainingcoach.healthsync

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.viewModels
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.VerticalDivider
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.health.connect.client.PermissionController
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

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
                    .statusBarsPadding()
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
                Spacer(Modifier.height(16.dp))

                Text("Körpermaße (cm, manuell — Health Connect liefert keine Umfänge):", style = MaterialTheme.typography.titleSmall)
                Spacer(Modifier.height(4.dp))
                OutlinedTextField(value = waistInput, onValueChange = { waistInput = it }, enabled = uiState.isLoaded, label = { Text("Bauch / Taille") }, modifier = Modifier.fillMaxWidth())
                OutlinedTextField(value = chestInput, onValueChange = { chestInput = it }, enabled = uiState.isLoaded, label = { Text("Brust") }, modifier = Modifier.fillMaxWidth())
                OutlinedTextField(value = armInput, onValueChange = { armInput = it }, enabled = uiState.isLoaded, label = { Text("Oberarm") }, modifier = Modifier.fillMaxWidth())
                OutlinedTextField(value = thighInput, onValueChange = { thighInput = it }, enabled = uiState.isLoaded, label = { Text("Oberschenkel") }, modifier = Modifier.fillMaxWidth())
                Button(onClick = { viewModel.saveMeasures(waistInput, chestInput, armInput, thighInput) }, enabled = uiState.isLoaded) {
                    Text("Maße speichern")
                }
                Spacer(Modifier.height(16.dp))

                Button(onClick = { permissionLauncher.launch(SyncWorker.REQUIRED_PERMISSIONS) }) {
                    Text("Health-Connect-Berechtigungen erteilen")
                }
                val permText = when (permissionsGranted) {
                    true -> "Berechtigungen: erteilt"
                    false -> "Berechtigungen: fehlen (bitte erteilen)"
                    null -> "Berechtigungen: prüfen…"
                }
                Text(permText)
                Spacer(Modifier.height(20.dp))

                // Table Preview Section
                Text("Vorschau der Sync-Daten", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                Spacer(Modifier.height(6.dp))

                OutlinedButton(
                    onClick = { viewModel.loadPreview() },
                    enabled = permissionsGranted == true && !uiState.isPreviewLoading,
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Text("🔄 Vorschau neu aus Health Connect laden")
                }
                Spacer(Modifier.height(8.dp))

                if (uiState.isPreviewLoading) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(120.dp),
                        contentAlignment = Alignment.Center
                    ) {
                        CircularProgressIndicator(modifier = Modifier.size(36.dp))
                    }
                } else if (permissionsGranted != true) {
                    Text("Bitte erteile erst die Health-Connect-Berechtigungen, um die Vorschau zu laden.")
                } else if (uiState.previewDays.isEmpty()) {
                    Text("Keine ausstehenden Daten im Sync-Zeitraum gefunden.")
                } else {
                    SyncPreviewTable(
                        days = uiState.previewDays,
                        measuresJson = uiState.measuresJson
                    )
                }

                Spacer(Modifier.height(20.dp))

                Button(
                    onClick = { SyncWorker.enqueueNow(applicationContext) },
                    modifier = Modifier.fillMaxWidth()
                ) {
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

private data class MetricRow(val label: String, val getValue: (DayData, Map<String, Double>?) -> String?)

@Composable
private fun SyncPreviewTable(
    days: List<DayData>,
    measuresJson: String,
    modifier: Modifier = Modifier
) {
    val today = remember { LocalDate.now(ZoneId.systemDefault()) }
    val measuresMap = remember(measuresJson) {
        try {
            if (measuresJson.isBlank()) null
            else {
                val o = org.json.JSONObject(measuresJson)
                listOf("waist", "chest", "arm", "thigh").mapNotNull { k ->
                    if (o.has(k) && !o.isNull(k)) k to o.getDouble(k) else null
                }.toMap().ifEmpty { null }
            }
        } catch (e: Exception) { null }
    }

    val displayDays = remember(days, measuresMap) {
        if (measuresMap != null && days.none { it.date == today }) {
            days + DayData(date = today)
        } else {
            days
        }.sortedBy { it.date }
    }

    val rows = listOf(
        MetricRow("Gewicht") { d, _ -> d.weightKg?.let { "%.1f kg".format(Locale.GERMANY, it) } },
        MetricRow("Körperfett") { d, _ -> d.bodyFatPct?.let { "%.1f %%".format(Locale.GERMANY, it) } },
        MetricRow("Kalorien") { d, _ -> d.kcal?.let { "$it kcal" } },
        MetricRow("Eiweiß") { d, _ -> d.proteinG?.let { "%.0f g".format(Locale.GERMANY, it) } },
        MetricRow("Kohlenhydrate") { d, _ -> d.carbsG?.let { "%.0f g".format(Locale.GERMANY, it) } },
        MetricRow("Fett") { d, _ -> d.fatG?.let { "%.0f g".format(Locale.GERMANY, it) } },
        MetricRow("Schritte") { d, _ -> d.steps?.let { "$it" } },
        MetricRow("Schlaf gesamt") { d, _ -> d.sleepMinutes?.let { "${it / 60}h ${(it % 60).toString().padStart(2, '0')}m" } },
        MetricRow("Schlaf Tief") { d, _ -> d.sleepDeepMin?.let { "${it}m" } },
        MetricRow("Schlaf REM") { d, _ -> d.sleepRemMin?.let { "${it}m" } },
        MetricRow("Schlaf Leicht") { d, _ -> d.sleepLightMin?.let { "${it}m" } },
        MetricRow("Schlaf Wach") { d, _ -> d.sleepAwakeMin?.let { "${it}m" } },
        MetricRow("Schlaf Qualität") { d, _ -> d.sleepQuality?.let { "$it %" } },
        MetricRow("Taille (cm)") { d, m -> if (d.date == today) m?.get("waist")?.let { "%.1f".format(Locale.GERMANY, it) } else null },
        MetricRow("Brust (cm)") { d, m -> if (d.date == today) m?.get("chest")?.let { "%.1f".format(Locale.GERMANY, it) } else null },
        MetricRow("Oberarm (cm)") { d, m -> if (d.date == today) m?.get("arm")?.let { "%.1f".format(Locale.GERMANY, it) } else null },
        MetricRow("Oberschenkel (cm)") { d, m -> if (d.date == today) m?.get("thigh")?.let { "%.1f".format(Locale.GERMANY, it) } else null },
    )

    val dayFormatter = remember { DateTimeFormatter.ofPattern("EEE\ndd.MM", Locale.GERMAN) }

    Surface(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(8.dp),
        tonalElevation = 2.dp,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
    ) {
        Row(modifier = Modifier.fillMaxWidth()) {
            // Fixed left column: Metric Names
            Column(
                modifier = Modifier.width(135.dp)
            ) {
                Box(
                    modifier = Modifier
                        .height(48.dp)
                        .fillMaxWidth()
                        .background(MaterialTheme.colorScheme.primaryContainer)
                        .padding(horizontal = 8.dp),
                    contentAlignment = Alignment.CenterStart
                ) {
                    Text(
                        "Metrik",
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.Bold,
                        color = MaterialTheme.colorScheme.onPrimaryContainer
                    )
                }
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)

                rows.forEachIndexed { index, row ->
                    Box(
                        modifier = Modifier
                            .height(36.dp)
                            .fillMaxWidth()
                            .background(if (index % 2 == 0) MaterialTheme.colorScheme.surface else MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.35f))
                            .padding(horizontal = 8.dp),
                        contentAlignment = Alignment.CenterStart
                    ) {
                        Text(
                            row.label,
                            style = MaterialTheme.typography.bodySmall,
                            fontWeight = FontWeight.Medium,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                    if (index < rows.size - 1) {
                        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.4f))
                    }
                }
            }

            VerticalDivider(color = MaterialTheme.colorScheme.outlineVariant)

            // Scrollable right area: Days as columns
            Row(
                modifier = Modifier
                    .weight(1f)
                    .horizontalScroll(rememberScrollState())
            ) {
                displayDays.forEachIndexed { dayIndex, day ->
                    Column(
                        modifier = Modifier.width(95.dp),
                        horizontalAlignment = Alignment.CenterHorizontally
                    ) {
                        Box(
                            modifier = Modifier
                                .height(48.dp)
                                .fillMaxWidth()
                                .background(MaterialTheme.colorScheme.primaryContainer)
                                .padding(4.dp),
                            contentAlignment = Alignment.Center
                        ) {
                            Text(
                                day.date.format(dayFormatter),
                                style = MaterialTheme.typography.labelMedium,
                                fontWeight = FontWeight.Bold,
                                textAlign = TextAlign.Center,
                                color = MaterialTheme.colorScheme.onPrimaryContainer
                            )
                        }
                        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)

                        rows.forEachIndexed { rowIndex, row ->
                            val value = row.getValue(day, measuresMap) ?: "—"
                            Box(
                                modifier = Modifier
                                    .height(36.dp)
                                    .fillMaxWidth()
                                    .background(if (rowIndex % 2 == 0) MaterialTheme.colorScheme.surface else MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.35f))
                                    .padding(horizontal = 4.dp),
                                contentAlignment = Alignment.Center
                            ) {
                                Text(
                                    value,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = if (value == "—") MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.3f) else MaterialTheme.colorScheme.onSurface,
                                    fontWeight = if (value != "—") FontWeight.SemiBold else FontWeight.Normal
                                )
                            }
                            if (rowIndex < rows.size - 1) {
                                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.4f))
                            }
                        }
                    }
                    if (dayIndex < displayDays.size - 1) {
                        VerticalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.3f))
                    }
                }
            }
        }
    }
}
