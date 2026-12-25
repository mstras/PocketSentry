package com.example.remoteav

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.content.ContextCompat

/** Brings monitoring back after a restart or an app update, if it was on before. */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED &&
            intent.action != Intent.ACTION_MY_PACKAGE_REPLACED
        ) return
        if (!ResumeNotification.shouldResume(context)) return

        // From Android 11, a service started in the background gets no camera or microphone,
        // so somebody has to tap first.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            ResumeNotification.show(context)
            return
        }
        try {
            ContextCompat.startForegroundService(context, Intent(context, MonitorService::class.java))
        } catch (_: Exception) {
            ResumeNotification.show(context)
        }
    }
}
