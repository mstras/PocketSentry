package com.example.remoteav

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationCompat

/** Asks for the tap that Android needs before the camera and microphone can be used again. */
object ResumeNotification {
    const val EXTRA_RESUME = "resume_monitoring"
    const val ID = 1002
    private const val CHANNEL_ID = "resume_monitoring"

    /** True if monitoring was on when it was interrupted, and this phone is still paired. */
    fun shouldResume(context: Context): Boolean =
        context.getSharedPreferences(MainActivity.PREFS_NAME, Context.MODE_PRIVATE)
            .getBoolean(MainActivity.KEY_AUTO_START, false) && PairingStore(context).isPaired

    fun show(context: Context) {
        val manager = context.getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL_ID, "Resume monitoring", NotificationManager.IMPORTANCE_HIGH)
        )
        val open = Intent(context, MainActivity::class.java)
            .putExtra(EXTRA_RESUME, true)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        val tap = PendingIntent.getActivity(
            context, ID, open, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        manager.notify(
            ID,
            NotificationCompat.Builder(context, CHANNEL_ID)
                .setContentTitle("Tap to resume monitoring")
                .setContentText("This phone is offline in your dashboard until you do.")
                .setSmallIcon(R.drawable.ic_notification)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setOngoing(true)
                .setContentIntent(tap)
                .build()
        )
    }

    fun cancel(context: Context) =
        context.getSystemService(NotificationManager::class.java).cancel(ID)
}
