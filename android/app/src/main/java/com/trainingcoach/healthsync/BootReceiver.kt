package com.trainingcoach.healthsync

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** Re-arms the daily sync alarms after a reboot (WorkManager persists them, this is just a safety net). */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_BOOT_COMPLETED) {
            SyncScheduler.scheduleDaily(context)
        }
    }
}
