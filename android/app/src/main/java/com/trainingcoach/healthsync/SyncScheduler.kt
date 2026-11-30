package com.trainingcoach.healthsync

import android.content.Context
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import com.trainingcoach.healthsync.SyncPrefs.autoSyncEnabled
import com.trainingcoach.healthsync.SyncPrefs.reminderDay
import com.trainingcoach.healthsync.SyncPrefs.reminderEnabled
import com.trainingcoach.healthsync.SyncPrefs.reminderTime
import com.trainingcoach.healthsync.SyncPrefs.syncTime
import kotlinx.coroutines.flow.first
import java.time.Duration
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.LocalTime
import java.util.concurrent.TimeUnit

/**
 * The automatism: one daily one-shot work at the configured time (Settings, default 07:30), computed as the delay
 * to the next occurrence, with a network constraint and exponential backoff. SyncWorker re-arms it after every run,
 * BootReceiver re-arms it after a reboot. When the automatism is switched off in the Settings, the pending alarm
 * is cancelled. WorkManager persists the alarm across reboots, so this is only a safety net.
 */
object SyncScheduler {

    fun parseTime(s: String): LocalTime? {
        val m = Regex("^([01]?\\d|2[0-3]):([0-5]\\d)$").find(s.trim()) ?: return null
        val h = m.groupValues[1].toInt()
        val min = m.groupValues[2].toInt()
        return LocalTime.of(h, min)
    }

    private fun nextDelayMillis(at: LocalTime, now: LocalDateTime = LocalDateTime.now()): Long {
        var next = LocalDateTime.of(LocalDate.now(), at)
        if (!next.isAfter(now.plusMinutes(1))) next = next.plusDays(1)
        return Duration.between(now, next).toMillis().coerceAtLeast(60_000)
    }

    private fun dailyRequest(at: LocalTime) = OneTimeWorkRequestBuilder<SyncWorker>()
        .setInitialDelay(nextDelayMillis(at), TimeUnit.MILLISECONDS)
        .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
        .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 10, TimeUnit.MINUTES)
        .addTag(SyncWorker.DAILY)
        .build()

    /** (Re-)arms the daily sync at the configured time, or cancels it when the automatism is off. */
    suspend fun scheduleSync(context: Context) {
        val wm = WorkManager.getInstance(context)
        if (!context.autoSyncEnabled.first()) {
            wm.cancelUniqueWork(SyncWorker.DAILY)
            return
        }
        val at = parseTime(context.syncTime.first()) ?: LocalTime.of(7, 30)
        wm.enqueueUniqueWork(SyncWorker.DAILY, ExistingWorkPolicy.REPLACE, dailyRequest(at))
    }

    private fun nextWeeklyDelayMillis(targetDayOfWeek: Int, at: LocalTime, now: LocalDateTime = LocalDateTime.now()): Long {
        var next = LocalDateTime.of(LocalDate.now(), at)
        val currentDayOfWeek = next.dayOfWeek.value
        var daysToAdd = (targetDayOfWeek - currentDayOfWeek + 7) % 7
        if (daysToAdd == 0 && !next.isAfter(now.plusMinutes(1))) {
            daysToAdd = 7
        }
        next = next.plusDays(daysToAdd.toLong())
        return Duration.between(now, next).toMillis().coerceAtLeast(60_000)
    }

    /** Schedules the weekly reminder to enter body measurements. */
    suspend fun scheduleMeasuresReminder(context: Context) {
        val wm = WorkManager.getInstance(context)
        if (!context.reminderEnabled.first()) {
            wm.cancelUniqueWork(MeasuresReminderWorker.REMINDER_WORK_TAG)
            return
        }
        val targetDay = context.reminderDay.first()
        val at = parseTime(context.reminderTime.first()) ?: LocalTime.of(9, 0)
        val delay = nextWeeklyDelayMillis(targetDay, at)

        val request = OneTimeWorkRequestBuilder<MeasuresReminderWorker>()
            .setInitialDelay(delay, TimeUnit.MILLISECONDS)
            .addTag(MeasuresReminderWorker.REMINDER_WORK_TAG)
            .build()

        wm.enqueueUniqueWork(MeasuresReminderWorker.REMINDER_WORK_TAG, ExistingWorkPolicy.REPLACE, request)
    }
}
