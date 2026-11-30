package com.trainingcoach.healthsync

import android.content.Context
import androidx.work.CoroutineWorker
import androidx.work.WorkerParameters

class MeasuresReminderWorker(appContext: Context, params: WorkerParameters) : CoroutineWorker(appContext, params) {

    override suspend fun doWork(): Result {
        val ctx = applicationContext
        return try {
            NotificationHelper.showMeasuresReminder(ctx)
            Result.success()
        } finally {
            SyncScheduler.scheduleMeasuresReminder(ctx)
        }
    }

    companion object {
        const val REMINDER_WORK_TAG = "measures_reminder_work"
    }
}
