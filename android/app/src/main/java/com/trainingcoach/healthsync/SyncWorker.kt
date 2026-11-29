package com.trainingcoach.healthsync

import android.content.Context
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.permission.HealthPermission
import com.trainingcoach.healthsync.SyncPrefs.addPendingOps
import com.trainingcoach.healthsync.SyncPrefs.measures
import com.trainingcoach.healthsync.SyncPrefs.overrides
import com.trainingcoach.healthsync.SyncPrefs.pendingOps
import com.trainingcoach.healthsync.SyncPrefs.periodDays
import com.trainingcoach.healthsync.SyncPrefs.removePendingOps
import com.trainingcoach.healthsync.SyncPrefs.secret
import com.trainingcoach.healthsync.SyncPrefs.serverUrl
import com.trainingcoach.healthsync.SyncPrefs.setLastSync
import com.trainingcoach.healthsync.SyncPrefs.setStatus
import androidx.health.connect.client.records.BodyFatRecord
import androidx.health.connect.client.records.NutritionRecord
import androidx.health.connect.client.records.SleepSessionRecord
import androidx.health.connect.client.records.StepsRecord
import androidx.health.connect.client.records.WeightRecord
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.Operation
import androidx.work.OutOfQuotaPolicy
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import kotlinx.coroutines.flow.first
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.util.concurrent.TimeUnit

/**
 * One sync run: read Health Connect since the last successful sync (max 14 days back), map to body_week ops,
 * append them to the pending queue, then flush the queue to the server. Ops leave the queue only after the server
 * accepted them, so a failed run is retried with the same data (server-side dedup by opId makes replays harmless).
 */
class SyncWorker(appContext: Context, params: WorkerParameters) : CoroutineWorker(appContext, params) {

    override suspend fun doWork(): Result {
        val ctx = applicationContext
        return try {
            val url = ctx.serverUrl.first()
            val secret = ctx.secret.first()
            if (url.isBlank() || secret.isBlank()) {
                ctx.setStatus("Nicht konfiguriert: Server-URL und Secret in der App eintragen.")
                return Result.failure()
            }
            if (HealthConnectClient.getSdkStatus(ctx, "com.google.android.apps.healthdata") != HealthConnectClient.SDK_AVAILABLE) {
                ctx.setStatus("Health Connect ist nicht verfügbar (App fehlt oder nicht aktualisiert).")
                return Result.failure()
            }

            val zone = ZoneId.systemDefault()
            val today = LocalDate.now(zone)
            val periodDays = ctx.periodDays.first()
            // transfer period from the Settings screen; 0 = unlimited (capped at 10 years for Health Connect)
            val daysBack = if (periodDays > 0) periodDays.toLong() else 10L * 365
            val since = today.minusDays(daysBack).atStartOfDay(zone).toInstant()
            val now = Instant.now()

            val rawDays = try {
                HealthRepository(ctx).readDays(since, now)
            } catch (e: Exception) {
                ctx.setStatus("Fehler beim Lesen aus Health Connect: ${e.message}")
                return Result.retry()
            }

            val overrides = ctx.overrides()
            // Keep days that have Health Connect data OR manual table overrides
            val activeDays = rawDays.filter { it.hasData() || overrides.containsKey(it.date) }
            val days = OpsMapper.applyOverrides(activeDays, overrides)
            val ops = OpsMapper.toOps(days, today, ctx.measures())
            ctx.addPendingOps(ops)

            val pending = ctx.pendingOps()
            var totalAcked = 0
            val apiClient = ApiClient()

            try {
                for (chunk in pending.chunked(ApiClient.MAX_OPS)) {
                    val acked = apiClient.sendOpsChunk(url, secret, chunk)
                    ctx.removePendingOps(acked)
                    totalAcked += acked
                }
                ctx.setLastSync(now.toString())
                val summary = days.joinToString(", ") { d ->
                    listOfNotNull(
                        d.weightKg?.let { "${it}kg" },
                        d.bodyFatPct?.let { "KF ${it}%" },
                        d.kcal?.let { "$it kcal" },
                        d.sleepMinutes?.let { "Schlaf ${it / 60}h${(it % 60).toString().padStart(2, '0')}" },
                        d.steps?.let { "$it Schritte" }
                    ).joinToString(" ")
                }
                ctx.setStatus("Sync OK: $totalAcked Op(s) gesendet. ${days.size} Tag(e): $summary")
                Result.success(workDataOf("acked" to totalAcked, "days" to days.size))
            } catch (e: ApiClient.ForbiddenException) {
                ctx.setStatus("FORBIDDEN: Secret falsch? (${e.message})")
                Result.failure() // no retry: the secret will not fix itself
            } catch (e: Exception) {
                ctx.setStatus("Sync fehlgeschlagen (bleibt in Warteschlange): ${e.message}")
                Result.retry()
            }
        } finally {
            // Re-arm the daily alarm regardless of work outcome
            SyncScheduler.scheduleSync(ctx)
        }
    }

    companion object {
        const val DAILY = "sync_daily"
        const val NOW = "sync_now"

        val REQUIRED_PERMISSIONS = setOf(
            HealthPermission.getReadPermission(SleepSessionRecord::class),
            HealthPermission.getReadPermission(NutritionRecord::class),
            HealthPermission.getReadPermission(StepsRecord::class),
            HealthPermission.getReadPermission(WeightRecord::class),
            HealthPermission.getReadPermission(BodyFatRecord::class),
            // background reads for the WorkManager syncs (Android 14+)
            HealthPermission.PERMISSION_READ_HEALTH_DATA_IN_BACKGROUND,
        )

        fun baseRequest(tag: String) = OneTimeWorkRequestBuilder<SyncWorker>()
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 10, TimeUnit.MINUTES)
            .addTag(tag)
            .build()

        /** "Jetzt syncen" button: expedited when possible, otherwise queued as a normal work request. */
        fun enqueueNow(context: Context): Operation =
            WorkManager.getInstance(context).enqueueUniqueWork(
                NOW, ExistingWorkPolicy.REPLACE,
                OneTimeWorkRequestBuilder<SyncWorker>()
                    .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
                    .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                    .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 10, TimeUnit.MINUTES)
                    .addTag(NOW)
                    .build()
            )
    }
}
