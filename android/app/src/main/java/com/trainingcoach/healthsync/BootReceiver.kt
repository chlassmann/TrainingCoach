package com.trainingcoach.healthsync

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch

/** Re-arms the daily sync alarm after a reboot with the configured time (WorkManager persists it, this is a safety net). */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_BOOT_COMPLETED) {
            val pending = goAsync()
            CoroutineScope(Dispatchers.IO).launch {
                try {
                    SyncScheduler.scheduleSync(context)
                } finally {
                    pending.finish()
                }
            }
        }
    }
}
