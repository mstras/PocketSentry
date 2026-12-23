package com.example.remoteav

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import org.json.JSONObject

class MonitorService : Service(), SignalingClient.Listener {

    private var signalingClient: SignalingClient? = null
    private var webRtcClient: WebRtcClient? = null
    private var wakeLock: PowerManager.WakeLock? = null
    private var wifiLock: WifiManager.WifiLock? = null

    override fun onCreate() {
        super.onCreate()
        createNotificationChannel()
        acquireLocks()
        webRtcClient = WebRtcClient(this) { payload ->
            signalingClient?.send(payload)
        }
    }

    @Suppress("DEPRECATION")
    private fun acquireLocks() {
        val powerManager = getSystemService(Context.POWER_SERVICE) as PowerManager
        wakeLock = powerManager.newWakeLock(
            PowerManager.PARTIAL_WAKE_LOCK,
            "PocketSentry::MonitorWakeLock"
        ).apply {
            setReferenceCounted(false)
            acquire()
        }

        val wifiManager = applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
        val wifiMode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            WifiManager.WIFI_MODE_FULL_LOW_LATENCY
        } else {
            WifiManager.WIFI_MODE_FULL_HIGH_PERF
        }
        wifiLock = wifiManager.createWifiLock(wifiMode, "PocketSentry::MonitorWifiLock").apply {
            setReferenceCounted(false)
            acquire()
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val url = intent?.getStringExtra(EXTRA_SERVER_URL)
        val token = intent?.getStringExtra(EXTRA_TOKEN)

        if (url.isNullOrBlank() || token.isNullOrBlank()) {
            stopSelf()
            return START_NOT_STICKY
        }

        startForegroundWithType("Connected & waiting for commands")

        signalingClient?.disconnect()
        signalingClient = SignalingClient(url, token, this).also { it.connect() }

        return START_STICKY
    }

    override fun onConnected() {
        updateNotification("Online — ready for remote commands")
    }

    override fun onDisconnected(reason: String) {
        updateNotification("Reconnecting ($reason)...")
    }

    override fun onMessage(message: JSONObject) {
        when (message.optString("type")) {
            "start_video" -> {
                updateNotification("Streaming Video + Audio")
                webRtcClient?.startStream(includeVideo = true)
            }
            "start_audio" -> {
                updateNotification("Streaming Audio Only")
                webRtcClient?.startStream(includeVideo = false)
            }
            "stop" -> {
                webRtcClient?.stopStream()
                signalingClient?.send(JSONObject().put("type", "stream_stopped"))
                updateNotification("Online — stream stopped")
            }
            "answer" -> {
                val sdp = message.optString("sdp")
                if (sdp.isNotEmpty()) {
                    webRtcClient?.setRemoteAnswer(sdp)
                }
            }
            "ice" -> {
                val candidate = message.optString("candidate")
                val sdpMid = message.optString("sdpMid")
                val sdpMLineIndex = message.optInt("sdpMLineIndex", 0)
                if (candidate.isNotEmpty()) {
                    webRtcClient?.addIceCandidate(sdpMid, sdpMLineIndex, candidate)
                }
            }
        }
    }

    private fun startForegroundWithType(status: String) {
        val notification = buildNotification(status)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val fgsType = ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA or
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
            startForeground(NOTIFICATION_ID, notification, fgsType)
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
    }

    private fun updateNotification(status: String) {
        val nm = getSystemService(NotificationManager::class.java)
        nm.notify(NOTIFICATION_ID, buildNotification(status))
    }

    private fun buildNotification(status: String): Notification {
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("PocketSentry")
            .setContentText(status)
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setOngoing(true)
            .build()
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "PocketSentry Monitoring",
                NotificationManager.IMPORTANCE_LOW
            )
            getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        }
    }

    override fun onDestroy() {
        signalingClient?.disconnect()
        webRtcClient?.release()
        if (wakeLock?.isHeld == true) wakeLock?.release()
        if (wifiLock?.isHeld == true) wifiLock?.release()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    companion object {
        const val EXTRA_SERVER_URL = "extra_server_url"
        const val EXTRA_TOKEN = "extra_token"
        private const val CHANNEL_ID = "remote_av_monitor_channel"
        private const val NOTIFICATION_ID = 1001
    }
}
