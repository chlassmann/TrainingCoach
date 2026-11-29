package com.trainingcoach.healthsync

import android.content.Context
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import java.time.Duration
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.LocalTime
import java.util.concurrent.TimeUnit

/**
 * Daily sync alarms: one-shot work at 07:30 (after waking up) and 21:00 (evening), each computed as the delay to the
 * next occurrence. SyncWorker re-arms both after every run, BootReceiver re-arms them after a reboot.
 */
object SyncScheduler {
    private val MORNING_AT = LocalTime.of(7, 30)
    private val EVENING_AT = LocalTime.of(21, 0)

    private fun nextDelayMillis(at: LocalTime, now: LocalDateTime = LocalDateTime.now()): Long {
        var next = LocalDateTime.of(LocalDate.now(), at)
        if (!next.isAfter(now.plusMinutes(1))) next = next.plusDays(1)
        return Duration.between(now, next).toMillis().coerceAtLeast(60_000)
    }

    private fun dailyRequest(tag: String, at: LocalTime) = OneTimeWorkRequestBuilder<SyncWorker>()
        .setInitialDelay(nextDelayMillis(at), TimeUnit.MILLISECONDS)
        .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
        .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 10, TimeUnit.MINUTES)
        .addTag(tag)
        .build()

    /** (Re-)arms both daily one-shot syncs. Unique names, so calling it again just replaces the pending alarms. */
    fun scheduleDaily(context: Context) {
        val wm = WorkManager.getInstance(context)
        wm.enqueueUniqueWork(SyncWorker.MORNING, ExistingWorkPolicy.REPLACE, dailyRequest(SyncWorker.MORNING, MORNING_AT))
        wm.enqueueUniqueWork(SyncWorker.EVENING, ExistingWorkPolicy.REPLACE, dailyRequest(SyncWorker.EVENING, EVENING_AT))
    }
}
