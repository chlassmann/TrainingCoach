package com.trainingcoach.healthsync

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.viewModels
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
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
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.VerticalDivider
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.health.connect.client.PermissionController
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.launch
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

class MainActivity : ComponentActivity() {

    private val viewModel: MainViewModel by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        NotificationHelper.createNotificationChannel(applicationContext)
        lifecycleScope.launch {
            SyncScheduler.scheduleSync(applicationContext)
            SyncScheduler.scheduleMeasuresReminder(applicationContext)
        }
        setContent { SyncApp(viewModel) }
    }

    override fun onResume() {
        super.onResume()
        viewModel.checkPermissions()
    }
}

private enum class Screen { Main, Settings }

@Composable
private fun SyncApp(viewModel: MainViewModel) {
    var screen by remember { mutableStateOf(Screen.Main) }
    when (screen) {
        Screen.Main -> MainScreen(viewModel, onOpenSettings = { screen = Screen.Settings })
        Screen.Settings -> SettingsScreen(viewModel, onBack = { screen = Screen.Main })
    }
}

// ---------------- Main screen ----------------

@Composable
private fun MainScreen(viewModel: MainViewModel, onOpenSettings: () -> Unit) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val permissionsGranted by viewModel.permissionsGranted.collectAsStateWithLifecycle()

    LaunchedEffect(Unit) {
        viewModel.checkPermissions()
    }

    // Health-Connect-Permissions laufen über den PermissionController (eigene Berechtigungsseite in der
    // Health-Connect-App); das generische RequestMultiplePermissions kann diese Permissions nicht erteilen.
    val permissionLauncher = rememberLauncherForActivityResult(
        PermissionController.createRequestPermissionResultContract()
    ) { granted -> viewModel.onPermissionsResult(granted) }

    var measuresDraft by remember { mutableStateOf(draftMeasures(uiState.measuresJson)) }
    LaunchedEffect(uiState.measuresJson) { measuresDraft = draftMeasures(uiState.measuresJson) }

    MaterialTheme {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .statusBarsPadding()
                .padding(16.dp)
                .verticalScroll(rememberScrollState())
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    "Training Coach — Health Sync",
                    style = MaterialTheme.typography.headlineSmall,
                    modifier = Modifier.weight(1f)
                )
                OutlinedButton(onClick = onOpenSettings) { Text("⚙ Einstellungen") }
            }
            Spacer(Modifier.height(8.dp))
            Text(
                if (uiState.autoSyncEnabled)
                    "Auto-Sync täglich um ${uiState.syncTime} • Zeitraum: ${periodText(uiState.periodDays)}"
                else
                    "Auto-Sync aus • Zeitraum: ${periodText(uiState.periodDays)} • Übertragung per „Jetzt syncen“",
                style = MaterialTheme.typography.bodySmall
            )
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
            Spacer(Modifier.height(16.dp))

            Text("Körpermaße (cm, manuell — Health Connect liefert keine Umfänge):", style = MaterialTheme.typography.titleSmall)
            Spacer(Modifier.height(4.dp))
            MeasureStepper(label = "Bauch / Taille", stepCm = 0.5, value = measuresDraft["waist"] ?: "") { measuresDraft = measuresDraft + ("waist" to it) }
            MeasureStepper(label = "Brust", stepCm = 0.5, value = measuresDraft["chest"] ?: "") { measuresDraft = measuresDraft + ("chest" to it) }
            MeasureStepper(label = "Oberarm", stepCm = 0.1, value = measuresDraft["arm"] ?: "") { measuresDraft = measuresDraft + ("arm" to it) }
            MeasureStepper(label = "Oberschenkel", stepCm = 0.5, value = measuresDraft["thigh"] ?: "") { measuresDraft = measuresDraft + ("thigh" to it) }
            Row(verticalAlignment = Alignment.CenterVertically) {
                Button(
                    onClick = {
                        viewModel.saveMeasures(
                            measuresDraft["waist"] ?: "", measuresDraft["chest"] ?: "",
                            measuresDraft["arm"] ?: "", measuresDraft["thigh"] ?: ""
                        )
                    },
                    enabled = uiState.isLoaded
                ) { Text("✓ OK") }
                Spacer(Modifier.width(12.dp))
                Text(
                    "Nur mit OK werden die Maße übernommen und übertragen.",
                    style = MaterialTheme.typography.bodySmall
                )
            }
            Spacer(Modifier.height(16.dp))

            Text("Daten-Historie", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
            Spacer(Modifier.height(4.dp))
            Text(
                "Neueste links, ältere rechts. Antippen zum Editieren vor dem Sync.",
                style = MaterialTheme.typography.bodySmall
            )
            Spacer(Modifier.height(6.dp))

            Row(modifier = Modifier.fillMaxWidth()) {
                OutlinedButton(
                    onClick = { viewModel.loadPreview() },
                    enabled = permissionsGranted == true && !uiState.isPreviewLoading,
                    modifier = Modifier.weight(1f)
                ) {
                    Text("🔄 Neu laden")
                }
                Spacer(Modifier.width(8.dp))
                OutlinedButton(
                    onClick = { viewModel.clearOverrides() },
                    enabled = permissionsGranted == true && !uiState.isPreviewLoading
                ) {
                    Text("↺ Reset")
                }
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
                Text("Bitte erteile erst die Health-Connect-Berechtigungen, um die Historie zu laden.")
            } else if (uiState.previewDays.isEmpty()) {
                Text("Noch keine Historie geladen — „🔄 Historie neu aus Health Connect laden“ antippen.")
            } else {
                SyncPreviewTable(
                    days = uiState.previewDays,
                    measuresJson = uiState.measuresJson,
                    onEdit = { date, field, value -> viewModel.setOverride(date, field, value) }
                )
            }

            Spacer(Modifier.height(20.dp))

            val context = LocalContext.current
            Button(
                onClick = { SyncWorker.enqueueNow(context) },
                modifier = Modifier.fillMaxWidth()
            ) {
                Text("Jetzt syncen")
            }
            Spacer(Modifier.height(12.dp))

            StatusCard(status = uiState.status, lastSync = uiState.lastSyncIso)
        }
    }
}

private fun periodText(periodDays: Int): String =
    if (periodDays == 1) "gestern + heute"
    else if (periodDays == 0) "unbegrenzt"
    else "letzte $periodDays Tag(e)"

private fun draftMeasures(json: String): Map<String, String> = try {
    if (json.isBlank()) emptyMap()
    else {
        val o = org.json.JSONObject(json)
        listOf("waist", "chest", "arm", "thigh").mapNotNull { k ->
            if (o.has(k) && !o.isNull(k)) k to trimNum(o.getDouble(k)) else null
        }.toMap()
    }
} catch (e: Exception) { emptyMap() }

private fun trimNum(v: Double): String {
    val s = "%.1f".format(Locale.GERMANY, v)
    return if (s.endsWith(",0")) s.dropLast(2) else s
}

/** Zahlenfeld mit −/+ Buttons (Schritt [stepCm] cm); freie Eingabe im Feld bleibt erlaubt. */
@Composable
private fun MeasureStepper(label: String, stepCm: Double, value: String, onValueChange: (String) -> Unit) {
    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
        OutlinedButton(
            onClick = { onValueChange(stepValue(value, stepCm, -1)) },
            modifier = Modifier.width(56.dp)
        ) { Text("−", style = MaterialTheme.typography.titleMedium) }
        OutlinedTextField(
            value = value,
            onValueChange = { onValueChange(it.filter { c -> c.isDigit() || c == ',' || c == '.' }) },
            label = { Text(label) },
            singleLine = true,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
            modifier = Modifier
                .weight(1f)
                .padding(horizontal = 6.dp)
        )
        OutlinedButton(
            onClick = { onValueChange(stepValue(value, stepCm, +1)) },
            modifier = Modifier.width(56.dp)
        ) { Text("+", style = MaterialTheme.typography.titleMedium) }
    }
}

private fun stepValue(value: String, step: Double, dir: Int): String {
    val v = value.replace(',', '.').toDoubleOrNull() ?: 0.0
    return trimNum((v + dir * step).coerceAtLeast(0.0).let { Math.round(it * 100.0) / 100.0 })
}

// ---------------- Table ----------------

private data class MetricRow(
    val label: String,
    val key: String?,
    val getValue: (DayData, Map<String, Double>?) -> String?
)

/** Table cell edit: raw numeric value of a DayData field, or null when absent. */
private fun DayData.rawValue(field: String): Double? = when (field) {
    "weight" -> weightKg
    "bodyFat" -> bodyFatPct
    "kcal" -> kcal?.toDouble()
    "protein" -> proteinG
    "carbs" -> carbsG
    "fat" -> fatG
    "steps" -> steps?.toDouble()
    "sleep" -> sleepMinutes?.toDouble()
    "sleepDeep" -> sleepDeepMin?.toDouble()
    "sleepRem" -> sleepRemMin?.toDouble()
    "sleepLight" -> sleepLightMin?.toDouble()
    "sleepAwake" -> sleepAwakeMin?.toDouble()
    "sleepQuality" -> sleepQuality?.toDouble()
    else -> null
}

@Composable
private fun SyncPreviewTable(
    days: List<DayData>,
    measuresJson: String,
    onEdit: (date: LocalDate, field: String, value: Double?) -> Unit,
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

    // newest left, oldest right — sort descending; today is appended for the measures even without HC data
    val displayDays = remember(days, measuresMap) {
        val base = if (measuresMap != null && days.none { it.date == today }) days + DayData(date = today) else days
        base.sortedByDescending { it.date }
    }

    val rows = listOf(
        MetricRow("Gewicht (kg)", "weight") { d, _ -> d.weightKg?.let { trimNum(it) } },
        MetricRow("Körperfett (%)", "bodyFat") { d, _ -> d.bodyFatPct?.let { trimNum(it) } },
        MetricRow("Kalorien", "kcal") { d, _ -> d.kcal?.let { "$it" } },
        MetricRow("Eiweiß (g)", "protein") { d, _ -> d.proteinG?.let { trimNum(it) } },
        MetricRow("Kohlenh. (g)", "carbs") { d, _ -> d.carbsG?.let { trimNum(it) } },
        MetricRow("Fett (g)", "fat") { d, _ -> d.fatG?.let { trimNum(it) } },
        MetricRow("Schritte", "steps") { d, _ -> d.steps?.let { "$it" } },
        MetricRow("Schlaf gesamt", "sleep") { d, _ -> d.sleepMinutes?.let { "${it / 60}h ${(it % 60).toString().padStart(2, '0')}" } },
        MetricRow("Schlaf Tief (m)", "sleepDeep") { d, _ -> d.sleepDeepMin?.let { "$it" } },
        MetricRow("Schlaf REM (m)", "sleepRem") { d, _ -> d.sleepRemMin?.let { "$it" } },
        MetricRow("Schlaf Leicht (m)", "sleepLight") { d, _ -> d.sleepLightMin?.let { "$it" } },
        MetricRow("Schlaf Wach (m)", "sleepAwake") { d, _ -> d.sleepAwakeMin?.let { "$it" } },
        MetricRow("Schlaf Qual. (%)", "sleepQuality") { d, _ -> d.sleepQuality?.let { "$it" } },
        MetricRow("Taille (cm)", null) { d, m -> if (d.date == today) m?.get("waist")?.let { trimNum(it) } else null },
        MetricRow("Brust (cm)", null) { d, m -> if (d.date == today) m?.get("chest")?.let { trimNum(it) } else null },
        MetricRow("Oberarm (cm)", null) { d, m -> if (d.date == today) m?.get("arm")?.let { trimNum(it) } else null },
        MetricRow("Oberschenkel (cm)", null) { d, m -> if (d.date == today) m?.get("thigh")?.let { trimNum(it) } else null },
    )

    var editTarget by remember { mutableStateOf<Pair<LocalDate, String>?>(null) }

    editTarget?.let { (date, field) ->
        val current = displayDays.firstOrNull { it.date == date }?.rawValue(field)
        EditValueDialog(
            title = "${DAY_FIELD_LABEL[field] ?: field} am ${date.format(DateTimeFormatter.ofPattern("dd.MM.yyyy"))}",
            initial = current?.let { trimNum(it) } ?: "",
            onSave = { text ->
                val v = text.replace(',', '.').toDoubleOrNull()
                onEdit(date, field, v) // blank input clears the override and falls back to Health Connect
                editTarget = null
            },
            onClear = {
                onEdit(date, field, null)
                editTarget = null
            },
            onDismiss = { editTarget = null }
        )
    }

    val dayFormatter = remember { DateTimeFormatter.ofPattern("EEE\ndd.MM", Locale.GERMAN) }

    Surface(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(8.dp),
        tonalElevation = 2.dp,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
    ) {
        Row(modifier = Modifier.fillMaxWidth()) {
            Column(modifier = Modifier.width(135.dp)) {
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
                                    .then(
                                        if (row.key != null) Modifier.clickable { editTarget = Pair(day.date, row.key!!) }
                                        else Modifier
                                    )
                                    .padding(horizontal = 4.dp),
                                contentAlignment = Alignment.Center
                            ) {
                                Text(
                                    value,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = if (value == "—") MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.3f) else MaterialTheme.colorScheme.primary,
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

private val DAY_FIELD_LABEL = mapOf(
    "weight" to "Gewicht (kg)", "bodyFat" to "Körperfett (%)", "kcal" to "Kalorien",
    "protein" to "Eiweiß (g)", "carbs" to "Kohlenhydrate (g)", "fat" to "Fett (g)",
    "steps" to "Schritte", "sleep" to "Schlaf gesamt (Min)", "sleepDeep" to "Schlaf Tief (Min)",
    "sleepRem" to "Schlaf REM (Min)", "sleepLight" to "Schlaf Leicht (Min)",
    "sleepAwake" to "Schlaf Wach (Min)", "sleepQuality" to "Schlafqualität (%)"
)

/** Numeric edit dialog for one table cell: freie Eingabe, Speichern setzt den Override, Löschen entfernt ihn. */
@Composable
private fun EditValueDialog(
    title: String,
    initial: String,
    onSave: (String) -> Unit,
    onClear: () -> Unit,
    onDismiss: () -> Unit
) {
    var text by remember(initial) { mutableStateOf(initial) }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(title) },
        text = {
            OutlinedTextField(
                value = text,
                onValueChange = { text = it.filter { c -> c.isDigit() || c == ',' || c == '.' } },
                singleLine = true,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                label = { Text("Wert (freie Eingabe)") }
            )
        },
        confirmButton = { TextButton(onClick = { onSave(text) }) { Text("Speichern") } },
        dismissButton = { TextButton(onClick = onClear) { Text("Löschen") } }
    )
}

@Composable
private fun StatusCard(status: String, lastSync: String, modifier: Modifier = Modifier) {
    val isOk = status.startsWith("Sync OK") || status.contains("gespeichert") || status.contains("übernommen")
    val isError = status.contains("Fehler") || status.contains("FORBIDDEN") || status.contains("fehlgeschlagen")

    val containerColor = when {
        isOk -> MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.4f)
        isError -> MaterialTheme.colorScheme.errorContainer.copy(alpha = 0.4f)
        else -> MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.4f)
    }

    val contentColor = when {
        isOk -> MaterialTheme.colorScheme.onPrimaryContainer
        isError -> MaterialTheme.colorScheme.onErrorContainer
        else -> MaterialTheme.colorScheme.onSurfaceVariant
    }

    Surface(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(8.dp),
        color = containerColor,
        border = BorderStroke(1.dp, contentColor.copy(alpha = 0.2f))
    ) {
        Column(modifier = Modifier.padding(12.dp)) {
            Text(
                "Letzter Sync: ${if (lastSync.isBlank()) "—" else lastSync}",
                style = MaterialTheme.typography.labelMedium,
                fontWeight = FontWeight.Bold,
                color = contentColor
            )
            Spacer(Modifier.height(4.dp))
            Text(
                status,
                style = MaterialTheme.typography.bodySmall,
                color = contentColor
            )
        }
    }
}

// ---------------- Settings screen ----------------

@Composable
private fun SettingsScreen(viewModel: MainViewModel, onBack: () -> Unit) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()

    var urlInput by remember(uiState.serverUrl) { mutableStateOf(uiState.serverUrl) }
    var secretInput by remember(uiState.secret) { mutableStateOf(uiState.secret) }
    var timeInput by remember(uiState.syncTime) { mutableStateOf(uiState.syncTime) }
    var autoInput by remember(uiState.autoSyncEnabled) { mutableStateOf(uiState.autoSyncEnabled) }
    var periodInput by remember(uiState.periodDays) { mutableStateOf(uiState.periodDays.toString()) }
    var historyInput by remember(uiState.historyDays) { mutableStateOf(uiState.historyDays.toString()) }

    val timeValid = SyncScheduler.parseTime(timeInput) != null
    val periodValid = periodInput.toIntOrNull()?.let { it >= 0 } ?: false
    val historyValid = historyInput.toIntOrNull()?.let { it >= 0 } ?: false

    MaterialTheme {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .statusBarsPadding()
                .padding(16.dp)
                .verticalScroll(rememberScrollState())
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                OutlinedButton(onClick = onBack) { Text("← Zurück") }
                Spacer(Modifier.width(12.dp))
                Text("Einstellungen", style = MaterialTheme.typography.headlineSmall)
            }
            Spacer(Modifier.height(16.dp))

            Text("Verbindung", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
            Spacer(Modifier.height(6.dp))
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
            ) { Text("Verbindung speichern") }
            Spacer(Modifier.height(20.dp))

            Text("Automatismus", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
            Spacer(Modifier.height(6.dp))
            Row(verticalAlignment = Alignment.CenterVertically) {
                Switch(checked = autoInput, onCheckedChange = { autoInput = it })
                Spacer(Modifier.width(8.dp))
                Text(if (autoInput) "Täglicher Auto-Sync aktiv" else "Automatik aus")
            }
            OutlinedTextField(
                value = timeInput,
                onValueChange = { timeInput = it },
                enabled = uiState.isLoaded && autoInput,
                label = { Text("Uhrzeit (HH:mm, z. B. 07:30)") },
                isError = !timeValid,
                supportingText = { if (!timeValid) Text("Format HH:mm erwartet.") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth()
            )
            Spacer(Modifier.height(12.dp))

            Text("Zeitraum", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
            Spacer(Modifier.height(6.dp))
            OutlinedTextField(
                value = periodInput,
                onValueChange = { periodInput = it.filter { c -> c.isDigit() } },
                enabled = uiState.isLoaded,
                label = { Text("Übertragung: Tage zurück (1 = gestern + heute, 0 = unbegrenzt)") },
                isError = !periodValid,
                supportingText = { if (!periodValid) Text("N ganze Zahl ≥ 0.") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth()
            )
            OutlinedTextField(
                value = historyInput,
                onValueChange = { historyInput = it.filter { c -> c.isDigit() } },
                enabled = uiState.isLoaded,
                label = { Text("Tabelle: Tage Historie (0 = unbegrenzt)") },
                isError = !historyValid,
                supportingText = { if (!historyValid) Text("N ganze Zahl ≥ 0.") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth()
            )
            Button(
                onClick = {
                    viewModel.saveSyncConfig(
                        timeInput,
                        autoInput,
                        periodInput.toIntOrNull() ?: 1,
                        historyInput.toIntOrNull() ?: 0
                    )
                },
                enabled = uiState.isLoaded && timeValid && periodValid && historyValid
            ) { Text("Automatismus & Zeitraum speichern") }
            Spacer(Modifier.height(12.dp))
            Text(
                "Der Auto-Sync sendet zur eingestellten Uhrzeit die kompletten Daten des Zeitraums " +
                    "(manuelle Tabellen-Korrekturen eingeschlossen).",
                style = MaterialTheme.typography.bodySmall
            )
            Spacer(Modifier.height(20.dp))

            // Weekly body measures reminder section
            var reminderAutoInput by remember(uiState.reminderEnabled) { mutableStateOf(uiState.reminderEnabled) }
            var reminderTimeInput by remember(uiState.reminderTime) { mutableStateOf(uiState.reminderTime) }
            val reminderTimeValid = SyncScheduler.parseTime(reminderTimeInput) != null

            Text("Wöchentliche Maße-Erinnerung 📏", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
            Spacer(Modifier.height(6.dp))
            Row(verticalAlignment = Alignment.CenterVertically) {
                Switch(checked = reminderAutoInput, onCheckedChange = { reminderAutoInput = it })
                Spacer(Modifier.width(8.dp))
                Text(if (reminderAutoInput) "Erinnerung aktiv (Jeden Sonntag)" else "Erinnerung aus")
            }
            OutlinedTextField(
                value = reminderTimeInput,
                onValueChange = { reminderTimeInput = it },
                enabled = uiState.isLoaded && reminderAutoInput,
                label = { Text("Uhrzeit am Sonntag (HH:mm, z. B. 09:00)") },
                isError = !reminderTimeValid,
                supportingText = { if (!reminderTimeValid) Text("Format HH:mm erwartet.") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth()
            )
            Button(
                onClick = {
                    viewModel.saveReminderConfig(
                        reminderAutoInput,
                        7, // Sunday
                        reminderTimeInput
                    )
                },
                enabled = uiState.isLoaded && reminderTimeValid
            ) { Text("Erinnerung speichern") }
            Spacer(Modifier.height(12.dp))
            Text(
                "Sendet jeden Sonntag um die angegebene Uhrzeit eine Benachrichtigung, um deine aktuellen Körperumfänge einzutragen.",
                style = MaterialTheme.typography.bodySmall
            )
        }
    }
}
