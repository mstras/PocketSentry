package com.example.remoteav

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.content.ContextCompat

class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED) return

        val prefs = context.getSharedPreferences(MainActivity.PREFS_NAME, Context.MODE_PRIVATE)
        val autoStart = prefs.getBoolean(MainActivity.KEY_AUTO_START, false)

        if (!autoStart || PairingStore(context).load() == null) return

        val serviceIntent = Intent(context, MonitorService::class.java)

        try {
            ContextCompat.startForegroundService(context, serviceIntent)
        } catch (_: Exception) {
            // Android 14+ may restrict camera/microphone FGS directly from BOOT_COMPLETED
        }
    }
}
